import re
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StrictBool

from ..hue import HueService
from ..scenes.apply import run_scene
from ..scenes.models import Scene
from ..scenes.schedule import SceneScheduler
from ..scenes.store import SceneStore
from ..speakers import SpeakerManager
from ..tidal import TidalService
from .auth import create_token_dependency


class SceneFavoriteRequest(BaseModel):
    favorite: StrictBool



def create_scene_routes(
    store: SceneStore, manager: SpeakerManager, token: str, hue: HueService,
    tidal: TidalService,
    scheduler: SceneScheduler | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/scenes", tags=["scenes"])

    require_token = create_token_dependency(token)

    @router.get("")
    async def list_scenes():
        return store.list()

    @router.get("/scheduled-runs")
    async def scheduled_runs():
        return scheduler.last_runs() if scheduler else {}

    @router.post("", dependencies=[Depends(require_token)])
    async def create_scene(
        scene: Scene,
    ):
        if store.get(scene.id):
            raise HTTPException(409, "Scene already exists")
        return store.save(scene)

    @router.put("/{scene_id}", dependencies=[Depends(require_token)])
    async def update_scene(
        scene_id: str,
        scene: Scene,
    ):
        if scene.id != scene_id:
            raise HTTPException(422, "Scene id in path and body must match")
        if not store.get(scene_id):
            raise HTTPException(404, "Scene not found")
        return store.save(scene)

    @router.delete("/{scene_id}", dependencies=[Depends(require_token)])
    async def delete_scene(
        scene_id: str,
    ):
        if not store.delete(scene_id):
            raise HTTPException(404, "Scene not found")
        return {"deleted": scene_id}

    @router.post("/{scene_id}/apply", dependencies=[Depends(require_token)])
    async def apply_saved_scene(
        scene_id: str,
    ):
        scene = store.get(scene_id)
        if scene is None:
            raise HTTPException(404, "Scene not found")
        return await run_scene(scene, manager.resolve, manager.apply_grouping, hue, tidal)

    @router.put("/{scene_id}/favorite", dependencies=[Depends(require_token)])
    async def favorite_scene(
        scene_id: str,
        request: SceneFavoriteRequest,
    ):
        scene = store.get(scene_id)
        if scene is None:
            raise HTTPException(404, "Scene not found")
        scene.favorite = request.favorite
        return store.save(scene)

    @router.post("/capture", dependencies=[Depends(require_token)])
    async def capture_scene(
        name: str,
        speaker_id: str,
    ):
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
