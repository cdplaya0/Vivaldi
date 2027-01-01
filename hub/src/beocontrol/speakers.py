from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path

import aiohttp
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
from .groups import GroupKind, GroupStore, SpeakerGroup, is_left, stereo_pair_name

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
    """A Beolink peer a group brings into playback it starts; jid is its Beolink id."""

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
    kind: str = "speaker"
    # Set on a pair or group: each member's id, name, online state and volume.
    members: list[dict[str, object]] = field(default_factory=list)
    # On a single speaker: the name of the room group whose music it is playing along with.
    following: str | None = None


class MozartSpeaker:
    def __init__(
        self,
        speaker_id: str,
        host: str,
        display_name: str | None = None,
    ) -> None:
        self.speaker_id = speaker_id
        self.host = host
        self.display_name = display_name
        self.client = MozartClient(host)
        self._queue_settings_lock = asyncio.Lock()
        self._beolink_jid: str | None = None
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
        except UPSTREAM_ERRORS:
            logger.debug("Speaker %s refresh failed; marking offline", self.speaker_id, exc_info=True)
            self.status.online = False
        return self.status

    async def playback_state(self) -> tuple[bool, str | None]:
        """Whether this speaker plays, and the id of the source it plays from."""
        product = await self.client.get_product_state(_request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS)
        playback = getattr(product, "playback", None)
        state = getattr(playback, "state", None)
        source = getattr(getattr(playback, "source", None), "id", None)
        # The same states the Hue automations and the player count as playing.
        playing = re.fullmatch(r"play|playing|started|buffering", str(getattr(state, "value", "")), re.IGNORECASE)
        return playing is not None, source

    async def is_playing(self) -> bool:
        playing, _source = await self.playback_state()
        return playing

    async def set_volume(self, volume: int) -> None:
        await self.client.set_current_volume_level(VolumeLevel(level=volume))
        self.status.volume = volume

    async def set_source(self, source: str) -> None:
        await self.client.set_active_source(source)
        self.status.source = source

    async def playback_command(self, command: str) -> None:
        mozart_command = {"next": "skip", "previous": "prev"}.get(command, command)
        await self.client.post_playback_command(mozart_command)

    async def beolink_jid(self) -> str:
        """This speaker's own Beolink id, which another speaker needs to expand playback to it."""
        if self._beolink_jid is None:
            own = await self.client.get_beolink_self(
                _request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS
            )
            self._beolink_jid = own.jid
        return self._beolink_jid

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

    async def join_play_together(self, peers: list[PlayTogetherPeer]) -> PlayTogetherResult:
        """Bring peers into the playback this speaker runs once it reports started."""
        result = PlayTogetherResult()
        targets = [peer.jid for peer in peers]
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

    async def rebuild_tidal_queue(
        self,
        track_ids: list[str],
        resume: bool,
        on_first_track: Callable[[], None] | None = None,
    ) -> None:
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
        if on_first_track:
            on_first_track()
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

    async def leave_group(self) -> None:
        """Stop playing along with another speaker; the speaker goes back to its own state."""
        await self.client.post_beolink_leave(_request_timeout=STATUS_REQUEST_TIMEOUT_SECONDS)
        self.status.source = None
        self.status.following = None


# A member that cannot be reached is skipped; one that answers with a refusal is not off.
UNREACHABLE_ERRORS: tuple[type[Exception], ...] = (
    OSError,
    aiohttp.ClientConnectionError,
    httpx.TransportError,
)


