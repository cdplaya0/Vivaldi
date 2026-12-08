from __future__ import annotations

import asyncio
import colorsys
import io
import ipaddress
import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

import httpx
from PIL import Image
from pydantic import BaseModel, Field

from .errors import UPSTREAM_ERRORS

logger = logging.getLogger(__name__)

POLL_SECONDS = 4.0
MAX_ARTWORK_BYTES = 5 * 1024 * 1024
PALETTE_SIZE = 3
MAX_PULSE_COMMANDS_PER_SECOND = 6
BEAT_IDLE_SECONDS = 2.0


class HueError(Exception):
    """A Hue Bridge request failed in a way the user can act on."""


class HuePairingError(HueError):
    """The bridge link button has not been pressed yet."""


class SyncTarget(BaseModel):
    type: Literal["light", "grouped_light"]
    id: str = Field(min_length=1, max_length=64)
    name: str = Field(default="", max_length=100)


class SyncConfig(BaseModel):
    enabled: bool = False
    speaker_id: str | None = None
    targets: list[SyncTarget] = Field(default_factory=list, max_length=100)
    brightness: int = Field(default=80, ge=1, le=100)
    transition_ms: int = Field(default=2000, ge=0, le=10000)
    pulse: bool = False
    pulse_depth: int = Field(default=40, ge=10, le=80)
    rotate: bool = False
    rotate_seconds: int = Field(default=20, ge=4, le=300)


class ScheduleEntry(BaseModel):
    time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    scene_id: str = Field(min_length=1, max_length=64)
    scene_name: str = Field(default="", max_length=100)
    days: list[int] = Field(default_factory=lambda: list(range(7)), max_length=7)


class TriggerConfig(BaseModel):
    stop_scene_id: str | None = Field(default=None, max_length=64)
    stop_scene_name: str = Field(default="", max_length=100)
    stop_delay_seconds: int = Field(default=120, ge=10, le=3600)
    schedule: list[ScheduleEntry] = Field(default_factory=list, max_length=10)


def rgb_to_xy(red: int, green: int, blue: int) -> tuple[float, float]:
    """Convert sRGB to CIE xy using the Hue wide-gamut conversion."""

    def linear(channel: int) -> float:
        value = channel / 255
        return ((value + 0.055) / 1.055) ** 2.4 if value > 0.04045 else value / 12.92

    r, g, b = linear(red), linear(green), linear(blue)
    x = r * 0.664511 + g * 0.154324 + b * 0.162028
    y = r * 0.283881 + g * 0.668433 + b * 0.047685
    z = r * 0.000088 + g * 0.072310 + b * 0.986039
    total = x + y + z
    if total == 0:
        return 0.3127, 0.3290
    return round(x / total, 4), round(y / total, 4)


def extract_palette(image_bytes: bytes, size: int = PALETTE_SIZE) -> list[str]:
    """Pick up to `size` vivid, distinct colors from album art as #rrggbb strings."""
    with Image.open(io.BytesIO(image_bytes)) as source:
        image = source.convert("RGB").resize((48, 48))
    quantized = image.quantize(colors=8, method=Image.Quantize.MEDIANCUT)
    palette = quantized.getpalette() or []
    candidates: list[tuple[float, float, tuple[int, int, int]]] = []
    for count, index in quantized.getcolors() or []:
        rgb = tuple(palette[index * 3 : index * 3 + 3])
        hue, saturation, value = colorsys.rgb_to_hsv(*(channel / 255 for channel in rgb))
        if value < 0.15:
            continue
        # Favor common colors, but let saturated ones beat large muddy areas.
        candidates.append((count * (0.2 + saturation) ** 2, hue, rgb))
    if not candidates:
        return ["#ffb46b"]
    candidates.sort(reverse=True)
    chosen: list[tuple[float, tuple[int, int, int]]] = []
    for _score, hue, rgb in candidates:
        distance_ok = all(
            min(abs(hue - other), 1 - abs(hue - other)) > 0.06 for other, _ in chosen
        )
        if distance_ok:
            chosen.append((hue, rgb))
        if len(chosen) == size:
            break
    return ["#{:02x}{:02x}{:02x}".format(*rgb) for _hue, rgb in chosen]


def hex_to_rgb(value: str) -> tuple[int, int, int]:
    return int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16)


