from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from beocontrol.api.routes_scenes import create_scene_routes
from beocontrol.hue import HueError, HueService
from beocontrol.scenes.models import Scene
from beocontrol.scenes.store import SceneStore
from beocontrol.speakers import MozartSpeaker, SpeakerManager, SpeakerStatus
from beocontrol.tidal import TidalService


@pytest_asyncio.fixture
async def tidal(tmp_path: Path) -> AsyncIterator[TidalService]:
    service = TidalService("", "US", tmp_path / "tidal-auth.json")
    yield service
    await service.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["albums", "playlists"])
async def test_scene_music_replaces_queue_and_reports_failures(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tidal: TidalService, kind: str
) -> None:
    store = SceneStore(tmp_path / "scenes.json")
    manager = SpeakerManager((), tmp_path / "speakers.json")
    speaker = manager.add("127.0.0.1", "Speaker")
    rebuild = AsyncMock()
    monkeypatch.setattr(speaker, "rebuild_tidal_queue", rebuild)
    tracks = AsyncMock(return_value=["1", "2"])
    monkeypatch.setattr(tidal, "collection_track_ids", tracks)
    hue = HueService(tmp_path / "hue.json", manager.get)
    activate = AsyncMock()
    monkeypatch.setattr(hue, "activate_scene", activate)
    app = FastAPI()
    app.include_router(create_scene_routes(store, manager, "secret", hue, tidal))
    now = datetime.now(UTC).isoformat()
    payload = {
        "id": "evening", "name": "Evening", "created_at": now, "updated_at": now,
        "actions": [], "hue_scene_id": "hue-123",
        "music": {
            "speaker_id": speaker.speaker_id, "kind": kind,
            "collection_id": "collection-123", "title": "Favorite music",
        },
    }
    headers = {"X-BEO-TOKEN": "secret"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.post("/scenes", json=payload, headers=headers)).status_code == 200
        assert (await client.get("/scenes")).json()[0]["music"] == payload["music"]
        assert (await client.post("/scenes/evening/apply")).status_code == 401
        tracks.assert_not_awaited()
        results = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert [item["status"] for item in results] == ["ok", "ok"]
        assert results[1]["music_speaker_id"] == speaker.speaker_id
        tracks.assert_awaited_once_with(kind, "collection-123")
        rebuild.assert_awaited_once_with(["1", "2"], resume=False)

        rebuild.reset_mock()
        tracks.side_effect = RuntimeError("Tidal unavailable")
        failed = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert failed[0]["status"] == "ok"
        assert failed[1]["status"] == "error"
        assert failed[1]["message"] == "Tidal unavailable"
        rebuild.assert_not_awaited()

        tracks.side_effect = None
        tracks.return_value = []
        empty = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert empty[1]["message"] == "No playable tracks found"
        rebuild.assert_not_awaited()

        tracks.return_value = ["1", "2"]
        rebuild.side_effect = RuntimeError("Speaker rejected queue")
        failed_queue = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert failed_queue[0]["status"] == "ok"
        assert failed_queue[1]["message"] == "Speaker rejected queue"
        rebuild.side_effect = None

        payload["music"]["speaker_id"] = "missing"
        await client.put("/scenes/evening", json=payload, headers=headers)
        tracks.reset_mock()
        offline = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert offline[1]["status"] == "offline"
        tracks.assert_not_awaited()

        payload["music"]["collection_id"] = "../invalid"
        assert (await client.put("/scenes/evening", json=payload, headers=headers)).status_code == 422


