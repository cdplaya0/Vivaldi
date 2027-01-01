import json
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from mozart_api.models import PlayQueueSettings

from beocontrol.speakers import QUEUE_READ_LIMIT, MozartSpeaker
from beocontrol.tidal import (
    TIDAL_SCOPES,
    TidalService,
    normalize_collection_results,
    normalize_search_results,
    normalize_track_details,
)


def test_normalize_collection_results_keeps_relevance_order_and_resolves_art() -> None:
    payload = {
        "data": [
            {
                "type": "searchResults",
                "relationships": {
                    "albums": {"data": [{"id": "2", "type": "albums"}, {"id": "1", "type": "albums"}]}
                },
            }
        ],
        "included": [
            {
                "id": "1",
                "type": "albums",
                "attributes": {"title": "First", "numberOfItems": 9},
                "relationships": {
                    "artists": {"data": [{"id": "a", "type": "artists"}]},
                    "coverArt": {"data": [{"id": "c", "type": "artworks"}]},
                },
            },
            {"id": "2", "type": "albums", "attributes": {"title": "Second"}},
            {"id": "a", "type": "artists", "attributes": {"name": "Band"}},
            {
                "id": "c",
                "type": "artworks",
                "attributes": {
                    "files": [{"href": "https://img/320.jpg", "meta": {"width": 320}}]
                },
            },
        ],
    }

    albums = normalize_collection_results(payload, "albums")

    assert [a["title"] for a in albums] == ["Second", "First"]
    assert albums[1]["artist"] == "Band"
    assert albums[1]["track_count"] == 9
    assert albums[1]["artwork_url"] == "https://img/320.jpg"


@pytest.mark.asyncio
@pytest.mark.parametrize(("enabled", "expected"), [(True, "track"), (False, "none")])
async def test_repeat_one_preserves_queue_settings(enabled: bool, expected: str) -> None:
    speaker = MozartSpeaker("speaker-1", "127.0.0.1")
    initial = PlayQueueSettings(consume=True, gapless=True, repeat="all", shuffle=True)
    verified = initial.model_copy(update={"repeat": expected})
    speaker.client.get_settings_queue = AsyncMock(side_effect=[initial, verified])
    speaker.client.set_settings_queue = AsyncMock()

    assert await speaker.set_repeat_one(enabled) == expected

    sent = speaker.client.set_settings_queue.await_args.args[0]
    assert sent.to_dict() == {
        "consume": True, "gapless": True, "repeat": expected, "shuffle": True
    }


@pytest.mark.asyncio
async def test_repeat_one_rejects_missing_or_unapplied_mode() -> None:
    speaker = MozartSpeaker("speaker-1", "127.0.0.1")
    speaker.client.get_settings_queue = AsyncMock(
        return_value=PlayQueueSettings(repeat=None)
    )
    speaker.client.set_settings_queue = AsyncMock()
    with pytest.raises(ValueError, match="supported repeat mode"):
        await speaker.set_repeat_one(True)
    speaker.client.set_settings_queue.assert_not_awaited()

    speaker.client.get_settings_queue = AsyncMock(
        side_effect=[PlayQueueSettings(repeat="none"), PlayQueueSettings(repeat="none")]
    )
    with pytest.raises(RuntimeError, match="did not apply"):
        await speaker.set_repeat_one(True)


@pytest.mark.asyncio
async def test_queue_read_uses_current_queue_id_and_reports_truncation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["count"] == str(QUEUE_READ_LIMIT)
        return httpx.Response(
            200,
            json={
                "items": [
                    {"queueId": str(index), "source": "tidal", "sourceInternalId": "123"}
                    for index in range(QUEUE_READ_LIMIT)
                ]
            },
        )

    client_class = httpx.AsyncClient
    monkeypatch.setattr(
        "beocontrol.speakers.httpx.AsyncClient",
        lambda **kwargs: client_class(transport=httpx.MockTransport(handler), **kwargs),
    )
    speaker = MozartSpeaker("speaker-1", "127.0.0.1")
    speaker.client.get_product_state = AsyncMock(
        return_value=SimpleNamespace(
            playback=SimpleNamespace(metadata=SimpleNamespace(queue_id="current"))
        )
    )

    items, current_id, truncated = await speaker.get_play_queue()

    assert len(items) == QUEUE_READ_LIMIT
    assert items[0].source_internal_id == "123"
    assert current_id == "current"
    assert truncated is True


