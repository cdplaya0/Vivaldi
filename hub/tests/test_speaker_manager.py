from pathlib import Path
from types import SimpleNamespace

import pytest

from beocontrol.speakers import MozartSpeaker, SpeakerManager


def test_add_speaker_persists_registry(tmp_path: Path) -> None:
    registry = tmp_path / "speakers.json"
    manager = SpeakerManager((), registry)
    speaker = manager.add("192.168.1.50", "Living Room")
    second_speaker = manager.add("192.168.1.51", "Dining Room")

    assert speaker.speaker_id == "speaker-1"
    assert second_speaker.speaker_id == "speaker-2"
    assert registry.exists()

    reloaded = SpeakerManager((), registry)
    assert reloaded.get("speaker-1") is not None
    assert reloaded.get("speaker-2") is not None


@pytest.mark.asyncio
async def test_rename_persists_and_survives_status_refresh(tmp_path: Path) -> None:
    registry = tmp_path / "speakers.json"
    manager = SpeakerManager((), registry)
    speaker = manager.add("192.168.1.50", "Balance")
    renamed = manager.rename(speaker.speaker_id, "Living Room")

    assert renamed is speaker
    assert speaker.status.name == "Living Room"

    reloaded = SpeakerManager((), registry)
    reloaded_speaker = reloaded.get("speaker-1")
    assert reloaded_speaker is not None
    assert reloaded_speaker.display_name == "Living Room"

    class FakeMozartClient:
        async def get_product_state(
            self,
            _request_timeout: float | None = None,
        ) -> SimpleNamespace:
            return SimpleNamespace(
                name="Balance",
                playback=SimpleNamespace(source=SimpleNamespace(id="tidal")),
            )

        async def get_current_volume(
            self,
            _request_timeout: float | None = None,
        ) -> SimpleNamespace:
            return SimpleNamespace(level=SimpleNamespace(level=40))

    reloaded_speaker.client = FakeMozartClient()
    status = await reloaded_speaker.refresh()

    assert status.name == "Living Room"


@pytest.mark.asyncio
async def test_refresh_bounds_status_requests_and_marks_speaker_online() -> None:
    calls: list[tuple[str, float | None]] = []

    class FakeMozartClient:
        async def get_product_state(
            self,
            _request_timeout: float | None = None,
        ) -> SimpleNamespace:
            calls.append(("product", _request_timeout))
            return SimpleNamespace(
                name="Balance",
                playback=SimpleNamespace(source=SimpleNamespace(id="tidal")),
            )

        async def get_current_volume(
            self,
            _request_timeout: float | None = None,
        ) -> SimpleNamespace:
            calls.append(("volume", _request_timeout))
            return SimpleNamespace(level=SimpleNamespace(level=40))

    speaker = MozartSpeaker("speaker-1", "192.168.1.50")
    speaker.client = FakeMozartClient()

    status = await speaker.refresh()

    assert status.online
    assert status.name == "Balance"
    assert status.volume == 40
    assert status.source == "tidal"
    assert sorted(calls) == [("product", 5.0), ("volume", 5.0)]
