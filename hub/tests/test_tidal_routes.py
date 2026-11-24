from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from beocontrol.api import routes_tidal
from beocontrol.api.routes_tidal import create_tidal_routes
from beocontrol.speakers import MozartSpeaker, SpeakerManager
from beocontrol.tidal import TidalService


@pytest.mark.asyncio
async def test_tidal_routes_report_setup_required(tmp_path: Path) -> None:
    tidal = TidalService("", "US", tmp_path / "auth.json")
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, SpeakerManager(()), "token"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        status = await client.get("/tidal/status")
        connect = await client.get("/tidal/connect")
        search = await client.get("/tidal/search", params={"q": "song"})

    assert status.json() == {
        "configured": False,
        "connected": False,
        "account_actions_enabled": False,
    }
    assert connect.status_code == 503
    assert search.status_code == 503
    assert "BEO_TIDAL_CLIENT_ID" in search.json()["detail"]
    await tidal.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("supplied_token", "expected_status"),
    [(None, 401), ("wrong", 401), ("token", 200)],
)
async def test_control_token_validation_endpoint(
    tmp_path: Path,
    supplied_token: str | None,
    expected_status: int,
) -> None:
    tidal = TidalService("", "US", tmp_path / "auth.json")
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, SpeakerManager(()), "token"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/control/validate-token",
            headers={"X-BEO-TOKEN": supplied_token} if supplied_token else {},
        )

    assert response.status_code == expected_status
    if expected_status == 200:
        assert response.json() == {"authorized": True}
    await tidal.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("command", ["next", "previous"])
async def test_playback_navigation_route_uses_speaker_queue(
    tmp_path: Path,
    command: str,
) -> None:
    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")
            self.commands: list[str] = []

        async def playback_command(self, command: str) -> None:
            self.commands.append(command)

    class FakeSpeakerManager(SpeakerManager):
        def __init__(self, speaker: FakeSpeaker) -> None:
            self.speaker = speaker

        def get(self, speaker_id: str) -> MozartSpeaker | None:
            return self.speaker if speaker_id == "speaker-1" else None

    tidal = TidalService("", "US", tmp_path / "auth.json")
    speaker = FakeSpeaker()
    app = FastAPI()
    app.include_router(
        create_tidal_routes(tidal, FakeSpeakerManager(speaker), "token")
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            f"/speakers/speaker-1/playback/{command}",
            headers={"X-BEO-TOKEN": "token"},
        )

    assert response.status_code == 200
    assert response.json() == {"speaker_id": "speaker-1", "command": command}
    assert speaker.commands == [command]
    await tidal.close()


@pytest.mark.asyncio
async def test_tidal_account_mutations_require_hub_token(tmp_path: Path) -> None:
    class FakeTidal:
        def __init__(self) -> None:
            self.actions: list[tuple[object, ...]] = []

        async def add_track_to_favorites(self, track_id: str) -> None:
            self.actions.append(("favorite", track_id))

        async def remove_track_from_favorites(self, track_id: str) -> None:
            self.actions.append(("unfavorite", track_id))

        async def create_playlist(
            self, name: str, description: str
        ) -> dict[str, str]:
            self.actions.append(("create_playlist", name, description))
            return {"id": "p1", "name": name, "description": description}

        async def add_track_to_playlist(
            self, playlist_id: str, track_id: str
        ) -> None:
            self.actions.append(("playlist_track", playlist_id, track_id))

    tidal = FakeTidal()
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, SpeakerManager(()), "token"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        rejected = await client.post("/tidal/favorites/42")
        favorite = await client.post(
            "/tidal/favorites/42", headers={"X-BEO-TOKEN": "token"}
        )
        unfavorite = await client.delete(
            "/tidal/favorites/42", headers={"X-BEO-TOKEN": "token"}
        )
        playlist = await client.post(
            "/tidal/playlists",
            headers={"X-BEO-TOKEN": "token"},
            json={"name": "Evening", "description": "Quiet"},
        )
        added = await client.post(
            "/tidal/playlists/p1/tracks?track_id=42",
            headers={"X-BEO-TOKEN": "token"},
        )
        invalid_track = await client.post(
            "/tidal/favorites/not-a-track",
            headers={"X-BEO-TOKEN": "token"},
        )

    assert rejected.status_code == 401
    assert favorite.json() == {"track_id": "42", "status": "favorited"}
    assert unfavorite.json() == {"track_id": "42", "status": "removed"}
    assert playlist.json() == {
        "playlist": {"id": "p1", "name": "Evening", "description": "Quiet"}
    }
    assert added.json() == {
        "playlist_id": "p1",
        "track_id": "42",
        "status": "added",
    }
    assert invalid_track.status_code == 422
    assert tidal.actions == [
        ("favorite", "42"),
        ("unfavorite", "42"),
        ("create_playlist", "Evening", "Quiet"),
        ("playlist_track", "p1", "42"),
    ]