def validate_bridge_host(host: str) -> str:
    try:
        address = ipaddress.ip_address(host.strip())
    except ValueError as exc:
        raise HueError("Enter the bridge's IP address, for example 192.168.1.20") from exc
    if not address.is_private:
        raise HueError("The bridge must be on your local network")
    return str(address)


class HueService:
    def __init__(
        self,
        state_file: Path,
        get_speaker: Callable[[str], Any],
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        artwork_transport: httpx.AsyncBaseTransport | None = None,
        bpm_lookup: Callable[[str], Awaitable[float | None]] | None = None,
    ) -> None:
        self.state_file = state_file
        self.get_speaker = get_speaker
        self._bpm_lookup = bpm_lookup
        self.bpm: float | None = None
        self._playing = False
        self._pulse_high = True
        self._pulse_task: asyncio.Task[None] | None = None
        self._rotate_task: asyncio.Task[None] | None = None
        self._rotation = 0
        self._last_beat = float("-inf")
        self._decay_task: asyncio.Task[None] | None = None
        self._transport = transport
        self._artwork_transport = artwork_transport
        self.bridge_host: str | None = None
        self.app_key: str | None = None
        self.sync = SyncConfig()
        self.triggers = TriggerConfig()
        self._was_playing = False
        self._stopped_at: float | None = None
        self._stop_fired = False
        self._schedule_fired: set[str] = set()
        self.last_trigger: str | None = None
        self.last_palette: list[str] = []
        self.last_track: str | None = None
        self.last_error: str | None = None
        self._last_key: str | None = None
        self._palettes: dict[str, list[str]] = {}
        self._task: asyncio.Task[None] | None = None
        self._load()

    @property
    def paired(self) -> bool:
        return bool(self.bridge_host and self.app_key)

    def _load(self) -> None:
        if not self.state_file.exists():
            return
        try:
            data = json.loads(self.state_file.read_text(encoding="utf-8"))
            self.bridge_host = data.get("bridge_host")
            self.app_key = data.get("app_key")
            self.sync = SyncConfig.model_validate(data.get("sync") or {})
            self.triggers = TriggerConfig.model_validate(data.get("triggers") or {})
        except (OSError, ValueError):
            logger.warning("Ignoring unreadable Hue state file %s", self.state_file)

    def _save(self) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "bridge_host": self.bridge_host,
            "app_key": self.app_key,
            "sync": self.sync.model_dump(),
            "triggers": self.triggers.model_dump(),
        }
        temporary = self.state_file.with_suffix(".tmp")
        temporary.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        temporary.replace(self.state_file)

    def _client(self, **kwargs: Any) -> httpx.AsyncClient:
        # Hue bridges present a self-signed certificate, so it cannot be verified.
        return httpx.AsyncClient(verify=False, timeout=6.0, transport=self._transport, **kwargs)

    async def _bridge(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        if not self.paired:
            raise HueError("Hue Bridge is not connected")
        try:
            async with self._client(headers={"hue-application-key": self.app_key}) as client:
                response = await client.request(
                    method, f"https://{self.bridge_host}/clip/v2/resource{path}", json=body
                )
        except httpx.HTTPError as exc:
            raise HueError(f"Could not reach the Hue Bridge: {exc}") from exc
        if response.status_code in (401, 403):
            raise HueError("The Hue Bridge rejected the saved key. Connect it again.")
        if response.status_code >= 400:
            raise HueError(f"Hue Bridge returned HTTP {response.status_code}")
        return response.json()

    async def discover(self) -> list[dict[str, str]]:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                response = await client.get("https://discovery.meethue.com")
            response.raise_for_status()
            found = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise HueError(f"Bridge discovery failed: {exc}. Enter the bridge IP instead.") from exc
        return [
            {"id": str(item.get("id", "")), "host": str(item["internalipaddress"])}
            for item in found
            if isinstance(item, dict) and item.get("internalipaddress")
        ]

    async def pair(self, host: str) -> None:
        host = validate_bridge_host(host)
        try:
            async with self._client() as client:
                response = await client.post(
                    f"https://{host}/api",
                    json={"devicetype": "vivaldi#hub", "generateclientkey": True},
                )
            result = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise HueError(f"Could not reach the Hue Bridge at {host}: {exc}") from exc
        entry = result[0] if isinstance(result, list) and result else {}
        if "success" in entry:
            self.bridge_host = host
            self.app_key = entry["success"]["username"]
            self._last_key = None
            self._save()
            return
        error = entry.get("error", {})
        if error.get("type") == 101:
            raise HuePairingError("Press the round link button on the bridge, then try again")
        raise HueError(error.get("description") or "The bridge refused the connection")

    def unpair(self) -> None:
        self.bridge_host = None
        self.app_key = None
        self.sync = SyncConfig()
        self.triggers = TriggerConfig()
        self.last_palette = []
        self._last_key = None
        self._save()

    async def resources(self) -> dict[str, list[dict[str, Any]]]:
        lights, rooms, zones, scenes, devices = await asyncio.gather(
            self._bridge("GET", "/light"),
            self._bridge("GET", "/room"),
            self._bridge("GET", "/zone"),
            self._bridge("GET", "/scene"),
            self._bridge("GET", "/device"),
        )
        light_owner = {
            service["rid"]: device["id"]
            for device in devices.get("data", [])
            for service in device.get("services", [])
            if service.get("rtype") == "light"
        }

        def group(item: dict[str, Any]) -> dict[str, Any] | None:
            grouped = next(
                (s["rid"] for s in item.get("services", []) if s.get("rtype") == "grouped_light"),
                None,
            )
            if grouped is None:
                return None
            members = {child["rid"] for child in item.get("children", [])}
            count = sum(1 for owner in light_owner.values() if owner in members)
            return {
                "id": item["id"],
                "grouped_light_id": grouped,
                "name": item.get("metadata", {}).get("name", "Room"),
                "light_count": count,
            }

        group_names = {}
        for item in (*rooms.get("data", []), *zones.get("data", [])):
            group_names[item["id"]] = item.get("metadata", {}).get("name", "")
        return {
            "lights": [
                {
                    "id": item["id"],
                    "name": item.get("metadata", {}).get("name", "Light"),
                    "on": bool(item.get("on", {}).get("on")),
                    "supports_color": "color" in item,
                }
                for item in lights.get("data", [])
            ],
            "rooms": [g for g in map(group, rooms.get("data", [])) if g],
            "zones": [g for g in map(group, zones.get("data", [])) if g],
            "scenes": [
                {
                    "id": item["id"],
                    "name": item.get("metadata", {}).get("name", "Scene"),
                    "group_name": group_names.get(item.get("group", {}).get("rid", ""), ""),
                }
                for item in scenes.get("data", [])
            ],
        }

    async def activate_scene(self, scene_id: str) -> None:
        await self._bridge("PUT", f"/scene/{scene_id}", {"recall": {"action": "active"}})

    def configure_triggers(self, config: TriggerConfig) -> None:
        self.triggers = config
        self._stop_fired = False
        self._schedule_fired.clear()
        self._save()

    async def check_triggers(self, now: datetime | None = None) -> list[str]:
        """Run due scene triggers; returns the scene ids it activated."""
        if not self.paired:
            return []
        triggers = self.triggers
        fired: list[str] = []
        moment = now or datetime.now()
        stamp = moment.strftime("%Y-%m-%d")
        self._schedule_fired = {key for key in self._schedule_fired if key.startswith(stamp)}
        for entry in triggers.schedule:
            key = f"{stamp}|{entry.time}|{entry.scene_id}"
            if (
                moment.weekday() in entry.days
                and moment.strftime("%H:%M") == entry.time
                and key not in self._schedule_fired
            ):
                self._schedule_fired.add(key)
                fired.append(entry.scene_id)
                self.last_trigger = f"{entry.scene_name or 'Scene'} at {entry.time}"

        if triggers.stop_scene_id and self.sync.speaker_id:
            if not self.sync.enabled:
                speaker = self.get_speaker(self.sync.speaker_id)
                if speaker is not None:
                    playing = await speaker.tidal_now_playing()
                    self._playing = bool(
                        re.fullmatch(
                            r"play|playing|started|buffering",
                            str(playing.get("state", "")),
                            re.IGNORECASE,
                        )
                    )
            if self._playing:
                self._was_playing = True
                self._stopped_at = None
                self._stop_fired = False
            elif self._was_playing and not self._stop_fired:
                if self._stopped_at is None:
                    self._stopped_at = time.monotonic()
                elif time.monotonic() - self._stopped_at >= triggers.stop_delay_seconds:
                    self._stop_fired = True
                    self._was_playing = False
                    fired.append(triggers.stop_scene_id)
                    self.last_trigger = f"{triggers.stop_scene_name or 'Scene'} after music stopped"

        for scene_id in fired:
            await self.activate_scene(scene_id)
        return fired

    def configure_sync(self, config: SyncConfig) -> None:
        self.sync = config
        self._last_key = None
        self._save()

    async def apply_palette(self, palette: list[str], transition_ms: int | None = None) -> None:
        if not palette or not self.sync.targets:
            return
        failures: list[str] = []
        calls = []
        duration = self.sync.transition_ms if transition_ms is None else transition_ms
        for index, target in enumerate(self.sync.targets):
            x, y = rgb_to_xy(*hex_to_rgb(palette[(index + self._rotation) % len(palette)]))
            body = {
                "on": {"on": True},
                "color": {"xy": {"x": x, "y": y}},
                "dimming": {"brightness": float(self.sync.brightness)},
                "dynamics": {"duration": duration},
            }
            calls.append(self._bridge("PUT", f"/{target.type}/{target.id}", body))
        for target, result in zip(
            self.sync.targets, await asyncio.gather(*calls, return_exceptions=True), strict=True
        ):
            if isinstance(result, Exception):
                failures.append(f"{target.name or target.id}: {result}")
            elif result.get("errors"):
                failures.append(
                    f"{target.name or target.id}: {result['errors'][0].get('description', 'error')}"
                )
        self.last_palette = palette
        self.last_error = "; ".join(failures) or None

    async def _palette_for(self, artwork_url: str) -> list[str]:
        cached = self._palettes.get(artwork_url)
        if cached:
            return cached
        if not artwork_url.lower().startswith(("http://", "https://")):
            raise HueError("Unsupported artwork URL")
        async with httpx.AsyncClient(timeout=8.0, transport=self._artwork_transport) as client:
            response = await client.get(artwork_url, follow_redirects=True)
        response.raise_for_status()
        if len(response.content) > MAX_ARTWORK_BYTES:
            raise HueError("Artwork is too large")
        palette = await asyncio.to_thread(extract_palette, response.content)
        if len(self._palettes) >= 64:
            self._palettes.pop(next(iter(self._palettes)))
        self._palettes[artwork_url] = palette
        return palette

    async def sync_once(self, *, force: bool = False) -> bool:
        """Apply the current track's colors; returns True when lights were updated."""
        sync = self.sync
        if not (self.paired and sync.speaker_id and sync.targets):
            return False
        if not force and not sync.enabled:
            return False
        speaker = self.get_speaker(sync.speaker_id)
        if speaker is None:
            raise HueError("The selected speaker is no longer configured")
        playing = await speaker.tidal_now_playing()
        self._playing = bool(
            re.fullmatch(r"play|playing|started|buffering", str(playing.get("state", "")), re.IGNORECASE)
        )
        artwork_url = playing.get("artwork_url")
        title = playing.get("title")
        if not title or not artwork_url:
            return False
        track_id = str(playing.get("source_internal_id") or "")
        key = f"{track_id or title}|{artwork_url}"
        if key == self._last_key and not force:
            return False
        await self.apply_palette(await self._palette_for(str(artwork_url)))
        self._last_key = key
        self.last_track = f"{title} — {playing.get('artist') or ''}".strip(" —")
        self.bpm = None
        if self._bpm_lookup and track_id:
            self.bpm = await self._bpm_lookup(track_id)
        return True

    def _beat_active(self) -> bool:
        return time.monotonic() - self._last_beat < BEAT_IDLE_SECONDS

    async def beat(self) -> bool:
        """Flash to the next palette color on a beat heard by a browser microphone.

        Beats arrive faster than the bridge can follow, so extra ones are dropped.
        """
        sync = self.sync
        if not (self.paired and sync.enabled and sync.targets and self.last_palette):
            return False
        now = time.monotonic()
        min_gap = max(0.4, 2 * len(sync.targets) / MAX_PULSE_COMMANDS_PER_SECOND)
        if now - self._last_beat < min_gap:
            return False
        self._last_beat = now
        self._rotation = (self._rotation + 1) % len(self.last_palette)
        palette = self.last_palette
        flash = []
        for index, target in enumerate(sync.targets):
            x, y = rgb_to_xy(*hex_to_rgb(palette[(index + self._rotation) % len(palette)]))
            flash.append(
                self._bridge(
                    "PUT",
                    f"/{target.type}/{target.id}",
                    {
                        "on": {"on": True},
                        "color": {"xy": {"x": x, "y": y}},
                        "dimming": {"brightness": float(sync.brightness)},
                        "dynamics": {"duration": 60},
                    },
                )
            )
        await asyncio.gather(*flash, return_exceptions=True)
        if self._decay_task is None or self._decay_task.done():
            self._decay_task = asyncio.create_task(self._beat_decay())
        return True

    async def _beat_decay(self) -> None:
        await asyncio.sleep(0.15)
        low = max(1.0, self.sync.brightness * 0.35)
        body = {"dimming": {"brightness": low}, "dynamics": {"duration": 300}}
        await asyncio.gather(
            *(self._bridge("PUT", f"/{t.type}/{t.id}", body) for t in self.sync.targets),
            return_exceptions=True,
        )

    @staticmethod
    def pulse_period(bpm: float, target_count: int) -> float:
        """Seconds between brightness swells, slowed so the bridge is never flooded."""
        period = 60 / bpm
        while period < 0.75 or target_count / period > MAX_PULSE_COMMANDS_PER_SECOND:
            period *= 2
        return period

    async def pulse_once(self) -> float:
        """Send one brightness swell; returns the seconds to wait before the next."""
        sync = self.sync
        if not (self.paired and sync.enabled and sync.pulse and self.bpm and self._playing):
            return 1.0
        if self._beat_active():
            return 1.0
        period = self.pulse_period(self.bpm, len(sync.targets))
        low = max(1.0, sync.brightness * (1 - sync.pulse_depth / 100))
        brightness = float(sync.brightness) if self._pulse_high else low
        self._pulse_high = not self._pulse_high
        body = {
            "dimming": {"brightness": brightness},
            "dynamics": {"duration": int(period * 1000 * 0.9)},
        }
        await asyncio.gather(
            *(self._bridge("PUT", f"/{t.type}/{t.id}", body) for t in sync.targets),
            return_exceptions=True,
        )
        return period

    async def run_pulse(self) -> None:
        while True:
            delay = 1.0
            try:
                delay = await self.pulse_once()
            except asyncio.CancelledError:
                raise
            except UPSTREAM_ERRORS + (HueError,):
                logger.debug("Hue pulse tick failed", exc_info=True)
            except Exception:  # keep the background loop alive; a bug here must still be visible
                logger.exception("Hue pulse tick crashed unexpectedly")
            await asyncio.sleep(delay)

    async def rotate_once(self) -> float:
        """Shift each light to the next palette color with a slow fade; returns the wait."""
        sync = self.sync
        if not (
            self.paired and sync.enabled and sync.rotate and self._playing
            and len(self.last_palette) > 1
        ) or self._beat_active():
            return 1.0
        self._rotation = (self._rotation + 1) % len(self.last_palette)
        await self.apply_palette(self.last_palette, min(sync.rotate_seconds * 1000, 10000))
        return float(sync.rotate_seconds)

    async def run_rotate(self) -> None:
        while True:
            delay = 1.0
            try:
                delay = await self.rotate_once()
            except asyncio.CancelledError:
                raise
            except UPSTREAM_ERRORS + (HueError,):
                logger.debug("Hue rotate tick failed", exc_info=True)
            except Exception:  # keep the background loop alive; a bug here must still be visible
                logger.exception("Hue rotate tick crashed unexpectedly")
            await asyncio.sleep(delay)

    async def run(self) -> None:
        while True:
            try:
                await self.sync_once()
            except asyncio.CancelledError:
                raise
            except UPSTREAM_ERRORS + (HueError,) as exc:
                self.last_error = str(exc)
                logger.debug("Hue sync tick failed: %s", exc)
            except Exception as exc:  # keep the background loop alive; a bug here must still be visible
                self.last_error = str(exc)
                logger.exception("Hue sync tick crashed unexpectedly")
            try:
                await self.check_triggers()
            except asyncio.CancelledError:
                raise
            except UPSTREAM_ERRORS + (HueError,) as exc:
                self.last_error = str(exc)
                logger.debug("Hue trigger tick failed: %s", exc)
            except Exception as exc:  # keep the background loop alive; a bug here must still be visible
                self.last_error = str(exc)
                logger.exception("Hue trigger tick crashed unexpectedly")
            await asyncio.sleep(POLL_SECONDS)

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self.run())
            self._pulse_task = asyncio.create_task(self.run_pulse())
            self._rotate_task = asyncio.create_task(self.run_rotate())

    async def close(self) -> None:
        tasks = [
            task for task in (self._task, self._pulse_task, self._rotate_task) if task is not None
        ]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._task = self._pulse_task = self._rotate_task = None
