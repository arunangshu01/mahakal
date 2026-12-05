import json
import time
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

import source.spotify as spotify_module
from source.spotify import spotify
from source.storage import store
from source.tools import ToolContext, Tools
from tests.conftest import TEST_USER


@pytest.fixture()
def configured(monkeypatch):
    """Turn the Spotify integration on for a test."""
    monkeypatch.setattr(spotify_module, 'SPOTIFY_CLIENT_ID', 'spotify-cid')
    monkeypatch.setattr(spotify_module, 'SPOTIFY_CLIENT_SECRET', 'spotify-secret')
    return spotify_module


def login_url(client, api_base):
    res = client.get(f"{api_base}/spotify/login", follow_redirects=False)
    assert res.status_code in (302, 307)
    location = res.headers["location"]
    assert location.startswith("https://accounts.spotify.com/authorize?")
    return location


def state_from(location):
    return parse_qs(urlparse(location).query)["state"][0]


def fake_spotify_http(handler):
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_login_requires_configuration(client, api_base):
    res = client.get(f"{api_base}/spotify/login")
    assert res.status_code == 503
    assert res.json()["detail"]["error_type"] == "SpotifyNotConfigured"


def test_login_requires_sign_in(client, api_base, configured):
    res = client.get(f"{api_base}/spotify/login")
    assert res.status_code == 401
    assert res.json()["detail"]["error_type"] == "SignInRequired"


def test_oauth_round_trip_links_the_account(signed_in_client, api_base, configured, monkeypatch):
    location = login_url(signed_in_client, api_base)
    params = parse_qs(urlparse(location).query)
    assert params["client_id"] == ["spotify-cid"]
    assert params["redirect_uri"] == [spotify_module.SPOTIFY_REDIRECT_URI]
    assert "user-modify-playback-state" in params["scope"][0]

    def tokens(request):
        return httpx.Response(200, json={
            "access_token": "at-1", "refresh_token": "rt-1", "expires_in": 3600, "scope": "s",
        })
    monkeypatch.setattr(spotify, "http", fake_spotify_http(tokens))

    res = signed_in_client.get(
        f"{api_base}/spotify/callback",
        params={"code": "c", "state": state_from(location)},
        follow_redirects=False,
    )
    assert res.status_code == 303
    assert res.headers["location"].endswith("?spotify=connected")

    stored = store.load_spotify(TEST_USER["id"])
    assert stored["refresh_token"] == "rt-1"
    assert stored["access_token"] == "at-1"


@pytest.mark.parametrize("params", [
    {"error": "access_denied", "state": "x"},
    {"code": "c", "state": "forged.state"},
])
def test_bad_callbacks_return_to_the_app(signed_in_client, api_base, configured, params):
    res = signed_in_client.get(f"{api_base}/spotify/callback", params=params, follow_redirects=False)
    assert res.status_code == 303
    assert res.headers["location"].endswith("?spotify=error")
    assert store.load_spotify(TEST_USER["id"]) is None


def test_status_and_disconnect(signed_in_client, api_base, configured):
    assert signed_in_client.get(f"{api_base}/spotify/status").json() == {
        "configured": True, "connected": False,
    }
    store.save_spotify(TEST_USER["id"], {"access_token": "a", "refresh_token": "r", "expires_at": 1})
    assert signed_in_client.get(f"{api_base}/spotify/status").json()["connected"] is True
    assert signed_in_client.delete(f"{api_base}/spotify").status_code == 200
    assert store.load_spotify(TEST_USER["id"]) is None


def test_guests_cannot_disconnect(client, api_base, configured):
    assert client.delete(f"{api_base}/spotify").status_code == 401


def test_deleting_the_account_drops_the_link():
    store.save_spotify("u9", {"access_token": "a", "refresh_token": "r", "expires_at": 1})
    store.delete_user("u9")
    assert store.load_spotify("u9") is None


# ---------- tools ----------


@pytest.fixture()
def spotify_tools(configured):
    return Tools(store)


