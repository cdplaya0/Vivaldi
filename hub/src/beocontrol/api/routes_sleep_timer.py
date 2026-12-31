from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..sleep_timer import SleepTimer
from ..speakers import SpeakerManager
from .auth import create_token_dependency


class SleepTimerRequest(BaseModel):
    minutes: int = Field(ge=1, le=240)


def create_sleep_timer_routes(
    timers: SleepTimer, speakers: SpeakerManager, token: str
) -> APIRouter:
    router = APIRouter(prefix="/speakers/{speaker_id}/sleep-timer", tags=["sleep timer"])

    require_token = create_token_dependency(token)

    def require_speaker(speaker_id: str):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        return speaker

    @router.get("")
    async def get_timer(speaker_id: str):
        require_speaker(speaker_id)
        return timers.states.get(speaker_id)

    @router.put("", dependencies=[Depends(require_token)])
    async def start_timer(speaker_id: str, request: SleepTimerRequest):
        speaker = require_speaker(speaker_id)
        try:
            return await timers.start(speaker, request.minutes * 60)
        except ValueError as exc:
            raise HTTPException(503, str(exc)) from exc

    @router.delete("", dependencies=[Depends(require_token)])
    async def cancel_timer(speaker_id: str):
        require_speaker(speaker_id)
        return await timers.cancel(speaker_id)

    return router
