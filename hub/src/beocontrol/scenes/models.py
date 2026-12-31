from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class SoundSettings(BaseModel):
    bass: int | None = Field(default=None, ge=-10, le=10)
    treble: int | None = Field(default=None, ge=-10, le=10)
    balance: int | None = Field(default=None, ge=-100, le=100)
    preset: str | None = None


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


class Scene(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    name: str = Field(min_length=1, max_length=100)
    created_at: datetime
    updated_at: datetime
    favorite: bool = False
    hue_scene_id: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9-]+$")
    music: SceneMusic | None = None
    actions: list[SceneAction] = Field(default_factory=list)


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
    status: Literal["ok", "offline", "error"]
    message: str | None = None
