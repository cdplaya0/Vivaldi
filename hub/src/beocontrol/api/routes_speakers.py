from typing import Annotated

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from ..discovery import discover_lan, discover_mdns, discovered_as_dict
from ..speakers import MozartSpeaker, SpeakerManager


def create_speaker_routes(manager: SpeakerManager, token: str) -> APIRouter:
    router = APIRouter(prefix="/speakers", tags=["speakers"])

    class AddSpeakerRequest(BaseModel):
        host: str = Field(min_length=7)
        name: str | None = None

    class RenameSpeakerRequest(BaseModel):
        name: str = Field(min_length=1, max_length=80)

    @router.get("/discover")
    async def discover_speakers(subnet: str | None = None, mdns: bool = True, lan: bool = True):
        found = []
        if mdns:
            found.extend(await discover_mdns())
        if lan:
            subnets = [subnet] if subnet else None
            found.extend(await discover_lan(subnets))

        unique: dict[str, dict[str, object]] = {}
        for item in discovered_as_dict(found):
            unique[str(item["host"])] = item
        return list(unique.values())

    @router.post("/discover/add")
    async def add_discovered_speaker(
        request: AddSpeakerRequest,
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        if not token or x_beo_token != token:
            raise HTTPException(401, "Invalid API token")
        probe = MozartSpeaker("discovery-probe", request.host)
        try:
            status = await probe.refresh()
        finally:
            await probe.client.close_api_client()
        if not status.online:
            raise HTTPException(422, "Host did not respond as a Mozart speaker")
        speaker = manager.add(request.host, request.name)
        speaker.status = status
        speaker.status.speaker_id = speaker.speaker_id
        speaker.status.name = speaker.display_name or request.name or status.name
        return speaker.status

    @router.get("")
    async def list_speakers():
        return await manager.refresh_all()

    @router.get("/{speaker_id}")
    async def get_speaker(speaker_id: str):
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        return await speaker.refresh()

    @router.patch("/{speaker_id}")
    async def rename_speaker(
        speaker_id: str,
        request: RenameSpeakerRequest,
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        if not token or x_beo_token != token:
            raise HTTPException(401, "Invalid API token")
        name = request.name.strip()
        if not name:
            raise HTTPException(422, "Speaker name cannot be blank")
        speaker = manager.rename(speaker_id, name)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        return speaker.status

    @router.post("/{speaker_id}/volume")
    async def set_volume(
        speaker_id: str,
        level: int,
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        if not token or x_beo_token != token:
            raise HTTPException(401, "Invalid API token")
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        if not 0 <= level <= 100:
            raise HTTPException(422, "Volume must be between 0 and 100")
        await speaker.set_volume(level)
        return {"speaker_id": speaker_id, "volume": level}

    @router.post("/{speaker_id}/source")
    async def set_source(
        speaker_id: str,
        source_id: str,
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        if not token or x_beo_token != token:
            raise HTTPException(401, "Invalid API token")
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        await speaker.set_source(source_id)
        return {"speaker_id": speaker_id, "source": source_id}

    return router
