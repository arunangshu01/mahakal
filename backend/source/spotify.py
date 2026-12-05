import time
from typing import Optional
from urllib.parse import urlencode

import httpx

from source.storage import store
from utility.logger import Logger
from utility.settings import (
    SPOTIFY_CLIENT_ID,
    SPOTIFY_CLIENT_SECRET,
    SPOTIFY_REDIRECT_URI,
    SPOTIFY_SCOPES,
    TOOL_HTTP_TIMEOUT_SECONDS,
)

logger = Logger(__name__)

AUTHORIZE_URL = 'https://accounts.spotify.com/authorize'
TOKEN_URL = 'https://accounts.spotify.com/api/token'
API_BASE = 'https://api.spotify.com/v1'

# A stored access token this close to expiry is refreshed before use.
TOKEN_EXPIRY_MARGIN_SECONDS = 60


class SpotifyError(RuntimeError):
    """A Spotify problem the assistant can report to the user."""


class Spotify:
    """OAuth login and Web API access for the signed-in user's Spotify account.

    Refresh tokens live on the user document; access tokens are refreshed on demand.
    Without a client id/secret the whole integration stays off (`configured` is False).
    """

    def __init__(self, conversations=store, http: Optional[httpx.Client] = None):
        self.conversations = conversations
        self.http = http or httpx.Client(timeout=TOOL_HTTP_TIMEOUT_SECONDS)

    @property
    def configured(self) -> bool:
        return bool(SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET)

    def authorize_url(self, state: str) -> str:
        return f"{AUTHORIZE_URL}?{urlencode({
            'client_id': SPOTIFY_CLIENT_ID,
            'response_type': 'code',
            'redirect_uri': SPOTIFY_REDIRECT_URI,
            'scope': SPOTIFY_SCOPES,
            'state': state,
            'show_dialog': 'true',
        })}"

    def _token_request(self, data: dict) -> dict:
        response = self.http.post(TOKEN_URL, data=data, auth=(SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET))
        if response.status_code != 200:
            raise SpotifyError(f"Spotify sign-in failed ({response.status_code}).")
        return response.json()

    def exchange_code(self, code: str, user_id: str) -> None:
        tokens = self._token_request({
            'grant_type': 'authorization_code',
            'code': code,
            'redirect_uri': SPOTIFY_REDIRECT_URI,
        })
        self.conversations.save_spotify(user_id, self._normalize(tokens))
        logger.info(f"Spotify connected for user {user_id}.")

    @staticmethod
    def _normalize(tokens: dict, refresh_token: Optional[str] = None) -> dict:
        return {
            'access_token': tokens['access_token'],
            'refresh_token': tokens.get('refresh_token') or refresh_token,
            'expires_at': int(time.time()) + int(tokens.get('expires_in', 3600)),
            'scope': tokens.get('scope', ''),
        }

    def access_token(self, user_id: str) -> str:
        tokens = self.conversations.load_spotify(user_id)
        if not tokens or not tokens.get('refresh_token'):
            raise SpotifyError('not connected')
        if tokens.get('expires_at', 0) > time.time() + TOKEN_EXPIRY_MARGIN_SECONDS:
            return tokens['access_token']
        refreshed = self._token_request({
            'grant_type': 'refresh_token',
            'refresh_token': tokens['refresh_token'],
        })
        # Rotating refresh tokens: Spotify may return a new one; keep the old one if not.
        self.conversations.save_spotify(
            user_id, self._normalize(refreshed, refresh_token=tokens['refresh_token'])
        )
        return refreshed['access_token']

    def api(self, user_id: str, method: str, path: str, **kwargs) -> httpx.Response:
        """Call the Spotify Web API on behalf of the user, refreshing the token as needed."""
        for _ in range(2):
            token = self.access_token(user_id)
            response = self.http.request(
                method, f"{API_BASE}{path}", headers={'Authorization': f'Bearer {token}'}, **kwargs
            )
            if response.status_code != 401:
                return response
            # Force a refresh on the second pass in case the stored token was revoked.
            stored = self.conversations.load_spotify(user_id) or {}
            stored['expires_at'] = 0
            self.conversations.save_spotify(user_id, stored)
        return response

    def disconnect(self, user_id: str) -> None:
        self.conversations.delete_spotify(user_id)


spotify = Spotify()
