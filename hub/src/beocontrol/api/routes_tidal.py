from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel, Field, HttpUrl, StrictBool, model_validator

from ..errors import UPSTREAM_ERRORS
from ..speakers import SpeakerManager, SpeakerQueueItem, playback_artwork_url
from ..tidal import TidalService

logger = logging.getLogger(__name__)


class TidalTrackSelection(BaseModel):
    id: str = Field(pattern=r"^\d+$")
    title: str = Field(min_length=1, max_length=300)
    artist: str = Field(default="", max_length=300)
    album: str = Field(default="", max_length=300)
    duration_ms: int | None = Field(default=None, ge=0)
    artwork_url: HttpUrl | None = None


class SeekRequest(BaseModel):
    position_ms: int = Field(ge=0)


class RepeatRequest(BaseModel):
    enabled: StrictBool


class QueueSettingsRequest(BaseModel):
    repeat: Literal["none", "all", "track"] | None = None
    shuffle: StrictBool | None = None

    @model_validator(mode="after")
    def require_setting(self) -> QueueSettingsRequest:
        if self.repeat is None and self.shuffle is None:
            raise ValueError("Provide a repeat or shuffle setting")
        return self


class QueueTrackRequest(BaseModel):
    id: str = Field(pattern=r"^\d+$")


# One rebuild keeps the playing song plus at most 99 upcoming songs.
QUEUE_KEEP_LIMIT = 100


class RebuildQueueRequest(BaseModel):
    track_ids: list[Annotated[str, Field(pattern=r"^\d+$")]] = Field(
        min_length=1, max_length=QUEUE_KEEP_LIMIT
    )
    resume: bool = False


class QueuePlaylistRequest(BaseModel):
    name: str = Field(min_length=1, max_length=250)


class PlaylistRequest(BaseModel):
    name: str = Field(min_length=1, max_length=250)
    description: str = Field(default="", max_length=500)


from .auth import create_token_dependency


