from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from beocontrol.api.routes_scenes import create_scene_routes
from beocontrol.scenes.store import SceneStore
from beocontrol.speakers import MozartSpeaker, SpeakerManager, SpeakerStatus


@pytest.mark.asyncio
async def test_capture_saves_fresh_state_and_rejects_duplicate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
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
    app.include_router(create_scene_routes(store, manager, "secret"))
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
    app.include_router(create_scene_routes(store, manager, "secret"))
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
