import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..discovery import discover_lan, discover_mdns, discovered_as_dict
from ..groups import GroupKind
from ..speakers import MozartSpeaker, SpeakerManager
from .auth import create_token_dependency

logger = logging.getLogger(__name__)


def create_speaker_routes(manager: SpeakerManager, token: str) -> APIRouter:
    router = APIRouter(prefix="/speakers", tags=["speakers"])
    require_token = create_token_dependency(token)

    class AddSpeakerRequest(BaseModel):
        host: str = Field(min_length=7)
        name: str | None = None

    class RenameSpeakerRequest(BaseModel):
        name: str = Field(min_length=1, max_length=80)

    class CreateGroupRequest(BaseModel):
        kind: GroupKind
        # The first speaker leads.
        speaker_ids: list[str] = Field(min_length=2, max_length=8)
        name: str | None = Field(default=None, max_length=80)

    class UpdateGroupRequest(BaseModel):
        speaker_ids: list[str] = Field(min_length=2, max_length=8)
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

    @router.post("/discover/add", dependencies=[Depends(require_token)])
    async def add_discovered_speaker(
        request: AddSpeakerRequest,
    ):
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

    @router.post("/groups", dependencies=[Depends(require_token)])
    async def create_group(request: CreateGroupRequest):
        try:
            group = manager.create_group(request.speaker_ids, request.kind, request.name)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return await group.refresh()

    @router.put("/groups/{group_id}", dependencies=[Depends(require_token)])
    async def update_group(group_id: str, request: UpdateGroupRequest):
        try:
            group = manager.update_group(group_id, request.speaker_ids, request.name)
        except KeyError as exc:
            raise HTTPException(404, "Group not found") from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return await group.refresh()

    @router.delete("/groups/{group_id}", dependencies=[Depends(require_token)])
    async def split_group(group_id: str):
        if manager.split_group(group_id) is None:
            raise HTTPException(404, "Group not found")
        return {"split": group_id}

    @router.get("/{speaker_id}")
    async def get_speaker(speaker_id: str):
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        return await speaker.refresh()

    @router.patch("/{speaker_id}", dependencies=[Depends(require_token)])
    async def rename_speaker(
        speaker_id: str,
        request: RenameSpeakerRequest,
    ):
        name = request.name.strip()
        if not name:
            raise HTTPException(422, "Speaker name cannot be blank")
        speaker = manager.rename(speaker_id, name)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        return speaker.status

    @router.delete("/{speaker_id}", dependencies=[Depends(require_token)])
    async def remove_speaker(speaker_id: str):
        speaker = manager.remove(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        await speaker.client.close_api_client()
        return {"removed": speaker_id}

    @router.post("/{speaker_id}/volume", dependencies=[Depends(require_token)])
    async def set_volume(
        speaker_id: str,
        level: int,
    ):
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        if not 0 <= level <= 100:
            raise HTTPException(422, "Volume must be between 0 and 100")
        await speaker.set_volume(level)
        return {"speaker_id": speaker_id, "volume": level}

    @router.post("/{speaker_id}/leave", dependencies=[Depends(require_token)])
    async def leave_group(speaker_id: str):
        speaker = manager.speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        await speaker.leave_group()
        return {"speaker_id": speaker_id, "left": True}

    @router.post("/{speaker_id}/source", dependencies=[Depends(require_token)])
    async def set_source(
        speaker_id: str,
        source_id: str,
    ):
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        await speaker.set_source(source_id)
        return {"speaker_id": speaker_id, "source": source_id}

    return router
