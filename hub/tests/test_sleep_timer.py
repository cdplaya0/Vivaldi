import asyncio

import httpx
import pytest
from fastapi import FastAPI

from beocontrol import sleep_timer
from beocontrol.api.routes_sleep_timer import create_sleep_timer_routes
from beocontrol.sleep_timer import SleepTimer
from beocontrol.speakers import MozartSpeaker, SpeakerManager, SpeakerStatus


class FakeSpeaker(MozartSpeaker):
    def __init__(self) -> None:
        self.speaker_id = "speaker-1"
        self.volume = 40
        self.online = True
        self.stopped = False
        self.fail_stop = False
        self.fail_stop_once = False
        self.volume_changed = asyncio.Event()

    async def refresh(self) -> SpeakerStatus:
        return SpeakerStatus(self.speaker_id, "127.0.0.1", self.online, volume=self.volume)

    async def set_volume(self, volume: int) -> None:
        self.volume = volume
        self.volume_changed.set()

    async def playback_command(self, command: str) -> None:
        assert command == "stop"
        if self.fail_stop or self.fail_stop_once:
            self.fail_stop_once = False
            raise RuntimeError("stop failed")
        self.stopped = True


class FakeManager(SpeakerManager):
    def __init__(self, speaker: FakeSpeaker) -> None:
        self.speaker = speaker

    def get(self, speaker_id: str) -> MozartSpeaker | None:
        return self.speaker if speaker_id == self.speaker.speaker_id else None


@pytest.mark.asyncio
async def test_timer_fades_stops_and_restores_volume(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sleep_timer, "FADE_INTERVAL_SECONDS", 0.01)
    speaker = FakeSpeaker()
    timers = SleepTimer()
    state = await timers.start(speaker, 0.06)
    await asyncio.wait_for(timers.tasks[speaker.speaker_id], 2)
    assert state.status == "completed"
    assert speaker.stopped
    assert speaker.volume == 40


@pytest.mark.asyncio
async def test_cancel_during_fade_restores_volume_and_does_not_stop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sleep_timer, "FADE_INTERVAL_SECONDS", 0.01)
    speaker = FakeSpeaker()
    timers = SleepTimer()
    state = await timers.start(speaker, 0.2)
    await asyncio.wait_for(speaker.volume_changed.wait(), 2)
    assert speaker.volume < 40
    await timers.cancel(speaker.speaker_id)
    assert state.status == "cancelled"
    assert speaker.volume == 40
    assert not speaker.stopped


@pytest.mark.asyncio
async def test_manual_volume_change_aborts_without_overwriting_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sleep_timer, "FADE_INTERVAL_SECONDS", 0.02)
    speaker = FakeSpeaker()
    timers = SleepTimer()
    state = await timers.start(speaker, 0.2)
    await asyncio.wait_for(speaker.volume_changed.wait(), 2)
    speaker.volume = 55
    await asyncio.wait_for(timers.tasks[speaker.speaker_id], 2)
    assert state.status == "error"
    assert "Volume changed" in state.message
    assert speaker.volume == 55
    assert not speaker.stopped


@pytest.mark.asyncio
async def test_stop_failure_leaves_faded_volume_and_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sleep_timer, "FADE_INTERVAL_SECONDS", 0.01)
    speaker = FakeSpeaker()
    speaker.fail_stop = True
    timers = SleepTimer()
    state = await timers.start(speaker, 0.04)
    await asyncio.wait_for(timers.tasks[speaker.speaker_id], 2)
    assert state.status == "error"
    assert "stop failed" in state.message
    assert "volume left at the faded level" in state.message
    assert speaker.volume < 40
    assert not speaker.stopped


@pytest.mark.asyncio
async def test_failed_stop_is_retried_and_volume_restored_only_once_stopped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sleep_timer, "FADE_INTERVAL_SECONDS", 0.01)
    speaker = FakeSpeaker()
    speaker.fail_stop_once = True
    timers = SleepTimer()
    state = await timers.start(speaker, 0.04)
    await asyncio.wait_for(timers.tasks[speaker.speaker_id], 2)
    assert state.status == "error"
    assert "stop failed" in state.message
    assert speaker.stopped
    assert speaker.volume == 40


@pytest.mark.asyncio
async def test_cancellation_waits_for_volume_restoration(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sleep_timer, "FADE_INTERVAL_SECONDS", 0.01)

    class SlowRestoreSpeaker(FakeSpeaker):
        def __init__(self) -> None:
            super().__init__()
            self.restoring = asyncio.Event()
            self.release_restore = asyncio.Event()

        async def refresh(self) -> SpeakerStatus:
            if self.stopped:
                self.restoring.set()
                await self.release_restore.wait()
            return await super().refresh()

    speaker = SlowRestoreSpeaker()
    timers = SleepTimer()
    state = await timers.start(speaker, 0.04)
    await asyncio.wait_for(speaker.restoring.wait(), 2)
    cancellation = asyncio.create_task(timers.cancel(speaker.speaker_id))
    await asyncio.sleep(0)
    assert not cancellation.done()
    speaker.release_restore.set()
    await asyncio.wait_for(cancellation, 2)
    assert state.status == "completed"
    assert speaker.volume == 40


@pytest.mark.asyncio
async def test_timer_routes_require_token_validate_and_cancel() -> None:
    speaker = FakeSpeaker()
    timers = SleepTimer()
    app = FastAPI()
    app.include_router(create_sleep_timer_routes(timers, FakeManager(speaker), "secret"))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        path = "/speakers/speaker-1/sleep-timer"
        assert (await client.get(path)).json() is None
        assert (await client.put(path, json={"minutes": 15})).status_code == 401
        headers = {"X-BEO-TOKEN": "secret"}
        assert (await client.put(path, json={"minutes": 0}, headers=headers)).status_code == 422
        assert (await client.put(path, json={"minutes": 241}, headers=headers)).status_code == 422
        started = await client.put(path, json={"minutes": 15}, headers=headers)
        assert started.json()["status"] == "waiting"
        assert (await client.get(path)).json()["status"] == "waiting"
        assert (await client.delete(path)).status_code == 401
        assert (await client.delete(path, headers=headers)).json()["status"] == "cancelled"
        assert (await client.get("/speakers/missing/sleep-timer")).status_code == 404
        speaker.online = False
        assert (await client.put(path, json={"minutes": 15}, headers=headers)).status_code == 503
    await timers.close()
