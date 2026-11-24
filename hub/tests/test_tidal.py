import json
import time
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from beocontrol.speakers import MozartSpeaker
from beocontrol.tidal import TIDAL_SCOPES, TidalService, normalize_search_results


def test_normalize_search_results_resolves_artist_album_and_art() -> None:
    payload = {
        "data": [{"id": "result", "type": "searchResults"}],
        "included": [
            {
                "id": "123",
                "type": "tracks",
                "attributes": {"title": "Song", "duration": 215, "explicit": False},
                "relationships": {
                    "artists": {"data": [{"id": "7", "type": "artists"}]},
                    "albums": {"data": [{"id": "9", "type": "albums"}]},
                },
            },
            {
                "id": "7",
                "type": "artists",
                "attributes": {"name": "Artist"},
            },
            {
                "id": "9",
                "type": "albums",
                "attributes": {
                    "title": "Album",
                    "imageLinks": [{"href": "https://images.example/cover.jpg"}],
                },
            },
        ],
    }

    tracks = normalize_search_results(payload)

    assert tracks == [
        {
            "id": "123",
            "title": "Song",
            "artist": "Artist",
            "album": "Album",
            "duration_ms": 215000,
            "explicit": False,
            "artwork_url": "https://images.example/cover.jpg",
            "uri": "tidal://track/123",
        }
    ]


def test_normalize_search_results_resolves_tidal_cover_art_relationship() -> None:
    payload = {
        "data": [{"id": "result", "type": "searchResults"}],
        "included": [
            {
                "id": "123",
                "type": "tracks",
                "attributes": {"title": "Song", "duration": 215},
                "relationships": {
                    "albums": {"data": [{"id": "9", "type": "albums"}]},
                },
            },
            {
                "id": "9",
                "type": "albums",
                "attributes": {"title": "Album"},
                "relationships": {
                    "coverArt": {
                        "data": [{"id": "cover-1", "type": "artworks"}],
                    },
                },
            },
            {
                "id": "cover-1",
                "type": "artworks",
                "attributes": {
                    "files": [
                        {
                            "href": "https://images.example/cover-1280.jpg",
                            "meta": {"width": 1280, "height": 1280},
                        },
                        {
                            "href": "https://images.example/cover-320.jpg",
                            "meta": {"width": 320, "height": 320},
                        },
                        {
                            "href": "https://images.example/cover-160.jpg",
                            "meta": {"width": 160, "height": 160},
                        },
                    ],
                },
            },
        ],
    }

    tracks = normalize_search_results(payload)

    assert tracks[0]["artwork_url"] == "https://images.example/cover-320.jpg"


@pytest.mark.asyncio
async def test_tidal_oauth_pkce_exchange_and_search(tmp_path: Path) -> None:
    requests: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/oauth2/token"):
            return httpx.Response(
                200,
                json={
                    "access_token": "access",
                    "refresh_token": "refresh",
                    "expires_in": 3600,
                },
            )
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "456",
                        "type": "tracks",
                        "attributes": {"title": "Song", "duration": 200},
                    }
                ]
            },
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = TidalService("client-id", "US", tmp_path / "auth.json", client)
    auth_url, state = service.authorization_url()
    auth_query = parse_qs(urlparse(auth_url).query)

    assert auth_query["response_type"] == ["code"]
    assert auth_query["code_challenge_method"] == ["S256"]
    assert auth_query["scope"] == [" ".join(TIDAL_SCOPES)]
    assert auth_query["state"] == [state]

    await service.complete_authorization("code", state)
    tracks = await service.search_tracks("a song")

    assert tracks[0]["id"] == "456"
    assert requests[0].url.path.endswith("/oauth2/token")
    assert requests[1].url.path == "/v2/searchResults"
    assert requests[1].url.params["filter[query]"] == "a song"
    assert requests[1].url.params["include"] == (
        "tracks.artists,tracks.albums,tracks.albums.coverArt"
    )
    assert requests[1].headers["Authorization"] == "Bearer access"
    saved = json.loads((tmp_path / "auth.json").read_text(encoding="utf-8"))
    assert saved["refresh_token"] == "refresh"
    assert saved["granted_scopes"] == list(TIDAL_SCOPES)
    await client.aclose()


