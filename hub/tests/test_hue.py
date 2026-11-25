import asyncio
import io
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from PIL import Image

from beocontrol.api.routes_hue import create_hue_routes
from beocontrol.hue import (
    HueError,
    HuePairingError,
    HueService,
    ScheduleEntry,
    SyncConfig,
    SyncTarget,
    TriggerConfig,
    extract_palette,
    rgb_to_xy,
)


def png(*bands: tuple[int, int, int]) -> bytes:
    image = Image.new("RGB", (60, 60))
    width = 60 // len(bands)
    for index, color in enumerate(bands):
        image.paste(color, (index * width, 0, (index + 1) * width, 60))
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


class FakeSpeaker:
    def __init__(self) -> None:
        self.track = {"title": "A", "artist": "B", "source_internal_id": "1", "artwork_url": "https://art/1.png"}

    async def tidal_now_playing(self):
        return self.track


def make_service(tmp_path: Path, handler, speaker: FakeSpeaker | None = None) -> HueService:
    speaker = speaker or FakeSpeaker()
    art = httpx.MockTransport(lambda request: httpx.Response(200, content=png((200, 20, 20), (20, 20, 200))))
    service = HueService(
        tmp_path / "hue.json",
        lambda speaker_id: speaker,
        transport=httpx.MockTransport(handler),
        artwork_transport=art,
    )
    service.bridge_host = "192.168.1.20"
    service.app_key = "key"
    return service


def test_palette_prefers_vivid_distinct_colors_and_skips_near_black() -> None:
    palette = extract_palette(png((200, 20, 20), (10, 10, 10), (20, 20, 200)))

    assert "#0a0a0a" not in palette
    assert len(palette) == 2
    assert rgb_to_xy(255, 255, 255) == pytest.approx((0.3227, 0.329), abs=0.01)
    assert rgb_to_xy(0, 0, 0) == (0.3127, 0.329)


@pytest.mark.asyncio
async def test_pairing_requires_link_button_then_stores_key(tmp_path: Path) -> None:
    pressed = False

    def handler(request: httpx.Request) -> httpx.Response:
        if not pressed:
            return httpx.Response(200, json=[{"error": {"type": 101, "description": "link button not pressed"}}])
        return httpx.Response(200, json=[{"success": {"username": "abc", "clientkey": "ck"}}])

    service = HueService(tmp_path / "hue.json", lambda _id: None, transport=httpx.MockTransport(handler))
    with pytest.raises(HuePairingError):
        await service.pair("192.168.1.20")
    with pytest.raises(HueError):
        await service.pair("example.com")
    pressed = True
    await service.pair("192.168.1.20")

    reloaded = HueService(tmp_path / "hue.json", lambda _id: None)
    assert reloaded.paired and reloaded.app_key == "abc"


@pytest.mark.asyncio
async def test_sync_applies_once_per_track_and_spreads_colors(tmp_path: Path) -> None:
    puts: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        puts.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={"errors": [], "data": []})

    speaker = FakeSpeaker()
    service = make_service(tmp_path, handler, speaker)
    service.configure_sync(
        SyncConfig(
            enabled=True,
            speaker_id="speaker-1",
            brightness=60,
            targets=[
                SyncTarget(type="light", id="l1"),
                SyncTarget(type="grouped_light", id="g1"),
            ],
        )
    )

    assert await service.sync_once() is True
    assert await service.sync_once() is False
    speaker.track = {**speaker.track, "source_internal_id": "2", "artwork_url": "https://art/2.png"}
    assert await service.sync_once() is True

    assert [path for path, _ in puts[:2]] == [
        "/clip/v2/resource/light/l1",
        "/clip/v2/resource/grouped_light/g1",
    ]
    assert len(puts) == 4
    first, second = puts[0][1], puts[1][1]
    assert first["dimming"]["brightness"] == 60
    assert first["dynamics"]["duration"] == 2000
    assert first["color"] != second["color"]