@pytest.mark.asyncio
async def test_queue_add_does_not_start_track_and_shuffle_preserves_other_settings() -> None:
    speaker = MozartSpeaker("speaker-1", "127.0.0.1")
    speaker.client.add_to_queue = AsyncMock()
    await speaker.enqueue_tidal_track("123")
    item = speaker.client.add_to_queue.await_args.args[0]
    assert item.uri == "123"
    assert item.start_now_from_position is None

    settings = PlayQueueSettings(consume=True, gapless=True, repeat="track", shuffle=False)
    speaker.client.get_settings_queue = AsyncMock(
        side_effect=[settings, settings.model_copy(update={"shuffle": True})]
    )
    speaker.client.set_settings_queue = AsyncMock()
    updated = await speaker.set_queue_settings(shuffle=True)
    assert updated.shuffle is True
    assert speaker.client.set_settings_queue.await_args.args[0].to_dict() == {
        "consume": True, "gapless": True, "repeat": "track", "shuffle": True
    }


@pytest.mark.asyncio
async def test_rebuild_queue_clears_plays_first_and_resumes_position() -> None:
    speaker = MozartSpeaker("speaker-1", "127.0.0.1")
    speaker.client.post_clear_queue = AsyncMock()
    speaker.client.add_to_queue = AsyncMock()
    speaker.seek_to_position = AsyncMock()
    speaker.tidal_now_playing = AsyncMock(
        return_value={"source_internal_id": "1", "position_ms": 42000}
    )

    await speaker.rebuild_tidal_queue(["1", "3"], resume=True)

    items = [call.args[0] for call in speaker.client.add_to_queue.await_args_list]
    assert [item.uri for item in items] == ["1", "3"]
    assert items[0].start_now_from_position == 0 and items[1].start_now_from_position is None
    speaker.client.post_clear_queue.assert_awaited_once()
    speaker.seek_to_position.assert_awaited_once_with(42000)

    speaker.seek_to_position.reset_mock()
    await speaker.rebuild_tidal_queue(["9", "1"], resume=False)
    speaker.seek_to_position.assert_not_awaited()


def test_normalize_collection_results_reads_relationship_payload_and_profile_art() -> None:
    payload = {
        "data": [{"id": "7", "type": "artists"}],
        "included": [
            {
                "id": "7",
                "type": "artists",
                "attributes": {"name": "Solo"},
                "relationships": {"profileArt": {"data": [{"id": "p", "type": "artworks"}]}},
            },
            {
                "id": "p",
                "type": "artworks",
                "attributes": {"files": [{"href": "https://img/p.jpg", "meta": {"width": 480}}]},
            },
        ],
    }

    [artist] = normalize_collection_results(payload, "artists")

    assert artist["title"] == "Solo" and artist["artwork_url"] == "https://img/p.jpg"


