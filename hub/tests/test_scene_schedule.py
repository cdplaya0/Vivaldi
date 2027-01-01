# Intent: VIVA-49 scene schedules - a scene starts by itself once at its HH:MM on its days by the
# hub's local clock, missed runs are skipped, the last scheduled result is kept in memory, and
# music that already plays is kept, with only its volume and the lights set.
import json
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from beocontrol.scenes.apply import run_scene
from beocontrol.scenes.models import Scene, SceneAction, SceneMusic, SceneSchedule, SoundSettings
from beocontrol.scenes.schedule import SceneScheduler
from beocontrol.scenes.store import SceneStore
from beocontrol.speakers import MozartSpeaker

NOW = datetime(2026, 1, 1, tzinfo=UTC)
# 2026-01-05 is a Monday, so weekday() is 0.
MONDAY = datetime(2026, 1, 5, 7, 0, 10)
WEEKDAYS_7 = SceneSchedule(time="07:00", days=[0, 1, 2, 3, 4])


def make_scene(schedules: list[SceneSchedule], scene_id: str = "morning", **fields) -> Scene:
    return Scene(id=scene_id, name="Morning", created_at=NOW, updated_at=NOW, schedules=schedules, **fields)


class Clock:
    def __init__(self, value: datetime) -> None:
        self.value = value

    def __call__(self) -> datetime:
        return self.value


def make_scheduler(tmp_path: Path, scenes: list[Scene], clock: Clock, run=None):
    store = SceneStore(tmp_path / "scenes.json")
    store.replace_scenes(scenes)
    run = run or AsyncMock(return_value=[])
    return SceneScheduler(store, run, now=clock), run


@pytest.mark.asyncio
async def test_runs_once_in_its_minute_however_often_it_ticks(tmp_path: Path) -> None:
    clock = Clock(MONDAY)
    scheduler, run = make_scheduler(tmp_path, [make_scene([WEEKDAYS_7])], clock)
    for second in (10, 25, 40, 55):
        clock.value = MONDAY.replace(second=second)
        scheduler.tick()
    await scheduler.wait_idle()
    assert run.await_count == 1
    assert scheduler.last_runs()["morning"].status == "ok"


@pytest.mark.asyncio
async def test_runs_again_the_next_day_it_is_due(tmp_path: Path) -> None:
    clock = Clock(MONDAY)
    scheduler, run = make_scheduler(tmp_path, [make_scene([WEEKDAYS_7])], clock)
    scheduler.tick()
    clock.value = datetime(2026, 1, 6, 7, 0, 5)
    scheduler.tick()
    await scheduler.wait_idle()
    assert run.await_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "when",
    [
        datetime(2026, 1, 10, 7, 0, 0),  # Saturday, not in the days
        datetime(2026, 1, 5, 6, 59, 59),
        datetime(2026, 1, 5, 7, 1, 0),
        datetime(2026, 1, 5, 7, 20, 0),  # hub was off at 7:00 and came back later: skipped
    ],
)
async def test_does_not_run_outside_its_time_and_days(tmp_path: Path, when: datetime) -> None:
    scheduler, run = make_scheduler(tmp_path, [make_scene([WEEKDAYS_7])], Clock(when))
    scheduler.tick()
    await scheduler.wait_idle()
    assert run.await_count == 0
    assert scheduler.last_runs() == {}


@pytest.mark.asyncio
async def test_failed_run_is_kept_as_the_last_result(tmp_path: Path) -> None:
    run = AsyncMock(side_effect=RuntimeError("bridge down"))
    scheduler, _ = make_scheduler(tmp_path, [make_scene([WEEKDAYS_7])], Clock(MONDAY), run)
    scheduler.tick()
    await scheduler.wait_idle()
    last = scheduler.last_runs()["morning"]
    assert (last.status, last.message) == ("error", "bridge down")


@pytest.mark.asyncio
async def test_a_failing_part_marks_the_run_as_error(tmp_path: Path) -> None:
    scene = make_scene([WEEKDAYS_7], hue_scene_id="hue-1")
    hue = AsyncMock()
    hue.activate_scene.side_effect = RuntimeError("no bridge")

    async def run(item: Scene):
        return await run_scene(item, lambda _id: None, AsyncMock(), hue, AsyncMock(), keep_playing_music=True)

    scheduler, _ = make_scheduler(tmp_path, [scene], Clock(MONDAY), run)
    scheduler.tick()
    await scheduler.wait_idle()
    last = scheduler.last_runs()["morning"]
    assert last.status == "error"
    assert last.results[0].message == "no bridge"