def link_user(user_id="u1"):
    store.save_spotify(user_id, {
        "access_token": "at", "refresh_token": "rt", "expires_at": int(time.time()) + 3600,
    })


def tool_context(user_id="u1"):
    return ToolContext(user_id=user_id)


def test_spotify_tools_are_offered_only_to_signed_in_users(spotify_tools):
    names = {d["function"]["name"] for d in Tools.definitions(ToolContext())}
    assert "play_on_spotify" not in names
    names = {d["function"]["name"] for d in Tools.definitions(tool_context())}
    assert {"play_on_spotify", "control_spotify", "now_playing_spotify"} <= names


def test_spotify_tools_stay_hidden_without_credentials():
    names = {d["function"]["name"] for d in Tools.definitions(tool_context())}
    assert "play_on_spotify" not in names


def test_play_on_spotify_searches_then_starts_playback(spotify_tools, monkeypatch):
    calls = []

    def handler(request):
        calls.append(request.url.path)
        if request.url.path == "/api/token":
            return httpx.Response(200, json={"access_token": "at", "expires_in": 3600})
        if request.url.path == "/v1/search":
            return httpx.Response(200, json={
                "tracks": {"items": [{"uri": "spotify:track:1", "name": "Hanuman Chalisa",
                                      "artists": [{"name": "Hariharan"}]}]}
            })
        return httpx.Response(204)
    monkeypatch.setattr(spotify, "http", fake_spotify_http(handler))
    link_user()

    result = json.loads(spotify_tools.run("play_on_spotify", json.dumps({"query": "hanuman"}), tool_context()))
    assert result == {"playing": "Hanuman Chalisa", "artist": "Hariharan", "kind": "track"}
    assert "/v1/me/player/play" in calls


def test_control_spotify_maps_actions_to_endpoints(spotify_tools, monkeypatch):
    calls = []

    def handler(request):
        calls.append((request.method, request.url.path))
        return httpx.Response(204)
    monkeypatch.setattr(spotify, "http", fake_spotify_http(handler))
    link_user()

    result = json.loads(spotify_tools.run("control_spotify", json.dumps({"action": "next"}), tool_context()))
    assert result["done"] is True
    assert ("POST", "/v1/me/player/next") in calls


def test_now_playing_reports_the_current_track(spotify_tools, monkeypatch):
    def handler(request):
        return httpx.Response(200, json={
            "is_playing": True,
            "item": {"name": "Shambhu Stuti", "artists": [{"name": "Akshay Gupta"}]},
        })
    monkeypatch.setattr(spotify, "http", fake_spotify_http(handler))
    link_user()

    result = json.loads(spotify_tools.run("now_playing_spotify", "{}", tool_context()))
    assert result == {"playing": True, "track": "Shambhu Stuti", "artist": "Akshay Gupta"}


def test_an_unlinked_user_gets_a_connect_hint(spotify_tools):
    result = json.loads(spotify_tools.run("control_spotify", json.dumps({"action": "pause"}), tool_context()))
    assert "not connected" in result["error"].lower() or "link" in result["error"].lower()


def test_premium_is_explained_when_spotify_refuses(spotify_tools, monkeypatch):
    def handler(request):
        return httpx.Response(403, json={"error": {"message": "Premium required"}})
    monkeypatch.setattr(spotify, "http", fake_spotify_http(handler))
    link_user()

    result = json.loads(spotify_tools.run("control_spotify", json.dumps({"action": "pause"}), tool_context()))
    assert "Premium" in result["error"]


def test_an_expired_access_token_is_refreshed(configured, monkeypatch):
    def handler(request):
        assert request.url.path == "/api/token"
        return httpx.Response(200, json={"access_token": "fresh", "expires_in": 3600})
    monkeypatch.setattr(spotify, "http", fake_spotify_http(handler))
    link_user()
    store.save_spotify("u1", {"access_token": "stale", "refresh_token": "rt", "expires_at": 1})

    assert spotify.access_token("u1") == "fresh"
    assert store.load_spotify("u1")["access_token"] == "fresh"
    assert store.load_spotify("u1")["refresh_token"] == "rt"  # kept when none is returned
