from pathlib import Path
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from mozart_api.models import PlaybackContentMetadata, PlayQueueSettings

from beocontrol.api import routes_tidal
from beocontrol.api.routes_tidal import create_tidal_routes
from beocontrol.speakers import MozartSpeaker, SpeakerManager, SpeakerQueueItem
from beocontrol.tidal import TidalService


@pytest.mark.asyncio
async def test_album_view_uses_queue_ids_for_adjacent_tracks(tmp_path: Path) -> None:
    ids = [
        "00000000-0000-0000-0000-000000000001",
        "00000000-0000-0000-0000-000000000002",
        "00000000-0000-0000-0000-000000000003",
    ]

    class FakeTidal(TidalService):
        async def tracks_by_ids(self, track_ids: list[str]) -> dict[str, dict[str, object]]:
            return {
                track_id: {"title": f"Track {track_id}", "artist": "Artist", "album": "Album"}
                for track_id in track_ids
            }

    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")
            self.current = UUID(ids[1])
            self.fail = False
            self.repeat = "none"
            self.foreign_next = False
            self.meta_source = "7"

        async def get_queue_snapshot(            self,
        ) -> tuple[list[SpeakerQueueItem], PlaybackContentMetadata | None, bool]:
            if self.fail:
                raise RuntimeError("queue unavailable")
            items = [
                SpeakerQueueItem(queueId=ids[0], source="tidal", sourceInternalId="7"),
                SpeakerQueueItem(queueId=ids[1], source="tidal", sourceInternalId="7"),
                SpeakerQueueItem(
                    queueId=ids[2],
                    source="radio" if self.foreign_next else "tidal",
                    sourceInternalId="7" if self.foreign_next else "9",
                ),
            ]
            metadata = PlaybackContentMetadata(
                queueId=self.current, title="Playing", artistName="Current artist",
                albumName="Current album", sourceInternalId=self.meta_source,
            )
            return items, metadata, False

        async def get_queue_settings(self) -> PlayQueueSettings:
            return PlayQueueSettings(repeat=self.repeat, shuffle=True)

    class FakeSpeakerManager(SpeakerManager):
        def __init__(self, speaker: FakeSpeaker) -> None:
            self.speaker = speaker

        def get(self, speaker_id: str) -> MozartSpeaker | None:
            return self.speaker if speaker_id == "speaker-1" else None

    tidal = FakeTidal("", "US", tmp_path / "auth.json")
    speaker = FakeSpeaker()
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, FakeSpeakerManager(speaker), "token"))
    path = "/speakers/speaker-1/playback/queue/context"

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        context = (await client.get(path)).json()
        assert context["queue_id"] == ids[1]
        assert context["position_known"] is True
        assert context["previous"]["title"] == "Track 7"
        assert context["current"]["title"] == "Playing"
        assert context["current"]["artist"] == "Current artist"
        assert context["current"]["album"] == "Current album"
        assert context["current"]["source_internal_id"] == "7"
        assert context["next"]["title"] == "Track 9"
        assert context["shuffle"] is True

        speaker.foreign_next = True
        mixed = (await client.get(path)).json()
        assert mixed["next"]["title"] == "Track details unavailable"
        assert mixed["next"]["artist"] == "radio"
        speaker.foreign_next = False

        speaker.current = UUID(ids[0])
        first = (await client.get(path)).json()
        assert first["previous"] is None
        assert first["next"]["title"] == "Track 7"

        speaker.current = UUID(ids[2])
        speaker.repeat = "all"
        wrapped = (await client.get(path)).json()
        assert wrapped["previous"]["title"] == "Track 7"
        assert wrapped["next"]["title"] == "Track 7"
        assert wrapped["before_previous"]["title"] == "Track 7"
        assert wrapped["after_next"]["title"] == "Track 7"
        assert context["before_previous"] is None and context["after_next"] is None

        speaker.current = UUID("00000000-0000-0000-0000-000000000099")
        unknown = (await client.get(path)).json()
        assert unknown["position_known"] is False
        assert unknown["current"]["title"] == "Playing"
        assert unknown["previous"] is None and unknown["next"] is None

        speaker.meta_source = "9"
        by_track = (await client.get(path)).json()
        assert by_track["position_known"] is True
        assert by_track["previous"]["title"] == "Track 7"
        assert by_track["next"]["title"] == "Track 7"
        speaker.meta_source = "7"
        speaker.fail = True
        failure = await client.get(path)
        assert failure.status_code == 502
        assert "queue unavailable" in failure.json()["detail"]
        assert (await client.get("/speakers/missing/playback/queue/context")).status_code == 404
    await tidal.close()


