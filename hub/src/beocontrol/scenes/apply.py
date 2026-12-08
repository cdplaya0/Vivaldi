from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Protocol

from ..errors import UPSTREAM_ERRORS
from .models import Scene, SceneApplyResult

logger = logging.getLogger(__name__)


class SpeakerClient(Protocol):
    async def set_volume(self, volume: int) -> None: ...

    async def set_source(self, source: str) -> None: ...

    async def set_sound(self, bass: int | None, treble: int | None, balance: int | None) -> None: ...

    async def set_preset(self, preset: str) -> None: ...

    async def set_grouping(self, leader_id: str, member_ids: list[str]) -> None: ...


async def apply_scene(
    scene: Scene,
    get_speaker: Callable[[str], SpeakerClient | None],
    apply_grouping: Callable[[str, list[str]], Awaitable[None]] | None = None,
) -> list[SceneApplyResult]:
    results: list[SceneApplyResult] = []
    for action in scene.actions:
        speaker = get_speaker(action.speaker_id)
        if speaker is None:
            results.append(SceneApplyResult(speaker_id=action.speaker_id, status="offline"))
            continue
        try:
            if action.volume is not None:
                await speaker.set_volume(action.volume)
            if action.source is not None:
                await speaker.set_source(action.source)
            if action.sound is not None:
                await speaker.set_sound(
                    action.sound.bass,
                    action.sound.treble,
                    action.sound.balance,
                )
                if action.sound.preset:
                    await speaker.set_preset(action.sound.preset)
            if action.grouping is not None and apply_grouping is not None:
                await apply_grouping(action.grouping.leader_id, action.grouping.member_ids)
            results.append(SceneApplyResult(speaker_id=action.speaker_id, status="ok"))
        except UPSTREAM_ERRORS as exc:
            logger.warning("Scene action failed for speaker %s", action.speaker_id, exc_info=True)
            results.append(
                SceneApplyResult(
                    speaker_id=action.speaker_id,
                    status="error",
                    message=str(exc),
                )
            )
    return results
