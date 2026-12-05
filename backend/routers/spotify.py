import time
from typing import Optional

from fastapi import APIRouter, Depends, status
from fastapi.responses import RedirectResponse
from starlette.concurrency import run_in_threadpool

from model.base_models_errors import ErrorResponse
from source.spotify import SpotifyError, spotify
from utility.errors import api_error
from utility.identity import Identity, get_identity
from utility.logger import Logger
from utility.session import decode_session, encode_session
from utility.settings import APP_URL

logger = Logger(__name__)

router = APIRouter(tags=["Spotify"])

STATE_PURPOSE = 'spotify'
STATE_TTL_SECONDS = 600


def _back(outcome: str) -> RedirectResponse:
    """Send the browser back to the app after the OAuth round-trip."""
    return RedirectResponse(f"{APP_URL}/?spotify={outcome}", status_code=status.HTTP_303_SEE_OTHER)


def _state(identity: Identity) -> str:
    return encode_session({
        'gid': identity.guest_id,
        'sub': identity.user['id'],
        'purpose': STATE_PURPOSE,
        'exp': int(time.time()) + STATE_TTL_SECONDS,
    })


def _valid_state(state: str, identity: Identity) -> bool:
    data = decode_session(state)
    return bool(
        data
        and data.get('purpose') == STATE_PURPOSE
        and identity.user is not None
        and data.get('sub') == identity.user['id']
    )


def _require_configured() -> None:
    if not spotify.configured:
        raise api_error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            'Error: Spotify is not configured on this server.',
            'SpotifyNotConfigured',
        )


def _require_user(identity: Identity) -> None:
    if identity.is_guest:
        raise api_error(
            status.HTTP_401_UNAUTHORIZED,
            'Error: Sign in with Google to connect your Spotify account.',
            'SignInRequired',
        )


@router.get('/spotify/login', responses={401: {"model": ErrorResponse}, 503: {"model": ErrorResponse}})
async def spotify_login(identity: Identity = Depends(get_identity)):
    """Send the signed-in user to Spotify's consent screen."""
    _require_configured()
    _require_user(identity)
    return RedirectResponse(spotify.authorize_url(_state(identity)))


@router.get('/spotify/callback')
async def spotify_callback(
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    identity: Identity = Depends(get_identity),
):
    """Spotify's redirect back to us: swap the code for tokens and return to the app."""
    if error or not code or not state or not _valid_state(state, identity) or not spotify.configured:
        if error:
            logger.warning(f"Spotify authorization was denied or failed: {error}")
        return _back('error')
    try:
        await run_in_threadpool(spotify.exchange_code, code, identity.user['id'])
    except Exception as e:
        logger.warning(f"Spotify token exchange failed ({type(e).__name__}: {e})")
        return _back('error')
    return _back('connected')


@router.get('/spotify/status')
async def spotify_status(identity: Identity = Depends(get_identity)):
    """Whether the integration is configured and this user has linked an account."""
    connected = False
    if identity.user:
        connected = bool(
            await run_in_threadpool(spotify.conversations.load_spotify, identity.user['id'])
        )
    return {'configured': spotify.configured, 'connected': connected}


@router.delete('/spotify', status_code=status.HTTP_200_OK, responses={401: {"model": ErrorResponse}})
async def spotify_disconnect(identity: Identity = Depends(get_identity)):
    """Unlink the user's Spotify account."""
    _require_user(identity)
    await run_in_threadpool(spotify.disconnect, identity.user['id'])
    return {'connected': False}