@pytest.mark.asyncio
async def test_play_route_waits_until_requested_track_advances(
    tmp_path: Path,
) -> None:
    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")
            self.track_id: str | None = None
            self.poll_count = 0

        async def play_tidal_track(self, _track: dict[str, object]) -> None:
            self.track_id = "previous-track"

        async def tidal_now_playing(self) -> dict[str, object]:
            if self.track_id == "previous-track":
                self.track_id = "42"
            self.poll_count += 1
            return {
                "source_internal_id": self.track_id,
                "state": "started",
                "position_ms": 0 if self.poll_count == 1 else 600,
            }

    class FakeSpeakerManager(SpeakerManager):
        def __init__(self, speaker: FakeSpeaker) -> None:
            self.speaker = speaker

        def get(self, speaker_id: str) -> MozartSpeaker | None:
            return self.speaker if speaker_id == "speaker-1" else None

    tidal = TidalService("", "US", tmp_path / "auth.json")
    speaker = FakeSpeaker()
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, FakeSpeakerManager(speaker), "token"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/speakers/speaker-1/tidal/play",
            headers={"X-BEO-TOKEN": "token"},
            json={"id": "42", "title": "Track"},
        )

    assert response.status_code == 200
    assert response.json() == {
        "speaker_id": "speaker-1",
        "track_id": "42",
        "status": "playing",
    }
    await tidal.close()


@pytest.mark.asyncio
async def test_play_route_reports_when_playback_does_not_advance(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def no_wait(_seconds: float) -> None:
        return None

    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")

        async def play_tidal_track(self, _track: dict[str, object]) -> None:
            return None

        async def tidal_now_playing(self) -> dict[str, object]:
            return {
                "source_internal_id": "42",
                "state": "started",
                "position_ms": 0,
            }

    class FakeSpeakerManager(SpeakerManager):
        def get(self, _speaker_id: str) -> MozartSpeaker:
            return FakeSpeaker()

    monkeypatch.setattr(routes_tidal.asyncio, "sleep", no_wait)
    tidal = TidalService("", "US", tmp_path / "auth.json")
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, FakeSpeakerManager(()), "token"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/speakers/speaker-1/tidal/play",
            headers={"X-BEO-TOKEN": "token"},
            json={"id": "42", "title": "Track"},
        )

    assert response.status_code == 504
    assert response.json()["detail"] == (
        "The speaker selected Track, but playback did not advance. "
        "Vivaldi's Tidal login only enables search; confirm Tidal is signed in "
        "on the speaker in the Bang & Olufsen app."
    )
    await tidal.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("with_token", [False, True])
async def test_seek_route_requires_token_and_seeks_to_requested_position(
    tmp_path: Path,
    with_token: bool,
) -> None:
    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")
            self.seek_position: int | None = None

        async def seek_to_position(self, position_ms: int) -> None:
            self.seek_position = position_ms

    class FakeSpeakerManager(SpeakerManager):
        def __init__(self, speaker: FakeSpeaker) -> None:
            self.speaker = speaker

        def get(self, speaker_id: str) -> MozartSpeaker | None:
            return self.speaker if speaker_id == "speaker-1" else None

    tidal = TidalService("", "US", tmp_path / "auth.json")
    speaker = FakeSpeaker()
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, FakeSpeakerManager(speaker), "token"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/speakers/speaker-1/playback/seek",
            headers={"X-BEO-TOKEN": "token"} if with_token else {},
            json={"position_ms": 90500},
        )

    assert response.status_code == (200 if with_token else 401)
    if with_token:
        assert response.json() == {"speaker_id": "speaker-1", "position_ms": 90500}
        assert speaker.seek_position == 90500
    else:
        assert speaker.seek_position is None
    await tidal.close()
