import base64
import binascii
from typing import Optional

from pydantic import BaseModel, Field, field_validator

from utility.settings import IMAGE_MIME_TYPES, MAX_IMAGE_BYTES, MAX_MESSAGE_LENGTH


class ChatImage(BaseModel):
    """One image attached to a message. It lives only for the request — never stored."""

    data: str = Field(..., description="Base64-encoded image bytes")
    mime_type: str = Field(..., description="One of: image/jpeg, image/png, image/webp")

    @field_validator('mime_type')
    @classmethod
    def validate_mime_type(cls, value: str) -> str:
        if value.lower() not in IMAGE_MIME_TYPES:
            raise ValueError(f"Image type must be one of: {', '.join(IMAGE_MIME_TYPES)}.")
        return value.lower()

    @field_validator('data')
    @classmethod
    def validate_data(cls, value: str) -> str:
        try:
            decoded = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError):
            raise ValueError('Image data must be base64-encoded.')
        if not decoded:
            raise ValueError('Image must not be empty.')
        if len(decoded) > MAX_IMAGE_BYTES:
            raise ValueError('Image is too large (5 MB maximum).')
        return value

    def to_bytes(self) -> bytes:
        return base64.b64decode(self.data)


class ChatRequest(BaseModel):
    text: str = Field(..., max_length=MAX_MESSAGE_LENGTH)
    image: Optional[ChatImage] = None
    timezone: Optional[str] = Field(None, max_length=64, description="The user's IANA timezone, e.g. Asia/Kolkata")

    @field_validator('text')
    @classmethod
    def validate_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError('Message must not be empty.')
        return value


class ChatResponse(BaseModel):
    reply: str
    audio_b64: str
    guest_remaining: Optional[int] = None


class StreamTokenResponse(BaseModel):
    token: str
    stream_url: str
    expires_in: int
