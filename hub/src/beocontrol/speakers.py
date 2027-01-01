from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path

import httpx
from mozart_api import MozartClient
from mozart_api.models import (
    Bass,
    PlaybackContentMetadata,
    PlayQueueItem,
    PlayQueueItemType,
    PlayQueueSettings,
    Treble,
    VolumeLevel,
)
from pydantic import BaseModel, Field

from .errors import UPSTREAM_ERRORS

logger = logging.getLogger(__name__)

STATUS_REQUEST_TIMEOUT_SECONDS = 5.0
QUEUE_READ_LIMIT = 1000
# Starting playback returns before the speaker reports "started", and a Beolink expand only
# joins an experience that is already running, so the join waits for it within this bound.
PLAY_TOGETHER_START_WAIT_SECONDS = 10.0
PLAY_TOGETHER_CONFIRM_SECONDS = 5.0
PLAY_TOGETHER_POLL_SECONDS = 0.5


class SpeakerQueueItem(BaseModel):
    queue_id: str = Field(alias="queueId")
    source: str
    source_internal_id: str | None = Field(default=None, alias="sourceInternalId")


class SpeakerQueueResponse(BaseModel):
    items: list[SpeakerQueueItem]


def playback_artwork_url(metadata: PlaybackContentMetadata | None) -> str | None:
    art = metadata.art if metadata else None
    for size in ("large", "medium", "small"):
        url = next(
            (
                item.url
                for item in (art or [])
                if item.size == size and item.url and item.url.startswith("https://")
            ),
            None,
        )
        if url:
            return url
    return None


@dataclass
class PlayTogetherPeer:
    """A Beolink peer the hub brings into playback it starts; jid is its Beolink id."""

    jid: str
    name: str | None = None


@dataclass
class PlayTogetherResult:
    joined: list[str] = field(default_factory=list)
    already_listening: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)


@dataclass
class SpeakerStatus:
    speaker_id: str
    host: str
    online: bool
    name: str | None = None
    volume: int | None = None
    source: str | None = None
    play_together: list[PlayTogetherPeer] = field(default_factory=list)