@pytest.mark.asyncio
async def test_speaker_queue_routes_and_current_position(tmp_path: Path) -> None:
    class FakeTidal(TidalService):
        async def tracks_by_ids(self, track_ids: list[str]) -> dict[str, dict[str, object]]:
            return {track_id: {"id": track_id, "title": f"Track {track_id}"} for track_id in track_ids}

    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")
            self.current: str | None = "current"
            self.added: list[str] = []
            self.settings = PlayQueueSettings(repeat="track", shuffle=False)
            self.extra = 0
            self.fail = False

        async def get_play_queue(self) -> tuple[list[SpeakerQueueItem], str | None, bool]:
            if self.fail:
                raise RuntimeError("queue unavailable")
            items = [
                SpeakerQueueItem(queueId="past", source="tidal", sourceInternalId="1"),
                SpeakerQueueItem(queueId="current", source="tidal", sourceInternalId="1"),
                SpeakerQueueItem(queueId="next", source="tidal", sourceInternalId="1"),
                SpeakerQueueItem(queueId="other", source="radio", sourceInternalId="1"),
            ]
            items.extend(
                SpeakerQueueItem(queueId=str(index), source="tidal", sourceInternalId="1")
                for index in range(self.extra)
            )
            return items, self.current, False

        async def get_queue_settings(self) -> PlayQueueSettings:
            return self.settings

        async def set_queue_settings(
            self, *, repeat: str | None = None, shuffle: bool | None = None
        ) -> PlayQueueSettings:
            if repeat is not None:
                self.settings.repeat = repeat
            if shuffle is not None:
                self.settings.shuffle = shuffle
            return self.settings

        async def enqueue_tidal_track(self, track_id: str) -> None:
            self.added.append(track_id)

    class FakeSpeakerManager(SpeakerManager):
        def __init__(self, speaker: FakeSpeaker) -> None:
            self.speaker = speaker

        def get(self, speaker_id: str) -> MozartSpeaker | None:
            return self.speaker if speaker_id == "speaker-1" else None

    tidal = FakeTidal("", "US", tmp_path / "auth.json")
    speaker = FakeSpeaker()
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, FakeSpeakerManager(speaker), "token"))
    path = "/speakers/speaker-1/playback/queue"
    headers = {"X-BEO-TOKEN": "token"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(path)
        assert response.status_code == 200
        queue = response.json()
        assert queue["current_found"] is True
        assert [item["queue_id"] for item in queue["items"]] == ["next", "other"]
        assert queue["items"][0]["track"]["title"] == "Track 1"
        assert queue["items"][1]["track"] is None
        assert queue["repeat"] == "track"
        assert queue["shuffle"] is False
        speaker.current = None
        unknown = (await client.get(path)).json()
        assert unknown["current_found"] is False
        assert len(unknown["items"]) == 4
        speaker.current = "current"
        speaker.extra = 120
        limited = (await client.get(path)).json()
        assert len(limited["items"]) == 99
        assert limited["upcoming_total"] == 122
        assert limited["keep_limit"] == 100
        assert limited["current_queue_id"] == "current"
        assert limited["truncated"] is True
        assert limited["editable"] is False
        speaker.fail = True
        failure = await client.get(path)
        assert failure.status_code == 502
        assert "queue unavailable" in failure.json()["detail"]
        speaker.fail = False
        assert (await client.get("/speakers/missing/playback/queue")).status_code == 404
        assert (await client.post(path + "/tracks", json={"id": "123"})).status_code == 401
        assert (await client.post(path + "/tracks", headers=headers, json={"id": "bad"})).status_code == 422
        assert (await client.post(path + "/tracks", headers=headers, json={"id": "123"})).status_code == 200
        assert speaker.added == ["123"]
        assert (await client.put(path + "/settings", json={"shuffle": True})).status_code == 401
        assert (await client.put(path + "/settings", headers=headers, json={})).status_code == 422
        assert (await client.put(path + "/settings", headers=headers, json={"shuffle": "true"})).status_code == 422
        result = await client.put(path + "/settings", headers=headers, json={"shuffle": True})
        assert result.json()["shuffle"] is True
        assert result.json()["repeat"] == "track"
        result = await client.put(path + "/settings", headers=headers, json={"repeat": "all"})
        assert result.json()["repeat"] == "all"
        assert result.json()["shuffle"] is True
    await tidal.close()


@pytest.mark.asyncio
async def test_repeat_routes_authenticate_validate_and_report_failures(tmp_path: Path) -> None:
    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")
            self.mode = "all"
            self.fail = False

        async def get_repeat_mode(self) -> str:
            if self.fail:
                raise RuntimeError("unavailable")
            return self.mode

        async def set_repeat_one(self, enabled: bool) -> str:
            if self.fail:
                raise RuntimeError("unavailable")
            self.mode = "track" if enabled else "none"
            return self.mode

    class FakeSpeakerManager(SpeakerManager):
        def __init__(self, speaker: FakeSpeaker) -> None:
            self.speaker = speaker

        def get(self, speaker_id: str) -> MozartSpeaker | None:
            return self.speaker if speaker_id == "speaker-1" else None

    tidal = TidalService("", "US", tmp_path / "auth.json")
    speaker = FakeSpeaker()
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, FakeSpeakerManager(speaker), "token"))
    path = "/speakers/speaker-1/playback/repeat"
    headers = {"X-BEO-TOKEN": "token"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get(path)).json()["repeat"] == "all"
        assert (await client.put(path, json={"enabled": True})).status_code == 401
        assert speaker.mode == "all"
        assert (await client.put(path, headers=headers, json={"enabled": "true"})).status_code == 422
        assert (await client.put(path, headers=headers, json={"enabled": True})).json()["repeat"] == "track"
        assert (await client.put(path, headers=headers, json={"enabled": False})).json()["repeat"] == "none"
        assert (await client.get("/speakers/missing/playback/repeat")).status_code == 404
        speaker.fail = True
        assert (await client.get(path)).status_code == 502
        failure = await client.put(path, headers=headers, json={"enabled": True})
        assert failure.status_code == 502
        assert "unavailable" in failure.json()["detail"]
    await tidal.close()


