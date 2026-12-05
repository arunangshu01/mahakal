import asyncio
import re
from dataclasses import dataclass
from typing import AsyncIterator, Optional

from starlette.concurrency import iterate_in_threadpool, run_in_threadpool

from source.brain import ImageInput, brain
from source.storage import Conversation
from source.tools import TOOL_LABELS, ToolContext
from source.voice import voice
from utility.errors import GuestLimitReachedError, RateLimitedError
from utility.identity import Identity
from utility.logger import Logger
from utility.rate_limit import InMemoryRateLimiter
from utility.settings import (
    DEFAULT_TIMEZONE,
    GUEST_IP_RATE_LIMIT_MAX_REQUESTS,
    GUEST_IP_RATE_LIMIT_WINDOW_SECONDS,
    GUEST_MESSAGE_LIMIT,
    USER_RATE_LIMIT_MAX_REQUESTS,
    USER_RATE_LIMIT_WINDOW_SECONDS,
)

logger = Logger(__name__)

# A sentence ends at terminal punctuation (plus closing quotes/brackets) followed by whitespace.
SENTENCE_END = re.compile(r'[.!?…]["\'”’\)\]}]*\s')

user_limiter = InMemoryRateLimiter(USER_RATE_LIMIT_MAX_REQUESTS, USER_RATE_LIMIT_WINDOW_SECONDS)
# Guests are also limited per IP, so clearing cookies does not give unlimited free messages.
guest_ip_limiter = InMemoryRateLimiter(GUEST_IP_RATE_LIMIT_MAX_REQUESTS, GUEST_IP_RATE_LIMIT_WINDOW_SECONDS)


@dataclass
class AssistantReply:
    reply: str
    audio_b64: str
    guest_remaining: Optional[int]


def guest_messages_remaining(identity: Identity) -> Optional[int]:
    if not identity.is_guest:
        return None
    used = brain.conversations.load(identity.conversation_key).guest_messages_used
    return max(0, GUEST_MESSAGE_LIMIT - used)


def check_message_allowed(identity: Identity, ip: str) -> None:
    """Raise if this user or guest may not send another message right now."""
    if identity.is_guest:
        if guest_messages_remaining(identity) == 0:
            raise GuestLimitReachedError(identity.guest_id)
        if not guest_ip_limiter.allow(ip):
            raise RateLimitedError(ip)
    elif not user_limiter.allow(identity.user['id']):
        raise RateLimitedError(identity.user['id'])


def tool_context(identity: Identity, timezone: Optional[str]) -> ToolContext:
    if identity.is_guest:
        return ToolContext(timezone=timezone or DEFAULT_TIMEZONE)
    user_id = identity.user['id']
    return ToolContext(
        timezone=timezone or DEFAULT_TIMEZONE,
        user_id=user_id,
        user_name=identity.user.get('name'),
        memories=brain.conversations.load_memories(user_id),
    )


async def speak_or_silence(reply: str) -> str:
    """Spoken audio (base64 mp3) for the reply; a TTS failure just means no audio."""
    try:
        return await voice.speak_base64(reply)
    except Exception as e:
        logger.warning(f"Text-to-speech failed, replying without audio ({type(e).__name__}: {e})")
        return ''


def _guest_remaining(identity: Identity, conversation: Conversation) -> Optional[int]:
    return max(0, GUEST_MESSAGE_LIMIT - conversation.guest_messages_used) if identity.is_guest else None


async def respond(
    identity: Identity, text: str, timezone: Optional[str] = None, image: Optional[ImageInput] = None
) -> AssistantReply:
    """Generate the full reply to `text` (optionally about an attached image) and its spoken audio."""
    context = await run_in_threadpool(tool_context, identity, timezone)
    conversation = await run_in_threadpool(
        brain.think, identity.conversation_key, text, identity.is_guest, context, image
    )
    reply = conversation.messages[-1]['content']
    return AssistantReply(reply, await speak_or_silence(reply), _guest_remaining(identity, conversation))


async def respond_stream(
    identity: Identity, text: str, timezone: Optional[str] = None, image: Optional[ImageInput] = None
) -> AsyncIterator[dict]:
    """Yield reply events as they are generated:

    {"type": "tool", "name", "label"}   a tool is being used (e.g. checking the weather)
    {"type": "delta", "text"}           the next piece of the reply
    {"type": "audio", "audio_b64"}      spoken audio for one reply sentence, in order
    {"type": "done", "reply", "audio_b64", "guest_remaining"}

    Speech is sent to the TTS provider as soon as each sentence is complete instead of
    waiting for the whole reply. Sentences are synthesized concurrently but the audio
    events are yielded strictly in sentence order, so playback never scrambles words.
    """
    context = await run_in_threadpool(tool_context, identity, timezone)
    conversation = None
    speech: list[asyncio.Task] = []   # one task per sentence, in order
    pending_text = ''
    reply_text = ''
    events = brain.stream(identity.conversation_key, text, identity.is_guest, context, image)
    try:
        async for event in iterate_in_threadpool(events):
            if isinstance(event, Conversation):
                conversation = event
            elif event.type == 'tool':
                yield {'type': 'tool', 'name': event.name, 'label': TOOL_LABELS.get(event.name, 'Working')}
            else:
                yield {'type': 'delta', 'text': event.text}
                pending_text += event.text
                reply_text += event.text
                while boundary := SENTENCE_END.search(pending_text):
                    sentence, pending_text = pending_text[:boundary.end()].strip(), pending_text[boundary.end():]
                    if sentence:
                        speech.append(asyncio.create_task(speak_or_silence(sentence)))
                # Pass finished clips to the client as soon as they are ready, still in order.
                while speech and speech[0].done():
                    if audio_b64 := speech.pop(0).result():
                        yield {'type': 'audio', 'audio_b64': audio_b64}
    except BaseException:
        # Error or client disconnect: don't leave TTS tasks running. On the normal
        # path they are still awaited below so their audio is not lost.
        for task in speech:
            task.cancel()
        raise
    if pending_text.strip():
        speech.append(asyncio.create_task(speak_or_silence(pending_text)))

    for task in speech:
        audio_b64 = await task
        if audio_b64:
            yield {'type': 'audio', 'audio_b64': audio_b64}

    if conversation is None:
        # The provider stream ended without the saved Conversation event: still finish
        # cleanly with the streamed text so the client never sees a dropped reply.
        logger.warning('Stream ended without a saved conversation; reply was not persisted.')
        yield {'type': 'done', 'reply': reply_text, 'audio_b64': '', 'guest_remaining': None}
        return
    yield {
        'type': 'done',
        'reply': conversation.messages[-1]['content'],
        'audio_b64': '',
        'guest_remaining': _guest_remaining(identity, conversation),
    }