@pytest.mark.asyncio
async def test_tidal_account_actions_use_user_playlists_and_collection(tmp_path: Path) -> None:
    requests: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/v2/users/me":
            return httpx.Response(200, json={"data": {"id": "user-7"}})
        if request.url.path == "/v2/playlists" and request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "playlist-1",
                            "type": "playlists",
                            "attributes": {"name": "Evening", "description": "Quiet"},
                        }
                    ]
                },
            )
        if request.url.path == "/v2/playlists" and request.method == "POST":
            return httpx.Response(
                201,
                json={
                    "data": {
                        "id": "playlist-2",
                        "type": "playlists",
                        "attributes": {"name": "New", "description": ""},
                    }
                },
            )
        return httpx.Response(204)

    token_file = tmp_path / "auth.json"
    token_file.write_text(
        json.dumps(
            {
                "access_token": "access",
                "refresh_token": "refresh",
                "expires_at": time.time() + 3600,
                "granted_scopes": list(TIDAL_SCOPES),
            }
        ),
        encoding="utf-8",
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = TidalService("client-id", "US", token_file, client)

    assert service.status()["account_actions_enabled"] is True
    assert await service.list_playlists() == [
        {"id": "playlist-1", "name": "Evening", "description": "Quiet"}
    ]
    assert await service.create_playlist("New") == {
        "id": "playlist-2",
        "name": "New",
        "description": "",
    }
    await service.add_track_to_playlist("playlist-1", "42")
    await service.add_track_to_favorites("42")
    await service.remove_track_from_favorites("42")

    assert requests[0].url.path == "/v2/users/me"
    assert requests[1].url.params["filter[owners.id]"] == "user-7"
    assert requests[2].content == (
        b'{"data":{"type":"playlists","attributes":{"name":"New","description":""}}}'
    )
    assert requests[2].headers["Content-Type"] == "application/vnd.api+json"
    assert requests[3].url.path == "/v2/playlists/playlist-1/relationships/items"
    assert requests[3].content == b'{"data":[{"id":"42","type":"tracks"}]}'
    assert requests[4].url.path == requests[5].url.path == (
        "/v2/userCollectionTracks/me/relationships/items"
    )
    assert requests[4].method == "POST"
    assert requests[5].method == "DELETE"
    assert all(request.headers["Authorization"] == "Bearer access" for request in requests)
    await client.aclose()


@pytest.mark.asyncio
async def test_tidal_requires_client_id(tmp_path: Path) -> None:
    service = TidalService("", "US", tmp_path / "auth.json")

    with pytest.raises(RuntimeError, match="BEO_TIDAL_CLIENT_ID"):
        service.authorization_url()

    with pytest.raises(RuntimeError, match="BEO_TIDAL_CLIENT_ID"):
        await service.access_token()


def test_tidal_status_requires_account_scopes(tmp_path: Path) -> None:
    token_file = tmp_path / "auth.json"
    token_file.write_text(
        json.dumps({"access_token": "access", "scope": "search.read"}),
        encoding="utf-8",
    )
    service = TidalService("client-id", "US", token_file)

    assert service.status() == {
        "configured": True,
        "connected": True,
        "account_actions_enabled": False,
    }


@pytest.mark.asyncio
async def test_play_track_uses_tidal_queue_for_immediate_playback() -> None:
    calls: list[object] = []

    class FakeMozartClient:
        async def add_to_queue(self, item: object) -> None:
            calls.append(("queue", item))

    speaker = MozartSpeaker("speaker-1", "192.168.1.50")
    speaker.client = FakeMozartClient()
    await speaker.play_tidal_track(
        {
            "id": "42",
            "title": "Track",
            "artist": "Artist",
            "album": "Album",
            "duration_ms": 180000,
            "artwork_url": "https://images.example/cover.jpg",
        }
    )

    queued_item = calls[0][1]
    assert len(calls) == 1
    assert queued_item.uri == "42"
    assert queued_item.provider.value == "tidal"
    assert queued_item.start_now_from_position == 0
    assert queued_item.metadata is None


@pytest.mark.asyncio
async def test_tidal_now_playing_includes_source_internal_id() -> None:
    class FakeMozartClient:
        async def get_product_state(self) -> SimpleNamespace:
            return SimpleNamespace(
                playback=SimpleNamespace(
                    metadata=SimpleNamespace(
                        art=[],
                        title="Track",
                        artist_name="Artist",
                        album_name="Album",
                        source_internal_id="42",
                        total_duration=180000,
                    ),
                    progress=SimpleNamespace(progress=1),
                    source=SimpleNamespace(id="tidal"),
                    state=SimpleNamespace(value="started"),
                )
            )

        async def get_current_volume(self) -> SimpleNamespace:
            return SimpleNamespace(level=SimpleNamespace(level=40))

    speaker = MozartSpeaker("speaker-1", "192.168.1.50")
    speaker.client = FakeMozartClient()

    state = await speaker.tidal_now_playing()

    assert state["source_internal_id"] == "42"
    assert state["state"] == "started"
    assert state["position_ms"] == 1000


@pytest.mark.asyncio
async def test_playback_navigation_uses_mozart_command_names() -> None:
    commands: list[str] = []

    class FakeMozartClient:
        async def post_playback_command(self, command: str) -> None:
            commands.append(command)

    speaker = MozartSpeaker("speaker-1", "192.168.1.50")
    speaker.client = FakeMozartClient()
    await speaker.playback_command("next")
    await speaker.playback_command("previous")
    await speaker.playback_command("play")

    assert commands == ["skip", "prev", "play"]


@pytest.mark.asyncio
async def test_seek_to_position_uses_milliseconds() -> None:
    positions: list[int] = []

    class FakeMozartClient:
        async def seek_to_position(self, position_ms: int) -> None:
            positions.append(position_ms)

    speaker = MozartSpeaker("speaker-1", "192.168.1.50")
    speaker.client = FakeMozartClient()
    await speaker.seek_to_position(90500)

    assert positions == [90500]