@pytest.mark.asyncio
async def test_library_route_forwards_cursor_and_rejects_unknown_kind(tmp_path: Path) -> None:
    class FakeTidal(TidalService):
        async def library_page(self, kind: str, cursor: str | None = None) -> dict[str, object]:
            return {"items": [{"kind": kind}], "next_cursor": cursor}

    tidal = FakeTidal("client-id", "US", tmp_path / "auth.json")
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, SpeakerManager(()), "token"))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/tidal/library/albums", params={"cursor": "next+page"})
        invalid = await client.get("/tidal/library/tracks")

    assert response.json() == {"items": [{"kind": "albums"}], "next_cursor": "next+page"}
    assert invalid.status_code == 422
    await tidal.close()


@pytest.mark.asyncio
async def test_track_details_route_validates_id_and_handles_tidal_errors(tmp_path: Path) -> None:
    class FakeTidal(TidalService):
        async def track_details(self, track_id: str) -> dict[str, object]:
            if track_id == "43":
                raise TypeError("Invalid response")
            return {"artists": [{"name": "Artist"}], "album": None}

    tidal = FakeTidal("client-id", "US", tmp_path / "auth.json")
    app = FastAPI()
    app.include_router(create_tidal_routes(tidal, SpeakerManager(()), "token"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        success = await client.get("/tidal/tracks/42/details")
        invalid = await client.get("/tidal/tracks/invalid/details")
        failure = await client.get("/tidal/tracks/43/details")

    assert success.json() == {"artists": [{"name": "Artist"}], "album": None}
    assert invalid.status_code == 422
    assert failure.status_code == 502
    await tidal.close()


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


@pytest.mark.asyncio
async def test_save_queue_as_playlist_sends_playing_song_and_up_next(tmp_path: Path) -> None:
    """Save as playlist (VIVA-49 queue_edit plan): playing song plus Up Next, Tidal songs only."""
    saved: list[tuple[str, list[str]]] = []

    class FakeTidal(TidalService):
        async def save_tracks_as_playlist(self, name: str, track_ids: list[str]) -> dict[str, object]:
            saved.append((name, track_ids))
            return {"playlist": {"id": "p1", "name": name}, "added": len(track_ids),
                    "requested": len(track_ids), "failure": None}

    class FakeSpeaker(MozartSpeaker):
        def __init__(self) -> None:
            super().__init__("speaker-1", "127.0.0.1")
            self.current: str | None = "c"

        async def get_play_queue(self) -> tuple[list[SpeakerQueueItem], str | None, bool]:
            return [
                SpeakerQueueItem(queueId="p", source="tidal", sourceInternalId="10"),
                SpeakerQueueItem(queueId="c", source="tidal", sourceInternalId="11"),
                SpeakerQueueItem(queueId="n", source="tidal", sourceInternalId="12"),
                SpeakerQueueItem(queueId="r", source="radio", sourceInternalId="x"),
                SpeakerQueueItem(queueId="m", source="tidal", sourceInternalId="13"),
            ], self.current, False

    class FakeSpeakerManager(SpeakerManager):
        def __init__(self, speaker: FakeSpeaker) -> None:
            self.speaker = speaker

        def get(self, speaker_id: str) -> MozartSpeaker | None:
            return self.speaker if speaker_id == "speaker-1" else None

    speaker = FakeSpeaker()
    app = FastAPI()
    app.include_router(
        create_tidal_routes(FakeTidal("", "US", tmp_path / "auth.json"), FakeSpeakerManager(speaker), "token")
    )
    path = "/speakers/speaker-1/playback/queue/playlist"
    headers = {"X-BEO-TOKEN": "token"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.post(path, json={"name": "Mix"})).status_code == 401
        response = await client.post(path, headers=headers, json={"name": "Up Next, 2027-01-05"})
        assert response.status_code == 200
        body = response.json()
        assert saved == [("Up Next, 2027-01-05", ["11", "12", "13"])]
        assert body["added"] == 3
        assert body["skipped"] == 1
        assert body["truncated"] is False
        speaker.current = None
        assert (await client.post(path, headers=headers, json={"name": "Mix"})).status_code == 422
