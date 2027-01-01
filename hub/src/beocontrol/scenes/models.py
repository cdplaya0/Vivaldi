from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class SoundSettings(BaseModel):
    bass: int | None = Field(default=None, ge=-10, le=10)
    treble: int | None = Field(default=None, ge=-10, le=10)
    balance: int | None = Field(default=None, ge=-100, le=100)
    preset: str | None = None


# Saved scenes may still carry a grouping; it is kept in the file but nothing applies it.
class Grouping(BaseModel):
    leader_id: str
    member_ids: list[str] = Field(default_factory=list)


class SceneAction(BaseModel):
    speaker_id: str
    volume: int | None = Field(default=None, ge=0, le=100)
    source: str | None = None
    sound: SoundSettings | None = None
    grouping: Grouping | None = None
    fade_seconds: float = Field(default=0, ge=0, le=300)


class SceneMusic(BaseModel):
    speaker_id: str = Field(min_length=1, max_length=100)
    kind: Literal["albums", "playlists"]
    collection_id: str = Field(pattern=r"^[A-Za-z0-9-]{1,64}$")
    title: str = Field(min_length=1, max_length=250)


class SceneSchedule(BaseModel):
    time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    # 0 is Monday, matching datetime.weekday() and the Lights automations.
    days: list[int] = Field(min_length=1, max_length=7)

    @field_validator("days")
    @classmethod
    def _days_are_weekdays(cls, days: list[int]) -> list[int]:
        if any(day < 0 or day > 6 for day in days):
            raise ValueError("Days must be 0 (Monday) to 6 (Sunday)")
        return sorted(set(days))


class Scene(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    name: str = Field(min_length=1, max_length=100)
    created_at: datetime
    updated_at: datetime
    favorite: bool = False
    hue_scene_id: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9-]+$")
    music: SceneMusic | None = None
    actions: list[SceneAction] = Field(default_factory=list)
    schedules: list[SceneSchedule] = Field(default_factory=list, max_length=4)


class SceneFile(BaseModel):
    version: int = 1
    updated_at: datetime
    scenes: list[Scene] = Field(default_factory=list)


class SceneApplyResult(BaseModel):
    speaker_id: str
    status: Literal["ok", "offline", "error"]
    message: str | None = None


class HueSceneApplyResult(BaseModel):
    hue_scene_id: str
    status: Literal["ok", "error"]
    message: str | None = None


class SceneMusicApplyResult(BaseModel):
    music_speaker_id: str
    status: Literal["ok", "offline", "error", "skipped"]
    message: str | None = None
