from datetime import UTC, datetime

import pytest

from beocontrol.scenes.apply import apply_scene
from beocontrol.scenes.models import Scene, SceneAction


class FakeSpeaker:
    def __init__(self) -> None:
        self.volume = None
        self.source = None

    async def set_volume(self, volume: int) -> None:
        self.volume = volume

    async def set_source(self, source: str) -> None:
        self.source = source

    async def set_sound(self, bass, treble, balance) -> None:
        pass

    async def set_preset(self, preset: str) -> None:
        pass

    async def set_grouping(self, leader_id: str, member_ids: list[str]) -> None:
        pass


@pytest.mark.asyncio
async def test_apply_runs_actions_and_reports_offline() -> None:
    now = datetime.now(UTC)
    speaker = FakeSpeaker()
    scene = Scene(
        id="test",
        name="Test",
        created_at=now,
        updated_at=now,
        actions=[
            SceneAction(speaker_id="balance", volume=35, source="tidal"),
            SceneAction(speaker_id="missing", volume=20),
        ],
    )

    results = await apply_scene(scene, lambda speaker_id: speaker if speaker_id == "balance" else None)

    assert speaker.volume == 35
    assert speaker.source == "tidal"
    assert [result.status for result in results] == ["ok", "offline"]


@pytest.mark.asyncio
async def test_apply_reports_error_and_continues_to_next_speaker() -> None:
    class FailingSpeaker(FakeSpeaker):
        async def set_volume(self, volume: int) -> None:
            raise RuntimeError("volume failed")

    now = datetime.now(UTC)
    speaker = FakeSpeaker()
    scene = Scene(
        id="test",
        name="Test",
        created_at=now,
        updated_at=now,
        actions=[
            SceneAction(speaker_id="broken", volume=10),
            SceneAction(speaker_id="working", volume=20),
        ],
    )
    speakers = {"broken": FailingSpeaker(), "working": speaker}

    results = await apply_scene(scene, speakers.get)

    assert [(result.speaker_id, result.status, result.message) for result in results] == [
        ("broken", "error", "volume failed"),
        ("working", "ok", None),
    ]
    assert speaker.volume == 20
