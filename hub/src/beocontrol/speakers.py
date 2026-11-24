from __future__ import annotations

import asyncio
import json
import os
from dataclasses import dataclass
from pathlib import Path

from mozart_api import MozartClient
from mozart_api.models import (
    Bass,
    PlayQueueItem,
    PlayQueueItemType,
    Treble,
    VolumeLevel,
)

STATUS_REQUEST_TIMEOUT_SECONDS = 5.0


@dataclass
class SpeakerStatus:
    speaker_id: str
    host: str
    online: bool
    name: str | None = None
    volume: int | None = None
    source: str | None = None


class MozartSpeaker:
    def __init__(self, speaker_id: str, host: str, display_name: str | None = None) -> None:
        self.speaker_id = speaker_id
        self.host = host
        self.display_name = display_name
        self.client = MozartClient(host)
        self.status = SpeakerStatus(
            speaker_id=speaker_id,
            host=host,
            online=False,
            name=display_name,
        )

    async def refresh(self) -> SpeakerStatus:
        try:
            product, volume = await asyncio.gather(
                self.client.get_product_state(
                    _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
                ),
                self.client.get_current_volume(
                    _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
                ),
            )
            self.status.online = True
            self.status.name = self.display_name or getattr(product, "name", None)
            level = getattr(volume, "level", None)
            self.status.volume = getattr(level, "level", level)
            playback = getattr(product, "playback", None)
            source = getattr(playback, "source", None)
            self.status.source = getattr(source, "id", None)
        except Exception:  # noqa: BLE001 - refresh records any connection/API failure as offline
            self.status.online = False
        return self.status

    async def set_volume(self, volume: int) -> None:
        await self.client.set_current_volume_level(VolumeLevel(level=volume))
        self.status.volume = volume

    async def set_source(self, source: str) -> None:
        await self.client.set_active_source(source)
        self.status.source = source

    async def playback_command(self, command: str) -> None:
        mozart_command = {"next": "skip", "previous": "prev"}.get(command, command)
        await self.client.post_playback_command(mozart_command)

    async def seek_to_position(self, position_ms: int) -> None:
        await self.client.seek_to_position(position_ms)

    async def play_tidal_track(self, track: dict[str, object]) -> None:
        track_id = str(track["id"])
        item = PlayQueueItem(
            provider=PlayQueueItemType(value="tidal"),
            type="track",
            uri=track_id,
            startNowFromPosition=0,
        )
        await self.client.add_to_queue(item)
        self.status.source = "tidal"

    async def tidal_now_playing(self) -> dict[str, object]:
        product = await self.client.get_product_state()
        playback = product.playback
        metadata = playback.metadata if playback else None
        progress = playback.progress if playback else None
        art = metadata.art if metadata else None
        artwork_url = None
        for size in ("large", "medium", "small"):
            artwork_url = next(
                (
                    item.url
                    for item in (art or [])
                    if item.size == size
                    and item.url
                    and item.url.startswith("https://")
                ),
                None,
            )
            if artwork_url:
                break
        volume = await self.client.get_current_volume()
        level = getattr(volume, "level", None)
        return {
            "speaker_id": self.speaker_id,
            "online": True,
            "source": playback.source.id if playback and playback.source else None,
            "state": playback.state.value if playback and playback.state else "unknown",
            "title": metadata.title if metadata else None,
            "artist": metadata.artist_name if metadata else None,
            "album": metadata.album_name if metadata else None,
            "source_internal_id": metadata.source_internal_id if metadata else None,
            "artwork_url": artwork_url,
            "position_ms": (
                progress.progress * 1000
                if progress and progress.progress is not None
                else 0
            ),
            "duration_ms": (
                metadata.total_duration
                if metadata and metadata.total_duration is not None
                else 0
            ),
            "volume": getattr(level, "level", level),
        }

    async def set_sound(self, bass: int | None, treble: int | None, balance: int | None) -> None:
        if bass is not None:
            await self.client.set_sound_settings_adjustments_bass(Bass(value=bass))
        if treble is not None:
            await self.client.set_sound_settings_adjustments_treble(Treble(value=treble))
        if balance is not None:
            method = getattr(self.client, "set_sound_settings_adjustments_balance", None)
            if method is None:
                raise NotImplementedError("The pinned Mozart API does not expose balance in this client")
            await method(balance)

    async def set_preset(self, preset: str) -> None:
        try:
            preset_id = int(preset)
        except ValueError as exc:
            raise ValueError("Presets must use a numeric Mozart preset id") from exc
        await self.client.activate_preset(preset_id)

    async def set_grouping(self, leader_id: str, member_ids: list[str]) -> None:
        del leader_id, member_ids
        raise NotImplementedError("Speaker grouping requires the Phase 0 Beolink API shape")


class SpeakerManager:
    def __init__(self, hosts: tuple[str, ...], registry_path: Path | None = None) -> None:
        self.speakers: dict[str, MozartSpeaker] = {}
        self.registry_path = registry_path
        configured_hosts: dict[str, tuple[str, str | None]] = {}
        if registry_path and registry_path.exists():
            try:
                configured_hosts.update(
                    {
                        item["host"]: (item["speaker_id"], item.get("name"))
                        for item in json.loads(registry_path.read_text(encoding="utf-8"))
                        if isinstance(item, dict) and item.get("host") and item.get("speaker_id")
                    }
                )
            except (json.JSONDecodeError, OSError):
                pass
        for host in hosts:
            configured_hosts.setdefault(host, (f"speaker-{len(configured_hosts) + 1}", None))
        for host, (speaker_id, display_name) in configured_hosts.items():
            if speaker_id not in self.speakers:
                self.speakers[speaker_id] = MozartSpeaker(speaker_id, host, display_name)

    def add(self, host: str, name: str | None = None) -> MozartSpeaker:
        for speaker in self.speakers.values():
            if speaker.host == host:
                return speaker
        speaker_id = f"speaker-{len(self.speakers) + 1}"
        speaker = MozartSpeaker(speaker_id, host, name)
        self.speakers[speaker_id] = speaker
        self.persist()
        return speaker

    def rename(self, speaker_id: str, name: str) -> MozartSpeaker | None:
        speaker = self.get(speaker_id)
        if speaker is None:
            return None
        display_name = name.strip()
        if not display_name:
            raise ValueError("Speaker name cannot be blank")
        speaker.display_name = display_name
        speaker.status.name = display_name
        self.persist()
        return speaker

    def persist(self) -> None:
        if self.registry_path is None:
            return
        self.registry_path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.registry_path.with_suffix(".tmp")
        temp.write_text(
            json.dumps(
                [
                    {
                        "speaker_id": speaker.speaker_id,
                        "host": speaker.host,
                        "name": speaker.display_name,
                    }
                    for speaker in self.speakers.values()
                ],
                indent=2,
            ),
            encoding="utf-8",
        )
        os.replace(temp, self.registry_path)

    def get(self, speaker_id: str) -> MozartSpeaker | None:
        return self.speakers.get(speaker_id)

    async def refresh_all(self) -> list[SpeakerStatus]:
        statuses = await asyncio.gather(*(speaker.refresh() for speaker in self.speakers.values()))
        return list(statuses)

    async def apply_grouping(self, leader_id: str, member_ids: list[str]) -> None:
        leader = self.speakers.get(leader_id)
        if leader is None:
            raise ValueError(f"Unknown grouping leader: {leader_id}")
        if not isinstance(member_ids, list):
            raise TypeError("Grouping member_ids must be a list")