class GroupSpeaker:
    """Several speakers used as one: a stereo pair or a room group.

    It has the surface of MozartSpeaker that the routes use. Playback starts on the leader,
    the first member that is online, and the other members join it over Beolink once it
    reports started, so the leader being off hands the lead to the next member.

    Members are picked from their last known state, which reading /speakers, a pair's own
    status, the sleep timer and a failed call keep current, so a call does not first ask every
    member for its state. A call that cannot reach a member moves on to the next; a member that
    answers with a refusal keeps the call.
    """

    def __init__(self, group: SpeakerGroup, members: list[MozartSpeaker]) -> None:
        self.group = group
        self.members = members
        self.speaker_id = group.group_id
        self._join_task: asyncio.Task[PlayTogetherResult] | None = None
        self.status = SpeakerStatus(
            speaker_id=group.group_id,
            host=members[0].host,
            online=False,
            name=group.name,
            kind=group.kind,
        )
        self.update_status()

    @property
    def display_name(self) -> str:
        return self.group.name

    @property
    def host(self) -> str:
        return self.members[0].host

    def update_status(self) -> SpeakerStatus:
        """Read the state from the member playing its own source, else from the leader."""
        online = [member for member in self.members if member.status.online]
        playing = self._playing_member(online)
        source_member = playing or (online[0] if online else None)
        status = self.status
        status.name = self.group.name
        status.host = self.host
        status.online = bool(online)
        status.source = source_member.status.source if source_member else None
        status.volume = source_member.status.volume if source_member else None
        status.members = [
            {
                "speaker_id": member.speaker_id,
                "name": member.status.name or member.speaker_id,
                "host": member.host,
                "online": member.status.online,
                "source": member.status.source,
                "volume": member.status.volume,
            }
            for member in self.members
        ]
        return status

    @staticmethod
    def _playing_member(online: list[MozartSpeaker]) -> MozartSpeaker | None:
        return next(
            (
                member
                for member in online
                if member.status.source not in (None, "beolink", "No active source")
            ),
            None,
        )

    async def refresh(self) -> SpeakerStatus:
        await asyncio.gather(*(member.refresh() for member in self.members))
        return self.update_status()

    async def is_playing(self) -> bool:
        """True when a member plays its own source, or follows a speaker outside this group.

        A member listening to another member over Beolink keeps reporting started after
        that member stops, so such a follower does not count.
        """
        online = await self._online_members()
        states = await asyncio.gather(*(member.playback_state() for member in online))
        if any(playing and source != "beolink" for playing, source in states):
            return True
        followers = [m for m, (playing, source) in zip(online, states) if playing and source == "beolink"]
        if not followers:
            return False
        heard_inside: set[str] = set()
        for member, (_playing, source) in zip(online, states):
            if source != "beolink":
                heard_inside |= await member._listener_jids()
        for follower in followers:
            if await follower.beolink_jid() not in heard_inside:
                return True
        return False

    async def _online_members(self) -> list[MozartSpeaker]:
        online = [member for member in self.members if member.status.online]
        if not online:
            # Nothing is known to be on, so ask before giving up.
            await self.refresh()
            online = [member for member in self.members if member.status.online]
        if not online:
            raise ConnectionError(f"No speaker in {self.group.name} is online")
        return online

    async def _run(self, members: list[MozartSpeaker], action):
        failure: Exception | None = None
        for member in members:
            try:
                return await action(member)
            except UNREACHABLE_ERRORS as exc:
                logger.warning("%s failed in %s; trying the next speaker", member.speaker_id, self.speaker_id)
                member.status.online = False
                failure = exc
        assert failure is not None
        raise failure

    async def _on_leader(self, action):
        """Run action on the first online member, or the next one when it fails."""
        return await self._run(await self._online_members(), action)

    async def _on_active(self, action):
        """Run action on the member running the music, falling back to the others."""
        online = await self._online_members()
        playing = self._playing_member(online)
        ordered = ([playing] if playing else []) + [m for m in online if m is not playing]
        return await self._run(ordered, action)

    def _schedule_join(self, leader: MozartSpeaker) -> None:
        """Join the other members in the background once the leader's playback starts.

        Routes return without waiting for it. A join still running covers a second start.
        """
        task = self._join_task
        if task is None or task.done():
            self._join_task = asyncio.create_task(self._run_join(leader))

    async def _run_join(self, leader: MozartSpeaker) -> PlayTogetherResult:
        peers: list[PlayTogetherPeer] = []
        for member in self.members:
            if member is leader:
                continue
            try:
                peers.append(PlayTogetherPeer(await member.beolink_jid(), member.status.name))
            except UPSTREAM_ERRORS:
                logger.warning("Could not read the Beolink id of %s", member.speaker_id, exc_info=True)
        try:
            return await leader.join_play_together(peers)
        except UPSTREAM_ERRORS:
            logger.warning("Could not join the speakers of %s", self.speaker_id, exc_info=True)
            return PlayTogetherResult(failed=[peer.jid for peer in peers])

    async def set_volume(self, volume: int) -> None:
        targets = await self._online_members()
        current = self.status.volume if self.status.volume is not None else volume
        step = volume - current

        def level(member: MozartSpeaker) -> int:
            # A pair sounds right only at one level on both speakers. A room group moves
            # every speaker by the same step and keeps the balance between them.
            if self.group.kind == "pair" or member.status.volume is None:
                return volume
            return max(0, min(100, member.status.volume + step))

        results = await asyncio.gather(
            *(member.set_volume(level(member)) for member in targets), return_exceptions=True
        )
        failures = [result for result in results if isinstance(result, BaseException)]
        if len(failures) == len(results):
            raise failures[0]
        for failure in failures:
            logger.warning("A speaker of %s did not take the volume", self.speaker_id, exc_info=failure)
        self.status.volume = volume

    async def set_source(self, source: str) -> None:
        async def start(leader: MozartSpeaker) -> None:
            await leader.set_source(source)
            self._schedule_join(leader)

        await self._on_leader(start)
        self.status.source = source

    async def playback_command(self, command: str) -> None:
        async def send(member: MozartSpeaker) -> None:
            await member.playback_command(command)
            if command == "play":
                self._schedule_join(member)

        await self._on_active(send)

    async def seek_to_position(self, position_ms: int) -> None:
        await self._on_active(lambda member: member.seek_to_position(position_ms))

    async def get_repeat_mode(self) -> str:
        return await self._on_active(lambda member: member.get_repeat_mode())

    async def get_queue_settings(self) -> PlayQueueSettings:
        return await self._on_active(lambda member: member.get_queue_settings())

    async def set_queue_settings(
        self, *, repeat: str | None = None, shuffle: bool | None = None
    ) -> PlayQueueSettings:
        return await self._on_active(
            lambda member: member.set_queue_settings(repeat=repeat, shuffle=shuffle)
        )

    async def set_repeat_one(self, enabled: bool) -> str:
        return await self._on_active(lambda member: member.set_repeat_one(enabled))

    async def get_queue_snapshot(
        self,
    ) -> tuple[list[SpeakerQueueItem], PlaybackContentMetadata | None, bool]:
        return await self._on_active(lambda member: member.get_queue_snapshot())

    async def get_play_queue(self) -> tuple[list[SpeakerQueueItem], str | None, bool]:
        return await self._on_active(lambda member: member.get_play_queue())

    async def enqueue_tidal_track(self, track_id: str) -> None:
        await self._on_active(lambda member: member.enqueue_tidal_track(track_id))

    async def play_tidal_track(self, track: dict[str, object]) -> None:
        async def start(leader: MozartSpeaker) -> None:
            await leader.play_tidal_track(track)
            self._schedule_join(leader)

        await self._on_leader(start)
        self.status.source = "tidal"

    async def rebuild_tidal_queue(self, track_ids: list[str], resume: bool) -> None:
        async def rebuild(leader: MozartSpeaker) -> None:
            started = False

            def first_track() -> None:
                nonlocal started
                started = True
                # The join starts with the first track, not after the whole queue is built.
                self._schedule_join(leader)

            try:
                await leader.rebuild_tidal_queue(track_ids, resume, on_first_track=first_track)
            except UNREACHABLE_ERRORS as exc:
                if started:
                    # Rerunning from the start on another speaker would leave two queues.
                    raise RuntimeError(f"{leader.speaker_id} went away while the queue was built") from exc
                raise

        await (self._on_active(rebuild) if resume else self._on_leader(rebuild))

    async def tidal_now_playing(self) -> dict[str, object]:
        state = await self._on_active(lambda member: member.tidal_now_playing())
        return {**state, "speaker_id": self.speaker_id}

    async def set_sound(self, bass: int | None, treble: int | None, balance: int | None) -> None:
        targets = await self._online_members()
        if self.group.kind == "group":
            targets = targets[:1]
        await asyncio.gather(*(member.set_sound(bass, treble, balance) for member in targets))

    async def set_preset(self, preset: str) -> None:
        await self._on_leader(lambda member: member.set_preset(preset))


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
    def __init__(
        self,
        hosts: tuple[str, ...],
        registry_path: Path | None = None,
        groups_path: Path | None = None,
    ) -> None:
        self.speakers: dict[str, MozartSpeaker] = {}
        self.retired_ids: set[str] = set()
        self.registry_path = registry_path
        # Play together choices from before groups. They become a pair or a group at start
        # and stay here, and in the registry, until every speaker they name can be identified.
        self.saved_play_together: dict[str, list[PlayTogetherPeer]] = {}
        configured_hosts: dict[str, tuple[str, str | None]] = {}
        if registry_path and registry_path.exists():
            try:
                for item in json.loads(registry_path.read_text(encoding="utf-8")):
                    if not (isinstance(item, dict) and item.get("host") and item.get("speaker_id")):
                        continue
                    configured_hosts[item["host"]] = (item["speaker_id"], item.get("name"))
                    saved = _registry_play_together(item.get("play_together"))
                    if saved:
                        self.saved_play_together[item["speaker_id"]] = saved
            except (json.JSONDecodeError, OSError):
                pass
        self.removed_path = registry_path.with_suffix(".removed.json") if registry_path else None
        self.removed_hosts = self._load_removed_hosts()
        for host in hosts:
            if host in self.removed_hosts:
                continue
            configured_hosts.setdefault(host, (f"speaker-{len(configured_hosts) + 1}", None))
        for host, (speaker_id, display_name) in configured_hosts.items():
            if speaker_id not in self.speakers:
                self.speakers[speaker_id] = MozartSpeaker(speaker_id, host, display_name)
        self.saved_play_together = {
            speaker_id: peers
            for speaker_id, peers in self.saved_play_together.items()
            if speaker_id in self.speakers
        }
        self.group_store = GroupStore(groups_path) if groups_path else None
        self.groups: dict[str, GroupSpeaker] = {}
        self.split_pairs: set[frozenset[str]] = set()
        self.retired_group_ids: set[str] = set()
        if self.group_store:
            self.split_pairs = self.group_store.load_split()
            for group in self.group_store.load():
                self._install_group(group)

    def _install_group(self, group: SpeakerGroup) -> GroupSpeaker | None:
        ids = [i for i in dict.fromkeys(group.speaker_ids) if i in self.speakers]
        if len(ids) < 2 or group.group_id in self.groups:
            return None
        if group.kind == "pair" and self.paired_ids() & set(ids):
            return None
        group.speaker_ids = ids
        speaker = GroupSpeaker(group, [self.speakers[i] for i in ids])
        self.groups[group.group_id] = speaker
        return speaker

    def paired_ids(self) -> set[str]:
        return {
            speaker_id
            for speaker in self.groups.values()
            if speaker.group.kind == "pair"
            for speaker_id in speaker.group.speaker_ids
        }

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
        self.saved_play_together.pop(speaker_id, None)
        for group_id, group in list(self.groups.items()):
            if speaker_id not in group.group.speaker_ids:
                continue
            del self.groups[group_id]
            group.group.speaker_ids.remove(speaker_id)
            if not self._install_group(group.group):
                self.retired_group_ids.add(group_id)
        self.persist()
        self.persist_groups()
        return speaker

    def rename(self, speaker_id: str, name: str) -> MozartSpeaker | GroupSpeaker | None:
        speaker = self.get(speaker_id)
        if speaker is None:
            return None
        display_name = name.strip()
        if not display_name:
            raise ValueError("Speaker name cannot be blank")
        if isinstance(speaker, GroupSpeaker):
            speaker.group.name = display_name
            speaker.status.name = display_name
            self.persist_groups()
            return speaker
        speaker.display_name = display_name
        speaker.status.name = display_name
        self.persist()
        return speaker

    def persist(self) -> None:
        if self.registry_path is None:
            return
        self.registry_path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.registry_path.with_suffix(".tmp")
        entries = []
        for speaker in self.speakers.values():
            entry: dict[str, object] = {
                "speaker_id": speaker.speaker_id,
                "host": speaker.host,
                "name": speaker.display_name,
            }
            if speaker.speaker_id in self.saved_play_together:
                entry["play_together"] = [
                    asdict(peer) for peer in self.saved_play_together[speaker.speaker_id]
                ]
            entries.append(entry)
        temp.write_text(json.dumps(entries, indent=2), encoding="utf-8")
        os.replace(temp, self.registry_path)

    def persist_groups(self) -> None:
        if self.group_store is None:
            return
        self.group_store.save([speaker.group for speaker in self.groups.values()])
        self.group_store.save_split(self.split_pairs)

    def get(self, speaker_id: str) -> MozartSpeaker | GroupSpeaker | None:
        return self.groups.get(speaker_id) or self.speakers.get(speaker_id)

    def resolve(self, speaker_id: str) -> MozartSpeaker | GroupSpeaker | None:
        """Like get, but a paired speaker's own id reads as its pair.

        Scenes and the Lights setting saved before the pair name Bedroom L or R; they must
        keep playing on Bedroom. The saved files are left as they are.
        """
        for group in self.groups.values():
            if group.group.kind == "pair" and speaker_id in group.group.speaker_ids:
                return group
        return self.get(speaker_id)

    def create_group(
        self, speaker_ids: list[str], kind: GroupKind, name: str | None = None
    ) -> GroupSpeaker:
        """Save a pair or group; the first speaker leads. Raises ValueError when it cannot."""
        ids = list(dict.fromkeys(speaker_ids))
        if len(ids) < 2 or any(speaker_id not in self.speakers for speaker_id in ids):
            raise ValueError("Choose at least two known speakers")
        if kind == "pair" and len(ids) != 2:
            raise ValueError("A pair has exactly two speakers")
        if kind == "pair" and self.paired_ids() & set(ids):
            raise ValueError("A speaker can be in one pair only")
        names = [self.speakers[i].status.name or i for i in ids]
        label = (name or "").strip() or (
            (stereo_pair_name(names[0], names[1]) if kind == "pair" else None)
            or " + ".join(names)
        )
        number = 1
        while f"group-{number}" in self.groups or f"group-{number}" in self.retired_group_ids:
            number += 1
        speaker = self._install_group(SpeakerGroup(f"group-{number}", label, kind, ids))
        if speaker is None:
            raise ValueError("Could not create the group")
        if kind == "pair":
            self.split_pairs.discard(frozenset(ids))
        self.persist_groups()
        return speaker

    def update_group(self, group_id: str, speaker_ids: list[str], name: str) -> GroupSpeaker:
        """Change a room group's name and members; the first speaker leads."""
        current = self.groups.get(group_id)
        if current is None or current.group.kind != "group":
            raise KeyError(group_id)
        ids = list(dict.fromkeys(speaker_ids))
        if len(ids) < 2 or any(speaker_id not in self.speakers for speaker_id in ids):
            raise ValueError("Choose at least two known speakers")
        label = name.strip()
        if not label:
            raise ValueError("Group name cannot be blank")
        current.group.name = label
        current.group.speaker_ids = ids
        current.members = [self.speakers[i] for i in ids]
        current.status.host = current.host
        current.update_status()
        self.persist_groups()
        return current

    def split_group(self, group_id: str) -> GroupSpeaker | None:
        speaker = self.groups.pop(group_id, None)
        if speaker is None:
            return None
        self.retired_group_ids.add(group_id)
        if speaker.group.kind == "pair":
            # Names that differ only by L and R would otherwise pair again at the next start.
            self.split_pairs.add(frozenset(speaker.group.speaker_ids))
        self.persist_groups()
        return speaker

    async def refresh_all(self) -> list[SpeakerStatus]:
        await asyncio.gather(*(speaker.refresh() for speaker in self.speakers.values()))
        pair_of = {
            speaker_id: group
            for group in self.groups.values()
            if group.group.kind == "pair"
            for speaker_id in group.group.speaker_ids
        }
        statuses: list[SpeakerStatus] = []
        shown: set[str] = set()
        for speaker in self.speakers.values():
            pair = pair_of.get(speaker.speaker_id)
            if pair is None:
                statuses.append(speaker.status)
            elif pair.speaker_id not in shown:
                shown.add(pair.speaker_id)
                statuses.append(pair.update_status())
        statuses.extend(
            group.update_status() for group in self.groups.values() if group.group.kind == "group"
        )
        self._mark_followers()
        return statuses

    def _mark_followers(self) -> None:
        """Name the room group a speaker plays along with: it follows while a member plays."""
        for speaker in self.speakers.values():
            speaker.status.following = None
        for group in self.groups.values():
            if group.group.kind != "group":
                continue
            online = [member for member in group.members if member.status.online]
            leader = group._playing_member(online)
            if leader is None:
                continue
            for member in online:
                if member is not leader and member.status.source == "beolink":
                    member.status.following = member.status.following or group.group.name

    async def set_up_groups(self) -> None:
        """At start: turn saved Play together choices into groups, then pair L and R speakers."""
        await asyncio.gather(*(speaker.refresh() for speaker in self.speakers.values()))
        await self._convert_saved_play_together()
        self._pair_by_name()

    async def _convert_saved_play_together(self) -> None:
        if not self.saved_play_together:
            return
        ids = list(self.speakers)
        jids = await asyncio.gather(
            *(self.speakers[i].beolink_jid() for i in ids), return_exceptions=True
        )
        by_jid = {jid: i for i, jid in zip(ids, jids, strict=True) if isinstance(jid, str)}
        every_speaker_known = len(by_jid) == len(ids)
        for leader_id, peers in list(self.saved_play_together.items()):
            member_ids = [by_jid[peer.jid] for peer in peers if peer.jid in by_jid]
            if len(member_ids) < len(peers) and not every_speaker_known:
                # A speaker that is off might be the one it names; try again at the next start.
                continue
            del self.saved_play_together[leader_id]
            member_ids = [i for i in dict.fromkeys(member_ids) if i != leader_id]
            if member_ids:
                self._convert_choice(leader_id, member_ids)
        self.persist()

    def _convert_choice(self, leader_id: str, member_ids: list[str]) -> None:
        chosen = {leader_id, *member_ids}
        if any(
            group.group.kind == "pair" and chosen <= set(group.group.speaker_ids)
            for group in self.groups.values()
        ):
            return  # the same speakers are already one pair
        if len(member_ids) == 1 and frozenset([leader_id, member_ids[0]]) not in self.split_pairs:
            try:
                self.create_group([leader_id, member_ids[0]], "pair")
                return
            except ValueError:
                pass  # one of them is in another pair: keep the link as a group
        try:
            self.create_group([leader_id, *member_ids], "group")
        except ValueError:
            logger.warning("Could not turn the play-together choice of %s into a group", leader_id)

    def _pair_by_name(self) -> None:
        taken = self.paired_ids()
        named = [speaker for speaker in self.speakers.values() if speaker.status.name]
        for index, first in enumerate(named):
            for second in named[index + 1 :]:
                if {first.speaker_id, second.speaker_id} & taken:
                    continue
                if frozenset([first.speaker_id, second.speaker_id]) in self.split_pairs:
                    continue
                name = stereo_pair_name(first.status.name, second.status.name)
                if name is None:
                    continue
                left, right = (second, first) if is_left(second.status.name) else (first, second)
                self.create_group([left.speaker_id, right.speaker_id], "pair", name)
                taken.update((left.speaker_id, right.speaker_id))
