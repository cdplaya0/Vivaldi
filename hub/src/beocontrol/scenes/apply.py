from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from ..errors import UPSTREAM_ERRORS
from .models import HueSceneApplyResult, Scene, SceneApplyResult, SceneMusicApplyResult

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
    *,
    playing: frozenset[str] = frozenset(),
) -> list[SceneApplyResult]:
    results: list[SceneApplyResult] = []
    for action in scene.actions:
        speaker = get_speaker(action.speaker_id)
        if speaker is None:
            results.append(SceneApplyResult(speaker_id=action.speaker_id, status="offline"))
            continue
        try:
            if action.speaker_id in playing:
                # Changing source, sound preset or grouping would cut off what plays.
                if action.volume is not None:
                    await speaker.set_volume(action.volume)
                results.append(SceneApplyResult(speaker_id=action.speaker_id, status="ok"))
                continue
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


SceneResult = SceneApplyResult | HueSceneApplyResult | SceneMusicApplyResult


async def run_scene(
    scene: Scene,
    get_speaker: Callable[[str], Any],
    apply_grouping: Callable[[str, list[str]], Awaitable[None]],
    hue: Any,
    tidal: Any,
    *,
    keep_playing_music: bool = False,
) -> list[SceneResult]:
    """Apply speakers, the Hue scene and the music; each part reports on its own.

    With keep_playing_music (scheduled runs), a speaker that is already playing (or whose state cannot be read) keeps
    its source, sound, grouping and music and only gets its volume; the lights are still set.
    """
    playing = await _playing_speakers(scene, get_speaker) if keep_playing_music else frozenset()
    results: list[SceneResult] = list(
        await apply_scene(scene, get_speaker, apply_grouping, playing=playing)
    )
    if scene.hue_scene_id:
        try:
            await hue.activate_scene(scene.hue_scene_id)
            results.append(HueSceneApplyResult(hue_scene_id=scene.hue_scene_id, status="ok"))
        except Exception as exc:
            logger.exception("Could not activate Hue scene %s", scene.hue_scene_id)
            results.append(
                HueSceneApplyResult(hue_scene_id=scene.hue_scene_id, status="error", message=str(exc))
            )
    if scene.music:
        results.append(await _start_music(scene, get_speaker, tidal, scene.music.speaker_id in playing))
    return results


async def _start_music(
    scene: Scene, get_speaker: Callable[[str], Any], tidal: Any, music_playing: bool
) -> SceneMusicApplyResult:
    music = scene.music
    assert music is not None
    speaker = get_speaker(music.speaker_id)
    if speaker is None:
        return SceneMusicApplyResult(music_speaker_id=music.speaker_id, status="offline")
    try:
        if music_playing:
            return SceneMusicApplyResult(
                music_speaker_id=music.speaker_id, status="skipped", message="Already playing"
            )
        track_ids = await tidal.collection_track_ids(music.kind, music.collection_id)
        if not track_ids:
            raise ValueError("No playable tracks found")
        await speaker.rebuild_tidal_queue(track_ids, resume=False)
        return SceneMusicApplyResult(music_speaker_id=music.speaker_id, status="ok")
    except Exception as exc:
        logger.exception("Could not start scene music on speaker %s", music.speaker_id)
        return SceneMusicApplyResult(music_speaker_id=music.speaker_id, status="error", message=str(exc))


async def _playing_speakers(scene: Scene, get_speaker: Callable[[str], Any]) -> frozenset[str]:
    # Read once before any change: setting a source or preset can itself start playback.
    ids = {action.speaker_id for action in scene.actions}
    if scene.music:
        ids.add(scene.music.speaker_id)
    playing: set[str] = set()
    for speaker_id in ids:
        speaker = get_speaker(speaker_id)
        if speaker is not None and await _already_playing(speaker):
            playing.add(speaker_id)
    return frozenset(playing)


async def _already_playing(speaker: Any) -> bool:
    # An unreadable state counts as playing: a timed scene must never cut off what may be playing.
    try:
        return await speaker.is_playing()
    except UPSTREAM_ERRORS:
        logger.warning(
            "Could not read whether speaker %s is playing; leaving it alone",
            getattr(speaker, "speaker_id", "?"), exc_info=True,
        )
        return True
