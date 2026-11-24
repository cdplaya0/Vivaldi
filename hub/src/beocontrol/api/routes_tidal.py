from __future__ import annotations

import asyncio
from collections.abc import Awaitable
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Header, HTTPException, Path, Query
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel, Field, HttpUrl

from ..speakers import SpeakerManager
from ..tidal import TidalService


class TidalTrackSelection(BaseModel):
    id: str = Field(pattern=r"^\d+$")
    title: str = Field(min_length=1, max_length=300)
    artist: str = Field(default="", max_length=300)
    album: str = Field(default="", max_length=300)
    duration_ms: int | None = Field(default=None, ge=0)
    artwork_url: HttpUrl | None = None


class SeekRequest(BaseModel):
    position_ms: int = Field(ge=0)


class PlaylistRequest(BaseModel):
    name: str = Field(min_length=1, max_length=250)
    description: str = Field(default="", max_length=500)


def create_tidal_routes(
    tidal: TidalService,
    speakers: SpeakerManager,
    api_token: str,
) -> APIRouter:
    router = APIRouter(tags=["tidal"])

    def require_token(supplied: str | None) -> None:
        if not api_token or supplied != api_token:
            raise HTTPException(401, "Invalid API token")

    async def account_action(operation: Awaitable[object]) -> object:
        try:
            return await operation
        except PermissionError as exc:
            raise HTTPException(401, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 403:
                raise HTTPException(
                    403,
                    "Tidal account permissions are missing. Reconnect Tidal to grant "
                    "playlist and collection access.",
                ) from exc
            raise HTTPException(
                502, f"Tidal account request failed: {exc}"
            ) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Tidal account request failed: {exc}") from exc

    @router.get("/tidal/status")
    async def get_tidal_status():
        return tidal.status()

    @router.get("/control/validate-token")
    async def validate_control_token(
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        return {"authorized": True}

    @router.get("/tidal/connect")
    async def connect_tidal():
        try:
            url, _ = tidal.authorization_url()
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc
        return RedirectResponse(url)

    @router.get("/tidal/callback", response_class=HTMLResponse)
    async def tidal_callback(
        code: str | None = None,
        state: str | None = None,
        error: str | None = None,
    ):
        if error:
            raise HTTPException(400, f"Tidal authorization failed: {error}")
        if not code or not state:
            raise HTTPException(400, "Tidal authorization response is incomplete")
        try:
            await tidal.complete_authorization(code, state)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, f"Tidal token exchange failed: {exc}") from exc
        return HTMLResponse(
            "<!doctype html><meta charset=utf-8>"
            "<title>Tidal connected</title>"
            "<p>Tidal is connected. You can close this tab and return to Vivaldi.</p>"
            '<p><a href="/">Return to Vivaldi</a></p>'
        )

    @router.get("/tidal/search")
    async def search_tidal_tracks(
        q: Annotated[str, Query(min_length=1, max_length=200)],
        limit: Annotated[int, Query(ge=1, le=50)] = 20,
    ):
        try:
            tracks = await tidal.search_tracks(q, limit)
        except PermissionError as exc:
            raise HTTPException(401, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Tidal search failed: {exc}") from exc
        return {"tracks": tracks}

    @router.get("/tidal/playlists")
    async def get_tidal_playlists():
        return {"playlists": await account_action(tidal.list_playlists())}

    @router.post("/tidal/playlists")
    async def create_tidal_playlist(
        request: PlaylistRequest,
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        playlist = await account_action(
            tidal.create_playlist(request.name, request.description)
        )
        return {"playlist": playlist}

    @router.post("/tidal/playlists/{playlist_id}/tracks")
    async def add_tidal_track_to_playlist(
        playlist_id: Annotated[str, Path(min_length=1, max_length=200)],
        track_id: Annotated[str, Query(pattern=r"^\d+$")],
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        await account_action(tidal.add_track_to_playlist(playlist_id, track_id))
        return {"playlist_id": playlist_id, "track_id": track_id, "status": "added"}

    @router.post("/tidal/favorites/{track_id}")
    async def favorite_tidal_track(
        track_id: Annotated[str, Path(pattern=r"^\d+$")],
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        await account_action(tidal.add_track_to_favorites(track_id))
        return {"track_id": track_id, "status": "favorited"}

    @router.delete("/tidal/favorites/{track_id}")
    async def unfavorite_tidal_track(
        track_id: Annotated[str, Path(pattern=r"^\d+$")],
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        await account_action(tidal.remove_track_from_favorites(track_id))
        return {"track_id": track_id, "status": "removed"}

    @router.get("/speakers/{speaker_id}/tidal")
    async def get_now_playing(speaker_id: str):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            return await speaker.tidal_now_playing()
        except Exception as exc:
            raise HTTPException(502, f"Could not read speaker playback state: {exc}") from exc

    @router.post("/speakers/{speaker_id}/playback/seek")
    async def seek_playback(
        speaker_id: str,
        request: SeekRequest,
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.seek_to_position(request.position_ms)
        except Exception as exc:
            raise HTTPException(502, f"Could not seek playback: {exc}") from exc
        return {"speaker_id": speaker_id, "position_ms": request.position_ms}

    @router.post("/speakers/{speaker_id}/tidal/play")
    async def play_tidal_track(
        speaker_id: str,
        track: TidalTrackSelection,
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.play_tidal_track(track.model_dump(mode="json"))
        except Exception as exc:
            raise HTTPException(502, f"Could not start Tidal track: {exc}") from exc
        initial_position: int | None = None
        for attempt in range(12):
            try:
                state = await speaker.tidal_now_playing()
            except Exception as exc:
                raise HTTPException(502, f"Could not verify Tidal playback: {exc}") from exc
            position = state.get("position_ms")
            if (
                state.get("source_internal_id") == track.id
                and state.get("state") == "started"
                and isinstance(position, int)
            ):
                if initial_position is None or position < initial_position:
                    initial_position = position
                elif position - initial_position >= 500:
                    return {"speaker_id": speaker_id, "track_id": track.id, "status": "playing"}
            if attempt < 11:
                await asyncio.sleep(1)
        raise HTTPException(
            504,
            f"The speaker selected {track.title}, but playback did not advance. "
            "Vivaldi's Tidal login only enables search; confirm Tidal is signed in "
            "on the speaker in the Bang & Olufsen app.",
        )

    @router.post("/speakers/{speaker_id}/playback/{command}")
    async def playback_command(
        speaker_id: str,
        command: Literal["play", "pause", "toggle", "next", "previous", "stop"],
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ):
        require_token(x_beo_token)
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.playback_command(command)
        except Exception as exc:
            raise HTTPException(502, f"Playback command failed: {exc}") from exc
        return {"speaker_id": speaker_id, "command": command}

    return router