@pytest.mark.asyncio
async def test_scene_saves_and_applies_hue_with_independent_results(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tidal: TidalService
) -> None:
    store = SceneStore(tmp_path / "scenes.json")
    manager = SpeakerManager((), tmp_path / "speakers.json")
    speaker = manager.add("127.0.0.1", "Speaker")
    set_volume = AsyncMock()
    monkeypatch.setattr(speaker, "set_volume", set_volume)
    hue = HueService(tmp_path / "hue.json", manager.get)
    activate = AsyncMock()
    monkeypatch.setattr(hue, "activate_scene", activate)
    app = FastAPI()
    app.include_router(create_scene_routes(store, manager, "secret", hue, tidal))
    now = datetime.now(UTC).isoformat()
    payload = {
        "id": "evening", "name": "Evening", "created_at": now, "updated_at": now,
        "actions": [{"speaker_id": speaker.speaker_id, "volume": 25}],
        "hue_scene_id": "hue-123",
    }
    headers = {"X-BEO-TOKEN": "secret"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.post("/scenes", json=payload, headers=headers)).status_code == 200
        assert (await client.get("/scenes")).json()[0]["hue_scene_id"] == "hue-123"
        assert (await client.post("/scenes/evening/apply")).status_code == 401
        results = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert results == [
            {"speaker_id": speaker.speaker_id, "status": "ok", "message": None},
            {"hue_scene_id": "hue-123", "status": "ok", "message": None},
        ]
        set_volume.assert_awaited_once_with(25)
        activate.assert_awaited_once_with("hue-123")

        activate.side_effect = HueError("bridge unavailable")
        failed = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert failed[0]["status"] == "ok"
        assert failed[1]["status"] == "error"
        assert failed[1]["message"] == "bridge unavailable"

        payload["actions"] = [{"speaker_id": "missing", "volume": 25}]
        activate.side_effect = None
        await client.put("/scenes/evening", json=payload, headers=headers)
        partial = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert partial[0]["status"] == "offline"
        assert partial[1]["status"] == "ok"

        payload["actions"] = []
        await client.put("/scenes/evening", json=payload, headers=headers)
        hue_only = (await client.post("/scenes/evening/apply", headers=headers)).json()
        assert len(hue_only) == 1 and hue_only[0]["status"] == "ok"

        payload["hue_scene_id"] = None
        await client.put("/scenes/evening", json=payload, headers=headers)
        activate.reset_mock()
        assert (await client.post("/scenes/evening/apply", headers=headers)).json() == []
        activate.assert_not_awaited()

        payload["hue_scene_id"] = "../invalid"
        assert (await client.put("/scenes/evening", json=payload, headers=headers)).status_code == 422


@pytest.mark.asyncio
async def test_favorite_scene_is_persisted_and_requires_token(tmp_path: Path, tidal: TidalService) -> None:
    store = SceneStore(tmp_path / "scenes.json")
    now = datetime.now(UTC)
    store.save(Scene(id="evening", name="Evening", created_at=now, updated_at=now))
    manager = SpeakerManager((), tmp_path / "speakers.json")
    app = FastAPI()
    app.include_router(create_scene_routes(store, manager, "secret", HueService(tmp_path / "hue.json", manager.get), tidal))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        path = "/scenes/evening/favorite"
        assert (await client.put(path, json={"favorite": True})).status_code == 401
        headers = {"X-BEO-TOKEN": "secret"}
        assert (await client.put(path, json={"favorite": True}, headers=headers)).json()["favorite"]
        assert (await client.get("/scenes")).json()[0]["favorite"] is True
        assert (await client.put(path, json={"favorite": False}, headers=headers)).json()["favorite"] is False
        assert (await client.put("/scenes/missing/favorite", json={"favorite": True}, headers=headers)).status_code == 404
    assert store.get("evening").favorite is False


