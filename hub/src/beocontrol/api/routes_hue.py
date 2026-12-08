import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..errors import UPSTREAM_ERRORS
from ..hue import HueError, HuePairingError, HueService, SyncConfig, TriggerConfig


class PairRequest(BaseModel):
    host: str


from .auth import create_token_dependency

logger = logging.getLogger(__name__)


def create_hue_routes(hue: HueService, token: str) -> APIRouter:
    router = APIRouter(prefix="/hue", tags=["hue"])

    require_token = create_token_dependency(token)

    async def bridge_call(operation):
        try:
            return await operation
        except HuePairingError as exc:
            raise HTTPException(409, str(exc)) from exc
        except HueError as exc:
            raise HTTPException(502, str(exc)) from exc

    @router.get("/status")
    async def status():
        return {
            "paired": hue.paired,
            "bridge_host": hue.bridge_host,
            "sync": hue.sync.model_dump(),
            "last_palette": hue.last_palette,
            "last_track": hue.last_track,
            "bpm": hue.bpm,
            "triggers": hue.triggers.model_dump(),
            "last_trigger": hue.last_trigger,
            "last_error": hue.last_error,
        }

    @router.get("/discover")
    async def discover():
        return await bridge_call(hue.discover())

    @router.post("/pair", dependencies=[Depends(require_token)])
    async def pair(
        request: PairRequest,
    ):
        await bridge_call(hue.pair(request.host))
        return {"paired": True, "bridge_host": hue.bridge_host}

    @router.delete("/pair", dependencies=[Depends(require_token)])
    async def unpair():
        hue.unpair()
        return {"paired": False}

    @router.get("/resources")
    async def resources():
        return await bridge_call(hue.resources())

    @router.put("/sync", dependencies=[Depends(require_token)])
    async def configure_sync(
        config: SyncConfig,
    ):
        if not hue.paired:
            raise HTTPException(409, "Connect a Hue Bridge first")
        if config.enabled and (not config.speaker_id or not config.targets):
            raise HTTPException(422, "Choose a speaker and at least one light or room")
        hue.configure_sync(config)
        return hue.sync

    @router.post("/sync/apply", dependencies=[Depends(require_token)])
    async def apply_now():
        if not hue.paired:
            raise HTTPException(409, "Connect a Hue Bridge first")
        if not hue.sync.speaker_id or not hue.sync.targets:
            raise HTTPException(422, "Choose a speaker and at least one light or room")
        try:
            applied = await bridge_call(hue.sync_once(force=True))
        except HTTPException:
            raise
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not sync lights", exc_info=True)
            raise HTTPException(502, f"Could not sync lights: {exc}") from exc
        if not applied:
            raise HTTPException(422, "Nothing is playing with album art to sync")
        return {"palette": hue.last_palette, "track": hue.last_track, "error": hue.last_error}

    @router.put("/triggers", dependencies=[Depends(require_token)])
    async def configure_triggers(
        config: TriggerConfig,
    ):
        if not hue.paired:
            raise HTTPException(409, "Connect a Hue Bridge first")
        if config.stop_scene_id and not hue.sync.speaker_id:
            raise HTTPException(422, "Save light sync with a speaker first")
        hue.configure_triggers(config)
        return hue.triggers

    @router.post("/beat", dependencies=[Depends(require_token)])
    async def beat():
        return {"flashed": await hue.beat()}

    @router.post("/scenes/{scene_id}/activate", dependencies=[Depends(require_token)])
    async def activate_scene(
        scene_id: str,
    ):
        await bridge_call(hue.activate_scene(scene_id))
        return {"activated": scene_id}

    return router