class MozartSpeaker:
    def __init__(
        self,
        speaker_id: str,
        host: str,
        display_name: str | None = None,
        play_together: list[PlayTogetherPeer] | None = None,
    ) -> None:
        self.speaker_id = speaker_id
        self.host = host
        self.display_name = display_name
        self.play_together = list(play_together or [])
        self.client = MozartClient(host)
        self._queue_settings_lock = asyncio.Lock()
        self._play_together_task: asyncio.Task[PlayTogetherResult] | None = None
        self.status = SpeakerStatus(
            speaker_id=speaker_id,
            host=host,
            online=False,
            name=display_name,
            play_together=list(self.play_together),
        )

    async def refresh(self) -> SpeakerStatus:
        self.status.play_together = list(self.play_together)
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
        except UPSTREAM_ERRORS:
            logger.debug("Speaker %s refresh failed; marking offline", self.speaker_id, exc_info=True)
            self.status.online = False
        return self.status

    async def is_playing(self) -> bool:
        product = await self.client.get_product_state(_request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS)
        playback = getattr(product, "playback", None)
        state = getattr(playback, "state", None)
        # The same states the Hue automations and the player count as playing.
        return re.fullmatch(r"play|playing|started|buffering", str(getattr(state, "value", "")), re.IGNORECASE) is not None

    async def set_volume(self, volume: int) -> None:
        await self.client.set_current_volume_level(VolumeLevel(level=volume))
        self.status.volume = volume

    async def set_source(self, source: str) -> None:
        await self.client.set_active_source(source)
        self.status.source = source
        self.schedule_play_together()

    async def playback_command(self, command: str) -> None:
        mozart_command = {"next": "skip", "previous": "prev"}.get(command, command)
        await self.client.post_playback_command(mozart_command)
        if command == "play":
            self.schedule_play_together()

    def set_play_together(self, peers: list[PlayTogetherPeer]) -> None:
        self.play_together = list(peers)
        self.status.play_together = list(peers)

    async def beolink_peers(self) -> list[dict[str, object]]:
        peers, listening = await asyncio.gather(
            self.client.get_beolink_peers(_request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS),
            self._listener_jids(),
        )
        return [
            {
                "jid": peer.jid,
                "name": peer.friendly_name,
                "host": peer.ip_address,
                "listening": peer.jid in listening,
            }
            for peer in peers
        ]

    def schedule_play_together(self) -> asyncio.Task[PlayTogetherResult] | None:
        """Join the play-together peers in the background once playback starts.

        Playback routes return without waiting for it. A join still in progress covers a
        second start, so a burst of starts sends one round of expands.
        """
        if not self.play_together:
            return None
        task = self._play_together_task
        if task is None or task.done():
            task = asyncio.create_task(self._run_play_together())
            self._play_together_task = task
        return task

    async def _run_play_together(self) -> PlayTogetherResult:
        try:
            return await self.join_play_together()
        except UPSTREAM_ERRORS:
            logger.warning(
                "Could not join the play-together speakers on %s", self.speaker_id, exc_info=True
            )
            return PlayTogetherResult(failed=[peer.jid for peer in self.play_together])

    async def _wait_for_own_playback(self) -> bool:
        """True once this speaker plays its own source; False if it idles or follows another."""
        attempts = max(1, round(PLAY_TOGETHER_START_WAIT_SECONDS / PLAY_TOGETHER_POLL_SECONDS))
        for attempt in range(attempts):
            product = await self.client.get_product_state(
                _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
            )
            playback = product.playback
            state = playback.state.value if playback and playback.state else None
            if state == "started":
                source = playback.source.id if playback.source else None
                return source != "beolink"
            if attempt < attempts - 1:
                await asyncio.sleep(PLAY_TOGETHER_POLL_SECONDS)
        return False

    async def _listener_jids(self) -> set[str]:
        listeners = await self.client.get_beolink_listeners(
            _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
        )
        return {listener.jid for listener in listeners}

    async def join_play_together(self) -> PlayTogetherResult:
        result = PlayTogetherResult()
        targets = [peer.jid for peer in self.play_together]
        if not targets or not await self._wait_for_own_playback():
            return result
        listening = await self._listener_jids()
        pending: list[str] = []
        for jid in targets:
            if jid in listening:
                result.already_listening.append(jid)
                continue
            try:
                await self.client.post_beolink_expand(
                    jid, _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
                )
            except UPSTREAM_ERRORS:
                logger.warning(
                    "Speaker %s could not expand playback to %s",
                    self.speaker_id,
                    jid,
                    exc_info=True,
                )
                result.failed.append(jid)
            else:
                pending.append(jid)
        # An expand answers before the peer joins; it counts once it shows among the listeners.
        attempts = max(1, round(PLAY_TOGETHER_CONFIRM_SECONDS / PLAY_TOGETHER_POLL_SECONDS))
        for _ in range(attempts):
            if not pending:
                break
            await asyncio.sleep(PLAY_TOGETHER_POLL_SECONDS)
            listening = await self._listener_jids()
            result.joined.extend(jid for jid in pending if jid in listening)
            pending = [jid for jid in pending if jid not in listening]
        if pending:
            logger.warning(
                "Speakers %s did not join playback on %s", ", ".join(pending), self.speaker_id
            )
            result.failed.extend(pending)
        return result

    async def seek_to_position(self, position_ms: int) -> None:
        await self.client.seek_to_position(position_ms)

    async def get_repeat_mode(self) -> str:
        settings = await self.client.get_settings_queue(
            _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
        )
        if settings.repeat not in ("none", "all", "track"):
            raise ValueError("Speaker did not report a supported repeat mode")
        return settings.repeat

    async def get_queue_settings(self) -> PlayQueueSettings:
        settings = await self.client.get_settings_queue(
            _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
        )
        if settings.repeat not in ("none", "all", "track"):
            raise ValueError("Speaker did not report a supported repeat mode")
        return settings

    async def set_queue_settings(
        self, *, repeat: str | None = None, shuffle: bool | None = None
    ) -> PlayQueueSettings:
        async with self._queue_settings_lock:
            settings = await self.get_queue_settings()
            if repeat is not None:
                settings.repeat = repeat
            if shuffle is not None:
                if settings.shuffle is None:
                    raise ValueError("Speaker did not report a shuffle setting")
                settings.shuffle = shuffle
            await self.client.set_settings_queue(
                settings, _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
            )
            updated = await self.get_queue_settings()
            if repeat is not None and updated.repeat != repeat:
                raise RuntimeError("Speaker did not apply the requested repeat mode")
            if shuffle is not None and updated.shuffle != shuffle:
                raise RuntimeError("Speaker did not apply the requested shuffle setting")
            return updated

    async def set_repeat_one(self, enabled: bool) -> str:
        mode = "track" if enabled else "none"
        await self.set_queue_settings(repeat=mode)
        return mode

    async def get_queue_snapshot(
        self,
    ) -> tuple[list[SpeakerQueueItem], PlaybackContentMetadata | None, bool]:
        async with httpx.AsyncClient(
            timeout=STATUS_REQUEST_TIMEOUT_SECONDS, trust_env=False
        ) as client:
            response, product = await asyncio.gather(
                client.get(
                    f"http://{self.host}/api/v1/playback/queue",
                    params={"count": QUEUE_READ_LIMIT},
                ),
                self.client.get_product_state(
                    _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
                ),
            )
        response.raise_for_status()
        queue = SpeakerQueueResponse.model_validate(response.json())
        playback = product.playback
        metadata = playback.metadata if playback else None
        return queue.items[:QUEUE_READ_LIMIT], metadata, len(queue.items) >= QUEUE_READ_LIMIT

    async def get_play_queue(self) -> tuple[list[SpeakerQueueItem], str | None, bool]:
        items, metadata, truncated = await self.get_queue_snapshot()
        current_id = str(metadata.queue_id) if metadata and metadata.queue_id else None
        return items, current_id, truncated

    async def enqueue_tidal_track(self, track_id: str) -> None:
        item = PlayQueueItem(
            provider=PlayQueueItemType(value="tidal"),
            type="track",
            uri=track_id,
        )
        await self.client.add_to_queue(item, _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS)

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
        self.schedule_play_together()

    async def rebuild_tidal_queue(self, track_ids: list[str], resume: bool) -> None:
        """Replace the queue: the speaker can only clear and add, so edits rebuild it.

        The first track starts immediately; with resume, it is seeked back to where
        the same track was playing before the rebuild.
        """
        position_ms: int | None = None
        if resume:
            state = await self.tidal_now_playing()
            if state.get("source_internal_id") == track_ids[0]:
                position = state.get("position_ms")
                position_ms = position if isinstance(position, int) else None
        await self.client.post_clear_queue(_request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS)
        await self.play_tidal_track({"id": track_ids[0]})
        for track_id in track_ids[1:]:
            await self.enqueue_tidal_track(track_id)
        if position_ms:
            await asyncio.sleep(1)
            await self.seek_to_position(position_ms)

    async def tidal_now_playing(self) -> dict[str, object]:
        product = await self.client.get_product_state()
        playback = product.playback
        metadata = playback.metadata if playback else None
        progress = playback.progress if playback else None
        artwork_url = playback_artwork_url(metadata)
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
            "queue_id": str(metadata.queue_id) if metadata and metadata.queue_id else None,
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