@pytest.mark.asyncio
async def test_capture_saves_fresh_state_and_rejects_duplicate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tidal: TidalService
) -> None:
    async def refresh(self: MozartSpeaker) -> SpeakerStatus:
        return SpeakerStatus(
            speaker_id=self.speaker_id, host=self.host, online=True, volume=0, source="tidal"
        )

    monkeypatch.setattr(MozartSpeaker, "refresh", refresh)
    manager = SpeakerManager((), tmp_path / "speakers.json")
    manager.add("192.168.1.50", "Balance")
    store = SceneStore(tmp_path / "scenes.json")
    app = FastAPI()
    app.include_router(create_scene_routes(store, manager, "secret", HueService(tmp_path / "hue.json", manager.get), tidal))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        params = {"name": "  Evening! Music  ", "speaker_id": "speaker-1"}
        unauthorized = await client.post("/scenes/capture", params=params)
        captured = await client.post(
            "/scenes/capture", params=params, headers={"X-BEO-TOKEN": "secret"}
        )
        duplicate = await client.post(
            "/scenes/capture", params=params, headers={"X-BEO-TOKEN": "secret"}
        )

    assert unauthorized.status_code == 401
    assert captured.status_code == 200
    assert captured.json()["id"] == "evening-music"
    assert captured.json()["name"] == "Evening! Music"
    action = captured.json()["actions"][0]
    assert (action["speaker_id"], action["volume"], action["source"]) == (
        "speaker-1", 0, "tidal"
    )
    assert duplicate.status_code == 409
    assert store.get("evening-music").created_at.isoformat() == captured.json()["created_at"].replace(
        "Z", "+00:00"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("name", "online", "volume", "source", "expected"),
    [
        ("!!!", True, 10, "tidal", 422),
        (" " * 3, True, 10, "tidal", 422),
        ("x" * 101, True, 10, "tidal", 422),
        ("Offline", False, 10, "tidal", 503),
        ("Empty", True, None, None, 422),
        ("Volume only", True, 0, None, 200),
        ("Source only", True, None, "tidal", 200),
    ],
)
async def test_capture_validates_state(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    tidal: TidalService,
    name: str,
    online: bool,
    volume: int | None,
    source: str | None,
    expected: int,
) -> None:
    async def refresh(self: MozartSpeaker) -> SpeakerStatus:
        return SpeakerStatus(
            speaker_id=self.speaker_id, host=self.host, online=online, volume=volume, source=source
        )

    monkeypatch.setattr(MozartSpeaker, "refresh", refresh)
    manager = SpeakerManager((), tmp_path / "speakers.json")
    manager.add("192.168.1.50", "Balance")
    store = SceneStore(tmp_path / "scenes.json")
    app = FastAPI()
    app.include_router(create_scene_routes(store, manager, "secret", HueService(tmp_path / "hue.json", manager.get), tidal))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/scenes/capture",
            params={"name": name, "speaker_id": "speaker-1"},
            headers={"X-BEO-TOKEN": "secret"},
        )

    assert response.status_code == expected
    if expected == 200:
        assert response.json()["actions"][0]["volume"] == volume
        assert response.json()["actions"][0]["source"] == source
    else:
        assert store.list() == []


@pytest.mark.asyncio
async def test_scene_schedules_save_and_reject_a_fifth_time(tmp_path: Path, tidal: TidalService) -> None:
    # Source: VIVA-49 scene schedules - at most 4 times per scene, exposed with the last scheduled result.
    store = SceneStore(tmp_path / "scenes.json")
    manager = SpeakerManager((), tmp_path / "speakers.json")
    app = FastAPI()
    app.include_router(create_scene_routes(store, manager, "secret", HueService(tmp_path / "hue.json", manager.get), tidal))
    now = datetime.now(UTC).isoformat()
    times = [{"time": f"0{hour}:15", "days": [5, 6, 5], "enabled": True} for hour in range(1, 5)]
    payload = {"id": "wake", "name": "Wake", "created_at": now, "updated_at": now, "schedules": times}
    headers = {"X-BEO-TOKEN": "secret"}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        saved = await client.post("/scenes", json=payload, headers=headers)
        assert saved.json()["schedules"][0] == {"time": "01:15", "days": [5, 6], "enabled": True}
        payload["schedules"].append({"time": "09:00", "days": [0], "enabled": True})
        assert (await client.put("/scenes/wake", json=payload, headers=headers)).status_code == 422
        assert (await client.get("/scenes/scheduled-runs")).json() == {}