@pytest.mark.asyncio
async def test_queue_metadata_batches_and_deduplicates_ids(tmp_path: Path) -> None:
    requests: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        ids = request.url.params["filter[id]"].split(",")
        return httpx.Response(
            200,
            json={"data": [
                {"type": "tracks", "id": track_id, "attributes": {"title": track_id}}
                for track_id in ids
            ]},
        )

    token_file = tmp_path / "auth.json"
    token_file.write_text(
        json.dumps({"access_token": "access", "expires_at": time.time() + 3600}),
        encoding="utf-8",
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = TidalService("client-id", "US", token_file, client)
    tracks = await service.tracks_by_ids([str(i) for i in range(21)] + ["0"])
    assert len(requests) == 2
    assert len(requests[0].url.params["filter[id]"].split(",")) == 20
    assert len(tracks) == 21
    assert tracks["0"]["title"] == "0"
    await client.aclose()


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


def test_normalize_track_details_resolves_artists_and_album_items() -> None:
    payload = {
        "data": {
            "id": "42",
            "type": "tracks",
            "attributes": {"title": "Current track"},
            "relationships": {
                "artists": {"data": [{"id": "7", "type": "artists"}]},
                "albums": {"data": [{"id": "9", "type": "albums"}]},
            },
        },
        "included": [
            {
                "id": "7",
                "type": "artists",
                "attributes": {
                    "name": "Artist",
                    "numberOfFollowers": 123,
                    "externalLinks": [
                        {
                            "href": "https://tidal.com/browse/artist/7",
                            "meta": {"type": "TIDAL_SHARING"},
                        }
                    ],
                },
            },
            {
                "id": "9",
                "type": "albums",
                "attributes": {
                    "title": "Album",
                    "releaseDate": "2020-01-02",
                    "albumType": "ALBUM",
                    "numberOfItems": 3,
                },
                "relationships": {
                    "coverArt": {"data": [{"id": "cover", "type": "artworks"}]},
                    "items": {
                        "data": [
                            {"id": "42", "type": "tracks"},
                            {"id": "43", "type": "tracks"},
                            {"id": "44", "type": "tracks"},
                        ]
                    },
                },
            },
            {
                "id": "cover",
                "type": "artworks",
                "attributes": {
                    "files": [{"href": "https://images.example/cover.jpg"}],
                },
            },
            {"id": "43", "type": "tracks", "attributes": {"title": "Next track"}},
        ],
    }

    details = normalize_track_details(payload)

    assert details["artists"] == [
        {"name": "Artist", "followers": 123, "url": "https://tidal.com/browse/artist/7"}
    ]
    assert details["album"] == {
        "title": "Album",
        "release_date": "2020-01-02",
        "album_type": "ALBUM",
        "track_count": 3,
        "artwork_url": "https://images.example/cover.jpg",
        "url": None,
        "tracks": [{"title": "Current track"}, {"title": "Next track"}],
    }
    assert normalize_track_details({"data": {"type": "tracks", "id": "1"}}) == {
        "artists": [],
        "album": None,
    }


@pytest.mark.asyncio
async def test_track_details_requests_album_and_artist_resources(tmp_path: Path) -> None:
    requests: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"data": {"id": "42", "type": "tracks"}})

    token_file = tmp_path / "auth.json"
    token_file.write_text(
        json.dumps({"access_token": "access", "expires_at": time.time() + 3600}),
        encoding="utf-8",
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = TidalService("client-id", "US", token_file, client)
    assert await service.track_details("42") == {"artists": [], "album": None}
    assert requests[0].url.path == "/v2/tracks/42"
    assert requests[0].url.params["include"] == "artists,albums,albums.coverArt,albums.items"
    await client.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("kind", "resource", "include"),
    [
        ("albums", "userCollectionAlbums", "items,items.coverArt,items.artists"),
        ("artists", "userCollectionArtists", "items,items.profileArt"),
        ("playlists", "userCollectionPlaylists", "items,items.coverArt"),
    ],
)
async def test_library_page_resolves_items_and_next_cursor(
    tmp_path: Path, kind: str, resource: str, include: str
) -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            json={
                "data": [{"type": kind, "id": "1"}],
                "included": [{"type": kind, "id": "1", "attributes": {"name": "Saved"}}],
                "links": {"next": "https://example.invalid/path?page%5Bcursor%5D=next%2Bpage"},
            },
        )

    token_file = tmp_path / "auth.json"
    token_file.write_text(
        json.dumps({"access_token": "access", "expires_at": time.time() + 3600}),
        encoding="utf-8",
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        service = TidalService("client-id", "US", token_file, client)
        page = await service.library_page(kind, "previous+page")
    assert requests[0].url.path == f"/v2/{resource}/me/relationships/items"
    assert requests[0].url.params["include"] == include
    assert requests[0].url.params["page[cursor]"] == "previous+page"
    assert page["items"][0]["title"] == "Saved"
    assert page["next_cursor"] == "next+page"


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
                        queue_id="queue-42",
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
    assert state["queue_id"] == "queue-42"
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


@pytest.mark.asyncio
async def test_save_tracks_as_playlist_adds_in_batches_and_reports_a_failed_batch(
    tmp_path: Path,
) -> None:
    """Up Next, saved as a playlist (VIVA-49 queue_edit plan): batches of 20, partial result."""
    adds: list[int] = []
    fail_on_call = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/v2/playlists":
            return httpx.Response(
                201,
                json={"data": {"id": "p9", "type": "playlists", "attributes": {"name": "Mix"}}},
            )
        body = json.loads(request.content)
        adds.append(len(body["data"]))
        if len(adds) == fail_on_call:
            return httpx.Response(429, json={"errors": []})
        return httpx.Response(201)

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
    track_ids = [str(1000 + index) for index in range(45)]

    result = await service.save_tracks_as_playlist("Mix", track_ids)
    assert adds == [20, 20, 5]
    assert result["added"] == 45
    assert result["requested"] == 45
    assert result["failure"] is None
    assert result["playlist"] == {"id": "p9", "name": "Mix", "description": ""}

    adds.clear()
    fail_on_call = 2
    partial = await service.save_tracks_as_playlist("Mix", track_ids)
    assert partial["added"] == 20
    assert partial["failure"] and "429" in partial["failure"]
    await client.aclose()
