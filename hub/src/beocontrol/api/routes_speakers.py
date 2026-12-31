import logging
from dataclasses import asdict

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..discovery import discover_lan, discover_mdns, discovered_as_dict
from ..errors import UPSTREAM_ERRORS
from ..speakers import MozartSpeaker, PlayTogetherPeer, SpeakerManager
from .auth import create_token_dependency

logger = logging.getLogger(__name__)

PLAY_TOGETHER_LIMIT = 8


class PlayTogetherPeerRequest(BaseModel):
    # Beolink ids look like 2714.1200304.26451293@products.bang-olufsen.com.
    jid: str = Field(pattern=r"^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$", max_length=200)
    name: str | None = Field(default=None, max_length=120)


class PlayTogetherRequest(BaseModel):
    peers: list[PlayTogetherPeerRequest] = Field(max_length=PLAY_TOGETHER_LIMIT)


def create_speaker_routes(manager: SpeakerManager, token: str) -> APIRouter:
    router = APIRouter(prefix="/speakers", tags=["speakers"])
    require_token = create_token_dependency(token)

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

    @router.get("/{speaker_id}/play-together")
    async def get_play_together(speaker_id: str):
        speaker = manager.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            peers = await speaker.beolink_peers()
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not read Beolink peers", exc_info=True)
            raise HTTPException(502, f"Could not read multiroom speakers: {exc}") from exc
        selected = {peer.jid for peer in speaker.play_together}
        found = {peer["jid"] for peer in peers}
        # A chosen peer that is switched off or out of reach stays listed so it can be unticked.
        unreachable = [
            {"jid": peer.jid, "name": peer.name, "host": None, "listening": False}
            for peer in speaker.play_together
            if peer.jid not in found
        ]
        return {
            "speaker_id": speaker_id,
            "peers": [
                {**peer, "selected": peer["jid"] in selected} for peer in [*peers, *unreachable]
            ],
        }

    @router.put("/{speaker_id}/play-together", dependencies=[Depends(require_token)])
    async def set_play_together(speaker_id: str, request: PlayTogetherRequest):
        peers: dict[str, PlayTogetherPeer] = {}
        for peer in request.peers:
            peers.setdefault(peer.jid, PlayTogetherPeer(jid=peer.jid, name=peer.name))
        speaker = manager.set_play_together(speaker_id, list(peers.values()))
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        # Saving while music plays brings the chosen speakers in now, not at the next start.
        speaker.schedule_play_together()
        return {
            "speaker_id": speaker_id,
            "play_together": [asdict(peer) for peer in speaker.play_together],
        }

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
