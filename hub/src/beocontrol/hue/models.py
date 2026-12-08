from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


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