@pytest.mark.asyncio
async def test_disabled_sync_does_nothing_and_resources_are_summarized(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        data = {
            "/clip/v2/resource/light": [
                {"id": "l1", "metadata": {"name": "Lamp"}, "on": {"on": True}, "color": {}}
            ],
            "/clip/v2/resource/room": [
                {
                    "id": "r1",
                    "metadata": {"name": "Den"},
                    "children": [{"rid": "d1", "rtype": "device"}],
                    "services": [{"rid": "g1", "rtype": "grouped_light"}],
                }
            ],
            "/clip/v2/resource/zone": [],
            "/clip/v2/resource/device": [
                {"id": "d1", "services": [{"rid": "l1", "rtype": "light"}]}
            ],
            "/clip/v2/resource/scene": [
                {"id": "s1", "metadata": {"name": "Relax"}, "group": {"rid": "r1", "rtype": "room"}}
            ],
        }[request.url.path]
        return httpx.Response(200, json={"errors": [], "data": data})

    service = make_service(tmp_path, handler)
    assert await service.sync_once() is False
    resources = await service.resources()

    assert resources["rooms"] == [
        {"id": "r1", "grouped_light_id": "g1", "name": "Den", "light_count": 1}
    ]
    assert resources["lights"][0]["supports_color"] is True
    assert resources["scenes"][0]["group_name"] == "Den"


@pytest.mark.asyncio
async def test_routes_require_token_and_validate_sync(tmp_path: Path) -> None:
    service = make_service(tmp_path, lambda request: httpx.Response(200, json={"errors": []}))
    app = FastAPI()
    app.include_router(create_hue_routes(service, "secret"))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        headers = {"X-BEO-TOKEN": "secret"}
        body = {"enabled": True, "speaker_id": "speaker-1", "targets": []}
        denied = await client.put("/hue/sync", json=body)
        invalid = await client.put("/hue/sync", json=body, headers=headers)
        body["targets"] = [{"type": "light", "id": "l1"}]
        saved = await client.put("/hue/sync", json=body, headers=headers)
        status = await client.get("/hue/status")
        scene = await client.post("/hue/scenes/s1/activate", headers=headers)

    assert (denied.status_code, invalid.status_code, saved.status_code) == (401, 422, 200)
    assert status.json()["sync"]["targets"][0]["id"] == "l1"
    assert "app_key" not in status.text
    assert scene.status_code == 200


def test_pulse_period_halves_tempo_to_stay_under_bridge_limits() -> None:
    assert HueService.pulse_period(60, 1) == 1.0
    assert HueService.pulse_period(120, 1) == 1.0
    assert HueService.pulse_period(120, 8) == 2.0


@pytest.mark.asyncio
async def test_pulse_alternates_brightness_only_while_playing_with_tempo(tmp_path: Path) -> None:
    puts: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        puts.append(json.loads(request.content))
        return httpx.Response(200, json={"errors": []})

    service = make_service(tmp_path, handler)
    service.configure_sync(
        SyncConfig(
            enabled=True,
            speaker_id="speaker-1",
            brightness=80,
            pulse=True,
            pulse_depth=50,
            targets=[SyncTarget(type="light", id="l1")],
        )
    )
    assert await service.pulse_once() == 1.0 and not puts

    service.bpm, service._playing = 60.0, True
    assert await service.pulse_once() == 1.0
    await service.pulse_once()

    assert [body["dimming"]["brightness"] for body in puts] == [80.0, 40.0]
    assert "color" not in puts[0] and puts[0]["dynamics"]["duration"] == 900


@pytest.mark.asyncio
async def test_rotate_shifts_palette_across_lights_with_slow_fade(tmp_path: Path) -> None:
    puts: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        puts.append({"path": request.url.path, **json.loads(request.content)})
        return httpx.Response(200, json={"errors": []})

    service = make_service(tmp_path, handler)
    service.configure_sync(
        SyncConfig(
            enabled=True,
            speaker_id="speaker-1",
            rotate=True,
            rotate_seconds=20,
            targets=[SyncTarget(type="light", id="l1"), SyncTarget(type="light", id="l2")],
        )
    )
    service.last_palette = ["#ff0000", "#00ff00", "#0000ff"]
    assert await service.rotate_once() == 1.0 and not puts

    service._playing = True
    assert await service.rotate_once() == 20.0
    first = {p["path"]: p["color"]["xy"] for p in puts}
    await service.rotate_once()
    second = {p["path"]: p["color"]["xy"] for p in puts[2:]}

    assert puts[0]["dynamics"]["duration"] == 10000
    paths = list(first)
    assert first[paths[1]] == second[paths[0]] and first != second


@pytest.mark.asyncio
async def test_beat_flashes_next_color_then_decays_and_rate_limits(tmp_path: Path) -> None:
    puts: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        puts.append(json.loads(request.content))
        return httpx.Response(200, json={"errors": []})

    service = make_service(tmp_path, handler)
    service.configure_sync(
        SyncConfig(
            enabled=True,
            speaker_id="speaker-1",
            brightness=80,
            rotate=True,
            targets=[SyncTarget(type="light", id="l1")],
        )
    )
    assert not await service.beat()

    service.last_palette = ["#ff0000", "#00ff00"]
    assert await service.beat()
    assert not await service.beat()
    await asyncio.sleep(0.4)

    assert puts[0]["dimming"]["brightness"] == 80.0 and puts[0]["dynamics"]["duration"] == 60
    assert puts[1]["dimming"]["brightness"] == 28.0 and "color" not in puts[1]
    service._playing = True
    assert await service.rotate_once() == 1.0 and len(puts) == 2


@pytest.mark.asyncio
async def test_bpm_lookup_uses_isrc_and_caches_including_misses(tmp_path: Path) -> None:
    from beocontrol.bpm import BpmLookup

    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        bpm = 0 if "MISS" in request.url.path else 110.25
        return httpx.Response(200, json={"bpm": bpm})

    async def isrc(track_id: str) -> str | None:
        return "MISS" if track_id == "2" else "USX"

    lookup = BpmLookup(isrc, tmp_path / "bpm.json", transport=httpx.MockTransport(handler))
    assert await lookup("1") == 110.25
    assert await lookup("2") is None
    assert await lookup("1") == 110.25 and await lookup("2") is None
    assert len(calls) == 2
    assert await BpmLookup(isrc, tmp_path / "bpm.json")("1") == 110.25

@pytest.mark.asyncio
async def test_triggers_fire_schedule_once_and_stop_scene_after_delay(tmp_path: Path) -> None:
    from datetime import datetime

    puts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        puts.append(request.url.path)
        return httpx.Response(200, json={"errors": []})

    speaker = FakeSpeaker()
    service = make_service(tmp_path, handler, speaker)
    service.configure_sync(SyncConfig(enabled=False, speaker_id="speaker-1"))
    service.configure_triggers(
        TriggerConfig(
            stop_scene_id="stop1",
            stop_delay_seconds=10,
            schedule=[ScheduleEntry(time="18:30", scene_id="eve", days=[0])],
        )
    )
    monday = datetime(2026, 1, 5, 18, 30)
    assert await service.check_triggers(monday) == ["eve"]
    assert await service.check_triggers(monday) == []
    assert await service.check_triggers(datetime(2026, 1, 6, 18, 30)) == []

    speaker.track = {**speaker.track, "state": "play"}
    await service.check_triggers(datetime(2026, 1, 6, 9, 0))
    speaker.track = {**speaker.track, "state": "pause"}
    assert await service.check_triggers(datetime(2026, 1, 6, 9, 1)) == []
    service._stopped_at -= 11
    assert await service.check_triggers(datetime(2026, 1, 6, 9, 2)) == ["stop1"]
    assert await service.check_triggers(datetime(2026, 1, 6, 9, 3)) == []
    assert puts.count("/clip/v2/resource/scene/eve") == 1
