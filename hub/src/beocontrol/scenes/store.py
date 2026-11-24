from __future__ import annotations

import json
import os
import threading
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path

from .models import Scene, SceneFile


class SceneStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.RLock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self._write(SceneFile(updated_at=datetime.now(UTC)))

    def _read_unlocked(self) -> SceneFile:
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        return SceneFile.model_validate(raw)

    def reload(self) -> SceneFile:
        with self._lock:
            return self._read_unlocked()

    def _write(self, scene_file: SceneFile) -> None:
        with self._lock:
            scene_file.updated_at = datetime.now(UTC)
            temp = self.path.with_suffix(self.path.suffix + ".tmp")
            temp.write_text(
                json.dumps(scene_file.model_dump(mode="json"), indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
            os.replace(temp, self.path)

    def list(self) -> list[Scene]:
        with self._lock:
            return self._read_unlocked().scenes

    def get(self, scene_id: str) -> Scene | None:
        with self._lock:
            return next((scene for scene in self._read_unlocked().scenes if scene.id == scene_id), None)

    def save(self, scene: Scene) -> Scene:
        with self._lock:
            scene_file = self._read_unlocked()
            existing = next((item for item in scene_file.scenes if item.id == scene.id), None)
            scene.updated_at = datetime.now(UTC)
            if existing:
                scene_file.scenes = [scene if item.id == scene.id else item for item in scene_file.scenes]
            else:
                scene_file.scenes.append(scene)
            self._write(scene_file)
            return scene

    def delete(self, scene_id: str) -> bool:
        with self._lock:
            scene_file = self._read_unlocked()
            before = len(scene_file.scenes)
            scene_file.scenes = [scene for scene in scene_file.scenes if scene.id != scene_id]
            if len(scene_file.scenes) == before:
                return False
            self._write(scene_file)
            return True

    def replace_scenes(self, scenes: Iterable[Scene]) -> SceneFile:
        with self._lock:
            scene_file = SceneFile(updated_at=datetime.now(UTC), scenes=list(scenes))
            self._write(scene_file)
            return scene_file
