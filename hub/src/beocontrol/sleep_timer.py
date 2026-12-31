from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from .speakers import MozartSpeaker

logger = logging.getLogger(__name__)
FADE_SECONDS = 60.0
FADE_INTERVAL_SECONDS = 5.0


@dataclass
class SleepTimerState:
    speaker_id: str
    status: Literal["waiting", "fading", "completed", "cancelled", "error"]
    ends_at: datetime
    message: str = ""


class SleepTimer:
    def __init__(self) -> None:
        self.states: dict[str, SleepTimerState] = {}
        self.tasks: dict[str, asyncio.Task[None]] = {}
        self.restoring: set[str] = set()
        self.lock = asyncio.Lock()

    async def start(self, speaker: MozartSpeaker, seconds: float) -> SleepTimerState:
        async with self.lock:
            was_running = speaker.speaker_id in self.tasks and not self.tasks[speaker.speaker_id].done()
            await self._cancel(speaker.speaker_id)
            previous = self.states.get(speaker.speaker_id)
            if was_running and previous and previous.status == "error":
                raise ValueError(f"Could not replace the previous timer: {previous.message}")
            status = await speaker.refresh()
            if not status.online or status.volume is None:
                raise ValueError("Speaker is offline or did not report its volume")
            state = SleepTimerState(
                speaker.speaker_id, "waiting", datetime.now(UTC) + timedelta(seconds=seconds)
            )
            self.states[speaker.speaker_id] = state
            self.tasks[speaker.speaker_id] = asyncio.create_task(self._run(speaker, state, seconds))
            return state

    async def cancel(self, speaker_id: str) -> SleepTimerState | None:
        async with self.lock:
            await self._cancel(speaker_id)
            return self.states.get(speaker_id)

    async def _cancel(self, speaker_id: str) -> None:
        task = self.tasks.pop(speaker_id, None)
        if task and not task.done():
            if speaker_id not in self.restoring:
                task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                self.states[speaker_id].status = "cancelled"

    async def close(self) -> None:
        async with self.lock:
            for speaker_id in list(self.tasks):
                await self._cancel(speaker_id)

    async def _run(self, speaker: MozartSpeaker, state: SleepTimerState, seconds: float) -> None:
        original: int | None = None
        last_volume: int | None = None
        manual_change = False
        stopped = False
        keep_faded = False
        try:
            fade_seconds = min(FADE_SECONDS, seconds)
            await asyncio.sleep(max(0, seconds - fade_seconds))
            status = await speaker.refresh()
            if not status.online or status.volume is None:
                raise RuntimeError("Speaker is offline or did not report its volume")
            original = status.volume
            last_volume = original
            state.status = "fading"
            end = asyncio.get_running_loop().time() + fade_seconds
            while True:
                remaining = max(0.0, end - asyncio.get_running_loop().time())
                await asyncio.sleep(min(FADE_INTERVAL_SECONDS, remaining))
                status = await speaker.refresh()
                if not status.online or status.volume is None:
                    raise RuntimeError("Speaker is offline or did not report its volume")
                if status.volume != last_volume:
                    manual_change = True
                    raise RuntimeError("Volume changed during the fade; timer cancelled")
                remaining = max(0.0, end - asyncio.get_running_loop().time())
                target = round(original * remaining / fade_seconds)
                if target != last_volume:
                    last_volume = target
                    await speaker.set_volume(target)
                if remaining <= 0:
                    break
            await speaker.playback_command("stop")
            stopped = True
        except asyncio.CancelledError:
            state.status = "cancelled"
        except Exception as exc:
            logger.exception("Sleep timer failed for speaker %s", speaker.speaker_id)
            state.status = "error"
            state.message = str(exc)
            if original is not None and not stopped and not manual_change:
                # Restoring volume on a speaker that is still playing would bring the music back loud.
                try:
                    await speaker.playback_command("stop")
                    stopped = True
                except Exception as stop_exc:
                    logger.exception("Could not stop speaker %s after a failed fade", speaker.speaker_id)
                    keep_faded = True
                    state.message = f"{state.message}; playback could not be stopped ({stop_exc}); volume left at the faded level"
        finally:
            self.restoring.add(speaker.speaker_id)
            if original is not None and last_volume is not None and not manual_change and not keep_faded:
                try:
                    status = await speaker.refresh()
                    if not status.online or status.volume is None:
                        raise RuntimeError("Speaker is offline or did not report its volume")
                    if status.volume != last_volume:
                        raise RuntimeError("Volume changed during the timer; it was not restored")
                    if status.volume != original:
                        await speaker.set_volume(original)
                except Exception as exc:
                    logger.exception("Could not restore volume for speaker %s", speaker.speaker_id)
                    state.status = "error"
                    state.message = f"{state.message}; {exc}" if state.message else str(exc)
            self.restoring.discard(speaker.speaker_id)
            if stopped and state.status != "error":
                state.status = "completed"