def create_tidal_routes(
    tidal: TidalService,
    speakers: SpeakerManager,
    api_token: str,
) -> APIRouter:
    router = APIRouter(tags=["tidal"])

    require_token = create_token_dependency(api_token)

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
            raise HTTPException(502, f"Tidal account request failed: {exc}") from exc
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Tidal account request failed: {exc}") from exc

    @router.get("/tidal/status")
    async def get_tidal_status():
        return tidal.status()

    @router.get("/control/validate-token", dependencies=[Depends(require_token)])
    async def validate_control_token():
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
        except UPSTREAM_ERRORS as exc:
            logger.warning("Tidal token exchange failed", exc_info=True)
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
        kind: Literal["tracks", "albums", "playlists", "artists"] = "tracks",
    ):
        try:
            if kind == "tracks":
                return {"tracks": await tidal.search_tracks(q, limit)}
            return {kind: await tidal.search_collections(q, kind, limit)}
        except PermissionError as exc:
            raise HTTPException(401, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Tidal search failed: {exc}") from exc

    @router.post(
        "/speakers/{speaker_id}/tidal/{kind}/{collection_id}/{mode}",
        dependencies=[Depends(require_token)],
    )
    async def play_tidal_collection(
        speaker_id: str,
        kind: Literal["albums", "playlists"],
        collection_id: Annotated[str, Path(pattern=r"^[A-Za-z0-9-]{1,64}$")],
        mode: Literal["play", "queue"],
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            track_ids = await tidal.collection_track_ids(kind, collection_id)
        except PermissionError as exc:
            raise HTTPException(401, str(exc)) from exc
        except (RuntimeError, httpx.HTTPError) as exc:
            raise HTTPException(502, f"Could not load Tidal tracks: {exc}") from exc
        if not track_ids:
            raise HTTPException(404, "No playable tracks found")
        try:
            queued = track_ids
            if mode == "play":
                await speaker.play_tidal_track({"id": track_ids[0]})
                queued = track_ids[1:]
            for track_id in queued:
                await speaker.enqueue_tidal_track(track_id)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not start Tidal %s", kind[:-1], exc_info=True)
            raise HTTPException(502, f"Could not start Tidal {kind[:-1]}: {exc}") from exc
        return {"speaker_id": speaker_id, "tracks": len(track_ids), "mode": mode}

    @router.get("/tidal/{kind}/{collection_id}/tracks")
    async def get_collection_tracks(
        kind: Literal["albums", "playlists"],
        collection_id: Annotated[str, Path(pattern=r"^[A-Za-z0-9-]{1,64}$")],
    ):
        try:
            return {"tracks": await tidal.collection_tracks(kind, collection_id)}
        except PermissionError as exc:
            raise HTTPException(401, str(exc)) from exc
        except (RuntimeError, httpx.HTTPError) as exc:
            raise HTTPException(502, f"Could not load Tidal tracks: {exc}") from exc

    @router.get("/tidal/artists/{artist_id}/albums")
    async def get_artist_albums(artist_id: Annotated[str, Path(pattern=r"^\d{1,20}$")]):
        try:
            return {"albums": await tidal.artist_albums(artist_id)}
        except PermissionError as exc:
            raise HTTPException(401, str(exc)) from exc
        except (RuntimeError, httpx.HTTPError) as exc:
            raise HTTPException(502, f"Could not load Tidal albums: {exc}") from exc

    @router.get("/tidal/tracks/{track_id}/details")
    async def get_track_details(track_id: Annotated[str, Path(pattern=r"^\d+$")]):
        try:
            return await tidal.track_details(track_id)
        except PermissionError as exc:
            raise HTTPException(401, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc
        except (TypeError, ValueError, httpx.HTTPError) as exc:
            raise HTTPException(502, f"Could not load Tidal track details: {exc}") from exc

    @router.get("/tidal/playlists")
    async def get_tidal_playlists():
        return {"playlists": await account_action(tidal.list_playlists())}

    @router.get("/tidal/library/{kind}")
    async def get_tidal_library(
        kind: Literal["albums", "artists", "playlists"],
        cursor: Annotated[str | None, Query(min_length=1, max_length=4096)] = None,
    ):
        return await account_action(tidal.library_page(kind, cursor))

    @router.post("/tidal/playlists", dependencies=[Depends(require_token)])
    async def create_tidal_playlist(
        request: PlaylistRequest,
    ):
        playlist = await account_action(tidal.create_playlist(request.name, request.description))
        return {"playlist": playlist}

    @router.post("/tidal/playlists/{playlist_id}/tracks", dependencies=[Depends(require_token)])
    async def add_tidal_track_to_playlist(
        playlist_id: Annotated[str, Path(min_length=1, max_length=200)],
        track_id: Annotated[str, Query(pattern=r"^\d+$")],
    ):
        await account_action(tidal.add_track_to_playlist(playlist_id, track_id))
        return {"playlist_id": playlist_id, "track_id": track_id, "status": "added"}

    @router.post("/tidal/favorites/{track_id}", dependencies=[Depends(require_token)])
    async def favorite_tidal_track(
        track_id: Annotated[str, Path(pattern=r"^\d+$")],
    ):
        await account_action(tidal.add_track_to_favorites(track_id))
        return {"track_id": track_id, "status": "favorited"}

    @router.delete("/tidal/favorites/{track_id}", dependencies=[Depends(require_token)])
    async def unfavorite_tidal_track(
        track_id: Annotated[str, Path(pattern=r"^\d+$")],
    ):
        await account_action(tidal.remove_track_from_favorites(track_id))
        return {"track_id": track_id, "status": "removed"}

    @router.get("/speakers/{speaker_id}/tidal")
    async def get_now_playing(speaker_id: str):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            return await speaker.tidal_now_playing()
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not read speaker playback state", exc_info=True)
            raise HTTPException(502, f"Could not read speaker playback state: {exc}") from exc

    @router.get("/speakers/{speaker_id}/playback/queue/context")
    async def get_queue_context(speaker_id: str):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            (items, metadata, truncated), settings = await asyncio.gather(
                speaker.get_queue_snapshot(), speaker.get_queue_settings()
            )
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not read speaker queue", exc_info=True)
            raise HTTPException(502, f"Could not read speaker queue: {exc}") from exc
        current_id = str(metadata.queue_id) if metadata and metadata.queue_id else None
        index = next(
            (position for position, item in enumerate(items) if item.queue_id == current_id),
            None,
        )
        if index is None and metadata and metadata.source_internal_id:
            # The speaker sometimes omits the queue id; fall back to an unambiguous track match.
            matches = [
                position
                for position, item in enumerate(items)
                if item.source_internal_id == str(metadata.source_internal_id)
            ]
            if len(matches) == 1:
                index = matches[0]
        previous = items[index - 1] if index is not None and index > 0 else None
        next_item = items[index + 1] if index is not None and index + 1 < len(items) else None
        if index is not None and settings.repeat == "all" and not truncated and items:
            previous = previous or items[-1]
            next_item = next_item or items[0]
        wraps = settings.repeat == "all" and not truncated and bool(items)

        def far_item(offset: int) -> SpeakerQueueItem | None:
            if index is None:
                return None
            position = index + offset
            if 0 <= position < len(items):
                return items[position]
            if wraps and position % len(items) != index:
                return items[position % len(items)]
            return None

        before_previous = far_item(-2) if previous is not None else None
        after_next = far_item(2) if next_item is not None else None
        neighbors = [
            item for item in (before_previous, previous, next_item, after_next) if item is not None
        ]
        track_ids = [
            item.source_internal_id
            for item in neighbors
            if item.source.lower() == "tidal"
            and item.source_internal_id is not None
            and item.source_internal_id.isdigit()
        ]
        try:
            tracks = await tidal.tracks_by_ids(track_ids)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not load neighboring track details", exc_info=True)
            raise HTTPException(502, f"Could not load neighboring track details: {exc}") from exc

        def neighbor_track(item: SpeakerQueueItem | None) -> dict[str, object] | None:
            if item is None:
                return None
            track = (
                tracks.get(item.source_internal_id or "")
                if item.source.lower() == "tidal"
                else None
            )
            return track or {
                "title": "Track details unavailable",
                "artist": item.source,
                "album": "",
                "artwork_url": None,
            }

        current = None
        if metadata and metadata.title:
            current = {
                "title": metadata.title,
                "artist": metadata.artist_name,
                "album": metadata.album_name,
                "source_internal_id": metadata.source_internal_id,
                "artwork_url": playback_artwork_url(metadata),
            }
        return {
            "speaker_id": speaker_id,
            "previous": neighbor_track(previous),
            "before_previous": neighbor_track(before_previous),
            "current": current,
            "next": neighbor_track(next_item),
            "after_next": neighbor_track(after_next),
            "queue_id": current_id,
            "position_known": index is not None,
            "truncated": truncated,
            "shuffle": settings.shuffle,
            "repeat": settings.repeat,
        }

    @router.get("/speakers/{speaker_id}/playback/queue")
    async def get_queue(speaker_id: str):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            (items, current_id, truncated), settings = await asyncio.gather(
                speaker.get_play_queue(), speaker.get_queue_settings()
            )
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not read speaker queue", exc_info=True)
            raise HTTPException(502, f"Could not read speaker queue: {exc}") from exc
        current_index = next(
            (index for index, item in enumerate(items) if item.queue_id == current_id),
            None,
        )
        upcoming = items[current_index + 1 :] if current_index is not None else items
        shown = upcoming[: QUEUE_KEEP_LIMIT - 1]
        track_ids = [
            item.source_internal_id
            for item in shown
            if item.source.lower() == "tidal"
            and item.source_internal_id is not None
            and item.source_internal_id.isdigit()
        ]
        try:
            tracks = await tidal.tracks_by_ids(track_ids)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not load queue track details", exc_info=True)
            raise HTTPException(502, f"Could not load queue track details: {exc}") from exc
        return {
            "speaker_id": speaker_id,
            "current_found": current_index is not None,
            "current_track_id": (
                items[current_index].source_internal_id if current_index is not None else None
            ),
            "editable": (
                current_index is not None
                and all(
                    item.source.lower() == "tidal" and (item.source_internal_id or "").isdigit()
                    for item in [items[current_index], *shown]
                )
            ),
            "current_queue_id": current_id if current_index is not None else None,
            "upcoming_total": len(upcoming),
            "keep_limit": QUEUE_KEEP_LIMIT,
            "truncated": truncated or len(upcoming) > len(shown),
            "items": [
                {
                    "queue_id": item.queue_id,
                    "source": item.source,
                    "source_internal_id": item.source_internal_id,
                    "track": (
                        tracks.get(item.source_internal_id or "")
                        if item.source.lower() == "tidal"
                        else None
                    ),
                }
                for item in shown
            ],
            "repeat": settings.repeat,
            "shuffle": settings.shuffle,
        }

    @router.post(
        "/speakers/{speaker_id}/playback/queue/playlist", dependencies=[Depends(require_token)]
    )
    async def save_queue_as_playlist(speaker_id: str, request: QueuePlaylistRequest):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            items, current_id, truncated = await speaker.get_play_queue()
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not read speaker queue", exc_info=True)
            raise HTTPException(502, f"Could not read speaker queue: {exc}") from exc
        current_index = next(
            (index for index, item in enumerate(items) if item.queue_id == current_id), None
        )
        if current_index is None:
            raise HTTPException(422, "The playing song could not be found in the speaker queue")
        wanted = items[current_index:]
        track_ids = [
            item.source_internal_id
            for item in wanted
            if item.source.lower() == "tidal" and (item.source_internal_id or "").isdigit()
        ]
        if not track_ids:
            raise HTTPException(422, "Up Next has no Tidal songs to save")
        result = await account_action(tidal.save_tracks_as_playlist(request.name, track_ids))
        return {
            **result,
            "skipped": len(wanted) - len(track_ids),
            "truncated": truncated,
        }

    @router.put(
        "/speakers/{speaker_id}/playback/queue/settings", dependencies=[Depends(require_token)]
    )
    async def update_queue_settings(
        speaker_id: str,
        request: QueueSettingsRequest,
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            settings = await speaker.set_queue_settings(
                repeat=request.repeat, shuffle=request.shuffle
            )
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not change queue settings", exc_info=True)
            raise HTTPException(502, f"Could not change queue settings: {exc}") from exc
        return {"speaker_id": speaker_id, "repeat": settings.repeat, "shuffle": settings.shuffle}

    @router.put("/speakers/{speaker_id}/playback/queue", dependencies=[Depends(require_token)])
    async def rebuild_queue(
        speaker_id: str,
        request: RebuildQueueRequest,
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.rebuild_tidal_queue(request.track_ids, request.resume)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not rebuild speaker queue", exc_info=True)
            raise HTTPException(502, f"Could not rebuild speaker queue: {exc}") from exc
        return {"speaker_id": speaker_id, "tracks": len(request.track_ids)}

    @router.post(
        "/speakers/{speaker_id}/playback/queue/tracks", dependencies=[Depends(require_token)]
    )
    async def enqueue_track(
        speaker_id: str,
        track: QueueTrackRequest,
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.enqueue_tidal_track(track.id)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not add track to speaker queue", exc_info=True)
            raise HTTPException(502, f"Could not add track to speaker queue: {exc}") from exc
        return {"speaker_id": speaker_id, "track_id": track.id, "status": "queued"}

    @router.get("/speakers/{speaker_id}/playback/repeat")
    async def get_repeat(speaker_id: str):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            return {"speaker_id": speaker_id, "repeat": await speaker.get_repeat_mode()}
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not read repeat setting", exc_info=True)
            raise HTTPException(502, f"Could not read repeat setting: {exc}") from exc

    @router.put("/speakers/{speaker_id}/playback/repeat", dependencies=[Depends(require_token)])
    async def set_repeat(
        speaker_id: str,
        request: RepeatRequest,
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            mode = await speaker.set_repeat_one(request.enabled)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not change repeat setting", exc_info=True)
            raise HTTPException(502, f"Could not change repeat setting: {exc}") from exc
        return {"speaker_id": speaker_id, "repeat": mode}

    @router.post("/speakers/{speaker_id}/playback/seek", dependencies=[Depends(require_token)])
    async def seek_playback(
        speaker_id: str,
        request: SeekRequest,
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.seek_to_position(request.position_ms)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not seek playback", exc_info=True)
            raise HTTPException(502, f"Could not seek playback: {exc}") from exc
        return {"speaker_id": speaker_id, "position_ms": request.position_ms}

    @router.post("/speakers/{speaker_id}/tidal/play", dependencies=[Depends(require_token)])
    async def play_tidal_track(
        speaker_id: str,
        track: TidalTrackSelection,
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.play_tidal_track(track.model_dump(mode="json"))
        except UPSTREAM_ERRORS as exc:
            logger.warning("Could not start Tidal track", exc_info=True)
            raise HTTPException(502, f"Could not start Tidal track: {exc}") from exc
        initial_position: int | None = None
        for attempt in range(12):
            try:
                state = await speaker.tidal_now_playing()
            except UPSTREAM_ERRORS as exc:
                logger.warning("Could not verify Tidal playback", exc_info=True)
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

    @router.post("/speakers/{speaker_id}/playback/{command}", dependencies=[Depends(require_token)])
    async def playback_command(
        speaker_id: str,
        command: Literal["play", "pause", "toggle", "next", "previous", "stop"],
    ):
        speaker = speakers.get(speaker_id)
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        try:
            await speaker.playback_command(command)
        except UPSTREAM_ERRORS as exc:
            logger.warning("Playback command failed", exc_info=True)
            raise HTTPException(502, f"Playback command failed: {exc}") from exc
        return {"speaker_id": speaker_id, "command": command}

    return router
