from typing import Annotated

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from ..hue import HueError, HuePairingError, HueService, SyncConfig, TriggerConfig


class PairRequest(BaseModel):
    host: str


def create_hue_routes(hue: HueService, token: str) -> APIRouter:
    router = APIRouter(prefix="/hue", tags=["hue"])

    def require_token(supplied: str | None) -> None:
        if not token or supplied != token:
            raise HTTPException(401, "Invalid API token")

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

    @router.post("/pair")
    async def pair(request: PairRequest, x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        await bridge_call(hue.pair(request.host))
        return {"paired": True, "bridge_host": hue.bridge_host}

    @router.delete("/pair")
    async def unpair(x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        hue.unpair()
        return {"paired": False}

    @router.get("/resources")
    async def resources():
        return await bridge_call(hue.resources())

    @router.put("/sync")
    async def configure_sync(
        config: SyncConfig, x_beo_token: Annotated[str | None, Header()] = None
    ):
        require_token(x_beo_token)
        if not hue.paired:
            raise HTTPException(409, "Connect a Hue Bridge first")
        if config.enabled and (not config.speaker_id or not config.targets):
            raise HTTPException(422, "Choose a speaker and at least one light or room")
        hue.configure_sync(config)
        return hue.sync

    @router.post("/sync/apply")
    async def apply_now(x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        if not hue.paired:
            raise HTTPException(409, "Connect a Hue Bridge first")
        if not hue.sync.speaker_id or not hue.sync.targets:
            raise HTTPException(422, "Choose a speaker and at least one light or room")
        try:
            applied = await bridge_call(hue.sync_once(force=True))
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(502, f"Could not sync lights: {exc}") from exc
        if not applied:
            raise HTTPException(422, "Nothing is playing with album art to sync")
        return {"palette": hue.last_palette, "track": hue.last_track, "error": hue.last_error}

    @router.put("/triggers")
    async def configure_triggers(
        config: TriggerConfig, x_beo_token: Annotated[str | None, Header()] = None
    ):
        require_token(x_beo_token)
        if not hue.paired:
            raise HTTPException(409, "Connect a Hue Bridge first")
        if config.stop_scene_id and not hue.sync.speaker_id:
            raise HTTPException(422, "Save light sync with a speaker first")
        hue.configure_triggers(config)
        return hue.triggers

    @router.post("/beat")
    async def beat(x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        return {"flashed": await hue.beat()}

    @router.post("/scenes/{scene_id}/activate")
    async def activate_scene(scene_id: str, x_beo_token: Annotated[str | None, Header()] = None):
        require_token(x_beo_token)
        await bridge_call(hue.activate_scene(scene_id))
        return {"activated": scene_id}

    return router
