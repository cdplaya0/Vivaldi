from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

from .apply import SceneResult
from .models import Scene
from .store import SceneStore

logger = logging.getLogger(__name__)
TICK_SECONDS = 15


class ScheduledRun(BaseModel):
    ran_at: datetime
    status: Literal["ok", "error"]
    results: list[SceneResult] = []
    message: str | None = None


class SceneScheduler:
    """Starts scenes at their scheduled HH:MM on the hub's local clock.

    A time is due only during its own minute, so a run missed while the hub was off is
    skipped rather than replayed. Ticks come several times a minute, so each
    (scene, time, date) is remembered to run once.
    """

    def __init__(
        self,
        store: SceneStore,
        run: Callable[[Scene], Awaitable[list[SceneResult]]],
        now: Callable[[], datetime] = datetime.now,
        tick_seconds: float = TICK_SECONDS,
    ) -> None:
        self._store = store
        self._run = run
        self._now = now
        self._tick_seconds = tick_seconds
        self._fired: set[tuple[str, str, date]] = set()
        self._runs: dict[str, ScheduledRun] = {}
        self._tasks: set[asyncio.Task[None]] = set()
        self._loop_task: asyncio.Task[None] | None = None

    def last_runs(self) -> dict[str, ScheduledRun]:
        return dict(self._runs)

    def start(self) -> None:
        if self._loop_task is None:
            self._loop_task = asyncio.create_task(self._loop())

    async def close(self) -> None:
        if self._loop_task:
            self._loop_task.cancel()
            await asyncio.gather(self._loop_task, return_exceptions=True)
            self._loop_task = None
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    async def wait_idle(self) -> None:
        while self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)

    async def _loop(self) -> None:
        while True:
            try:
                self.tick()
            except Exception:
                logger.exception("Scene scheduler tick failed")
            await asyncio.sleep(self._tick_seconds)

    def tick(self) -> None:
        now = self._now()
        today = now.date()
        self._fired = {key for key in self._fired if key[2] == today}
        minute = now.strftime("%H:%M")
        for scene in self._store.list():
            for schedule in scene.schedules:
                if not schedule.enabled or schedule.time != minute or now.weekday() not in schedule.days:
                    continue
                key = (scene.id, schedule.time, today)
                if key in self._fired:
                    continue
                self._fired.add(key)
                task = asyncio.create_task(self._execute(scene, now))
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)

    async def _execute(self, scene: Scene, started: datetime) -> None:
        try:
            results = await self._run(scene)
        except Exception as exc:
            logger.exception("Scheduled scene %s failed", scene.id)
            self._runs[scene.id] = ScheduledRun(ran_at=started, status="error", message=str(exc))
            return
        failed = any(result.status not in ("ok", "skipped") for result in results)
        self._runs[scene.id] = ScheduledRun(
            ran_at=started, status="error" if failed else "ok", results=results
        )