def _registry_play_together(raw: object) -> list[PlayTogetherPeer]:
    if not isinstance(raw, list):
        return []
    return [
        PlayTogetherPeer(
            jid=item["jid"],
            name=item["name"] if isinstance(item.get("name"), str) else None,
        )
        for item in raw
        if isinstance(item, dict) and isinstance(item.get("jid"), str) and item["jid"]
    ]


class SpeakerManager:
    def __init__(self, hosts: tuple[str, ...], registry_path: Path | None = None) -> None:
        self.speakers: dict[str, MozartSpeaker] = {}
        self.retired_ids: set[str] = set()
        self.registry_path = registry_path
        configured_hosts: dict[str, tuple[str, str | None, list[PlayTogetherPeer]]] = {}
        if registry_path and registry_path.exists():
            try:
                configured_hosts.update(
                    {
                        item["host"]: (
                            item["speaker_id"],
                            item.get("name"),
                            _registry_play_together(item.get("play_together")),
                        )
                        for item in json.loads(registry_path.read_text(encoding="utf-8"))
                        if isinstance(item, dict) and item.get("host") and item.get("speaker_id")
                    }
                )
            except (json.JSONDecodeError, OSError):
                pass
        self.removed_path = registry_path.with_suffix(".removed.json") if registry_path else None
        self.removed_hosts = self._load_removed_hosts()
        for host in hosts:
            if host in self.removed_hosts:
                continue
            configured_hosts.setdefault(host, (f"speaker-{len(configured_hosts) + 1}", None, []))
        for host, (speaker_id, display_name, play_together) in configured_hosts.items():
            if speaker_id not in self.speakers:
                self.speakers[speaker_id] = MozartSpeaker(
                    speaker_id, host, display_name, play_together
                )

    def _load_removed_hosts(self) -> set[str]:
        if self.removed_path is None or not self.removed_path.exists():
            return set()
        try:
            raw = json.loads(self.removed_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return set()
        return {host for host in raw if isinstance(host, str)} if isinstance(raw, list) else set()

    def _persist_removed_hosts(self) -> None:
        if self.removed_path is None:
            return
        self.removed_path.parent.mkdir(parents=True, exist_ok=True)
        self.removed_path.write_text(json.dumps(sorted(self.removed_hosts)), encoding="utf-8")

    def add(self, host: str, name: str | None = None) -> MozartSpeaker:
        for speaker in self.speakers.values():
            if speaker.host == host:
                return speaker
        # Within a run an id is not reused: a removed speaker's id may still appear in scenes.
        number = len(self.speakers) + 1
        while f"speaker-{number}" in self.speakers or f"speaker-{number}" in self.retired_ids:
            number += 1
        speaker_id = f"speaker-{number}"
        if host in self.removed_hosts:
            self.removed_hosts.discard(host)
            self._persist_removed_hosts()
        speaker = MozartSpeaker(speaker_id, host, name)
        self.speakers[speaker_id] = speaker
        self.persist()
        return speaker

    def remove(self, speaker_id: str) -> MozartSpeaker | None:
        speaker = self.speakers.pop(speaker_id, None)
        if speaker is None:
            return None
        self.retired_ids.add(speaker_id)
        # Hosts from BEO_SPEAKER_HOSTS would otherwise come back on the next start.
        self.removed_hosts.add(speaker.host)
        self._persist_removed_hosts()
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

    def set_play_together(
        self, speaker_id: str, peers: list[PlayTogetherPeer]
    ) -> MozartSpeaker | None:
        speaker = self.get(speaker_id)
        if speaker is None:
            return None
        speaker.set_play_together(peers)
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
                        "play_together": [asdict(peer) for peer in speaker.play_together],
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
