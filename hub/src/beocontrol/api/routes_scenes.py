import re
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException

from ..scenes.apply import apply_scene
from ..scenes.models import Scene
from ..scenes.store import SceneStore
from ..speakers import SpeakerManager


def create_scene_routes(store: SceneStore, manager: SpeakerManager, token: str) -> APIRouter:
    router = APIRouter(prefix="/scenes", tags=["scenes"])

    def require_token(x_beo_token: Annotated[str | None, Header()] = None) -> None:
        if not token or x_beo_token != token:
            raise HTTPException(401, "Invalid API token")

    @router.get("")
    async def list_scenes():
        return store.list()

    @router.post("")
    async def create_scene(scene: Scene, x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        if store.get(scene.id):
            raise HTTPException(409, "Scene already exists")
        return store.save(scene)

    @router.put("/{scene_id}")
    async def update_scene(scene_id: str, scene: Scene, x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        if scene.id != scene_id:
            raise HTTPException(422, "Scene id in path and body must match")
        if not store.get(scene_id):
            raise HTTPException(404, "Scene not found")
        return store.save(scene)

    @router.delete("/{scene_id}")
    async def delete_scene(scene_id: str, x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        if not store.delete(scene_id):
            raise HTTPException(404, "Scene not found")
        return {"deleted": scene_id}

    @router.post("/{scene_id}/apply")
    async def apply_saved_scene(scene_id: str, x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        scene = store.get(scene_id)
        if scene is None:
            raise HTTPException(404, "Scene not found")
        return await apply_scene(
            scene,
            manager.get,
            manager.apply_grouping,
        )

    @router.post("/capture")
    async def capture_scene(
        name: str,
        speaker_id: str,
        x_beo_token: Annotated[str | None, Header()] = None,
    ):
        require_token(x_beo_token)
        name = name.strip()
        if not name or len(name) > 100:
            raise HTTPException(422, "Scene name must contain 1 to 100 characters")
        scene_id = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
        if not scene_id:
            raise HTTPException(422, "Scene name must contain a letter or number")
        if store.get(scene_id):
            raise HTTPException(409, "Scene already exists")
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        status = await speaker.refresh()
        if not status.online:
            raise HTTPException(503, "Speaker is offline")
        if status.volume is None and status.source is None:
            raise HTTPException(422, "Speaker has no available settings to capture")
        now = datetime.now(UTC)
        scene = Scene(
            id=scene_id,
            name=name,
            created_at=now,
            updated_at=now,
            actions=[{"speaker_id": speaker_id, "volume": status.volume, "source": status.source}],
        )
        return store.save(scene)

    return router