class PlayingSpeaker:
    def __init__(self, playing: bool) -> None:
        self.playing = playing
        self.volume: int | None = None
        self.changes: list[str] = []
        self.rebuild = AsyncMock()

    async def is_playing(self) -> bool:
        if isinstance(self.playing, Exception):
            raise self.playing
        return self.playing

    async def set_volume(self, volume: int) -> None:
        self.volume = volume

    async def set_source(self, source: str) -> None:
        self.changes.append(f"source {source}")

    async def set_sound(self, bass, treble, balance) -> None:
        self.changes.append("sound")

    async def set_preset(self, preset: str) -> None:
        self.changes.append(f"preset {preset}")
        if self.playing is False:
            self.playing = True

    async def rebuild_tidal_queue(self, track_ids, resume=False) -> None:
        await self.rebuild(track_ids, resume=resume)


def music_scene() -> Scene:
    return make_scene(
        [],
        hue_scene_id="hue-1",
        music=SceneMusic(speaker_id="kitchen", kind="albums", collection_id="a1", title="Kind of Blue"),
        actions=[SceneAction(
            speaker_id="kitchen", volume=25, source="tidal", sound=SoundSettings(bass=2, preset="warm"))],
    )


async def run_music_scene(speaker: PlayingSpeaker, keep: bool):
    hue = AsyncMock()
    tidal = AsyncMock()
    tidal.collection_track_ids.return_value = ["1", "2"]
    results = await run_scene(
        music_scene(), lambda _id: speaker, AsyncMock(), hue, tidal, keep_playing_music=keep
    )
    return results, hue


@pytest.mark.asyncio
async def test_scheduled_run_keeps_music_that_is_playing_but_sets_volume_and_lights() -> None:
    speaker = PlayingSpeaker(playing=True)
    results, hue = await run_music_scene(speaker, keep=True)
    speaker.rebuild.assert_not_awaited()
    assert speaker.volume == 25
    assert speaker.changes == []
    hue.activate_scene.assert_awaited_once_with("hue-1")
    assert [result.status for result in results] == ["ok", "ok", "skipped"]


@pytest.mark.asyncio
async def test_scheduled_run_starts_music_on_an_idle_speaker() -> None:
    speaker = PlayingSpeaker(playing=False)
    await run_music_scene(speaker, keep=True)
    speaker.rebuild.assert_awaited_once_with(["1", "2"], resume=False)
    assert speaker.changes == ["source tidal", "sound", "preset warm"]


@pytest.mark.asyncio
async def test_scheduled_run_leaves_a_speaker_alone_when_its_state_cannot_be_read() -> None:
    # Source: the captain chose to count no answer as playing (review question, VIVA-52).
    speaker = PlayingSpeaker(playing=ConnectionError("status unreadable"))
    await run_music_scene(speaker, keep=True)
    speaker.rebuild.assert_not_awaited()
    assert speaker.changes == []
    assert speaker.volume == 25


@pytest.mark.asyncio
async def test_start_button_replaces_playing_music() -> None:
    speaker = PlayingSpeaker(playing=True)
    await run_music_scene(speaker, keep=False)
    speaker.rebuild.assert_awaited_once_with(["1", "2"], resume=False)
    assert speaker.changes == ["source tidal", "sound", "preset warm"]


def test_at_most_four_times_and_valid_time_and_days() -> None:
    four = [SceneSchedule(time=f"0{hour}:30", days=[0]) for hour in range(4)]
    assert len(make_scene(four).schedules) == 4
    with pytest.raises(ValidationError):
        make_scene([*four, SceneSchedule(time="09:30", days=[0])])
    bad_values = (
        {"time": "7:00", "days": [0]},
        {"time": "24:00", "days": [0]},
        {"time": "07:00", "days": [7]},
        {"time": "07:00", "days": []},
    )
    for bad in bad_values:
        with pytest.raises(ValidationError):
            SceneSchedule(**bad)


def test_scene_file_without_schedules_still_loads(tmp_path: Path) -> None:
    path = tmp_path / "scenes.json"
    stamp = NOW.isoformat()
    scene = {"id": "old", "name": "Old", "created_at": stamp, "updated_at": stamp}
    path.write_text(json.dumps({"version": 1, "updated_at": stamp, "scenes": [scene]}), encoding="utf-8")
    loaded = SceneStore(path).get("old")
    assert loaded is not None and loaded.schedules == []


class _FakeClient:
    def __init__(self, state: str | None) -> None:
        playback = SimpleNamespace(state=SimpleNamespace(value=state)) if state else None
        self.product = SimpleNamespace(playback=playback)

    async def get_product_state(self, **_kwargs):
        return self.product


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("state", "playing"),
    [("started", True), ("buffering", True), ("paused", False), ("stopped", False), ("idle", False), (None, False)],
)
async def test_speaker_counts_started_and_buffering_as_playing(state, playing) -> None:
    # Source: live run on the Bedroom speaker missed a playing speaker; the Hue automations count buffering too.
    speaker = MozartSpeaker("kitchen", "127.0.0.1")
    speaker.client = _FakeClient(state)
    assert await speaker.is_playing() is playing
