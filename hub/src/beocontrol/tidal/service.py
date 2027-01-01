from __future__ import annotations

import base64
import hashlib
import json
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode, urlsplit

import httpx

from .normalize import (
    _records,
    normalize_collection_results,
    normalize_playlists,
    normalize_search_results,
    normalize_track_details,
)

TIDAL_AUTH_URL = "https://login.tidal.com/authorize"
TIDAL_TOKEN_URL = "https://auth.tidal.com/v1/oauth2/token"
TIDAL_API_URL = "https://openapi.tidal.com/v2"
TIDAL_SCOPES = (
    "search.read",
    "collection.read",
    "collection.write",
    "playlists.read",
    "playlists.write",
)
# Tidal's v2 playlist items call is documented for 20 per request in the sources
# we found; larger batches are not relied on.
PLAYLIST_ADD_BATCH = 20
CALLBACK_URI = "http://localhost:8000/tidal/callback"


@dataclass(frozen=True)
class PendingAuthorization:
    verifier: str
    created_at: float


class TidalService:
    def __init__(
        self,
        client_id: str,
        country_code: str,
        token_file: Path,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.client_id = client_id.strip()
        self.country_code = country_code.upper()
        self.token_file = token_file
        self.http_client = http_client or httpx.AsyncClient(timeout=15)
        self._owns_client = http_client is None
        self._pending: dict[str, PendingAuthorization] = {}

    @property
    def configured(self) -> bool:
        return bool(self.client_id)

    async def close(self) -> None:
        if self._owns_client:
            await self.http_client.aclose()

    def _require_configured(self) -> None:
        if not self.configured:
            raise RuntimeError(
                "Set BEO_TIDAL_CLIENT_ID in hub/.env to a Tidal API client "
                "registered with redirect URI http://localhost:8000/tidal/callback"
            )

    def authorization_url(self) -> tuple[str, str]:
        self._require_configured()
        verifier = secrets.token_urlsafe(64)
        challenge = base64.urlsafe_b64encode(
            hashlib.sha256(verifier.encode("ascii")).digest()
        ).decode("ascii").rstrip("=")
        state = secrets.token_urlsafe(32)
        self._pending[state] = PendingAuthorization(verifier, time.time())
        query = urlencode(
            {
                "client_id": self.client_id,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "redirect_uri": CALLBACK_URI,
                "response_type": "code",
                "scope": " ".join(TIDAL_SCOPES),
                "state": state,
            }
        )
        return f"{TIDAL_AUTH_URL}?{query}", state

    async def complete_authorization(self, code: str, state: str) -> None:
        self._require_configured()
        pending = self._pending.pop(state, None)
        if pending is None or time.time() - pending.created_at > 600:
            raise ValueError("Tidal authorization state is invalid or expired")
        response = await self.http_client.post(
            TIDAL_TOKEN_URL,
            data={
                "client_id": self.client_id,
                "code": code,
                "code_verifier": pending.verifier,
                "grant_type": "authorization_code",
                "redirect_uri": CALLBACK_URI,
                "scope": " ".join(TIDAL_SCOPES),
            },
        )
        response.raise_for_status()
        self._save_token(response.json(), TIDAL_SCOPES)

    def _read_token(self) -> dict[str, object] | None:
        if not self.token_file.exists():
            return None
        value = json.loads(self.token_file.read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            raise TypeError("Tidal token file must contain a JSON object")
        return value

    def _save_token(
        self,
        payload: dict[str, object],
        granted_scopes: tuple[str, ...] | None = None,
    ) -> None:
        self.token_file.parent.mkdir(parents=True, exist_ok=True)
        token = {
            **payload,
            "expires_at": time.time() + int(payload.get("expires_in", 3600)),
        }
        response_scopes = payload.get("scope")
        if isinstance(response_scopes, str):
            token["granted_scopes"] = response_scopes.split()
        elif granted_scopes is not None:
            token["granted_scopes"] = list(granted_scopes)
        temp = self.token_file.with_suffix(".tmp")
        temp.write_text(json.dumps(token), encoding="utf-8")
        temp.replace(self.token_file)

    async def access_token(self) -> str:
        self._require_configured()
        token = self._read_token()
        if token is None:
            raise PermissionError("Connect your Tidal account first")
        if float(token.get("expires_at", 0)) <= time.time() + 60:
            refresh_token = token.get("refresh_token")
            if not isinstance(refresh_token, str) or not refresh_token:
                raise PermissionError("Tidal authorization expired; connect your account again")
            response = await self.http_client.post(
                TIDAL_TOKEN_URL,
                data={
                    "client_id": self.client_id,
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                    "scope": " ".join(TIDAL_SCOPES),
                },
            )
            response.raise_for_status()
            refreshed = response.json()
            if not refreshed.get("refresh_token"):
                refreshed["refresh_token"] = refresh_token
            granted_scopes = token.get("granted_scopes")
            self._save_token(
                refreshed,
                tuple(granted_scopes)
                if isinstance(granted_scopes, list)
                and all(isinstance(scope, str) for scope in granted_scopes)
                else None,
            )
            token = self._read_token()
        access_token = token.get("access_token") if token else None
        if not isinstance(access_token, str) or not access_token:
            raise PermissionError("Tidal authorization is missing an access token")
        return access_token

    def status(self) -> dict[str, bool]:
        token = self._read_token()
        granted_scopes = token.get("granted_scopes") if token else None
        if not isinstance(granted_scopes, list) and token:
            granted_scopes = str(token.get("scope", "")).split()
        if not isinstance(granted_scopes, list):
            granted_scopes = []
        scopes = {scope for scope in granted_scopes if isinstance(scope, str)}
        account_actions_enabled = set(TIDAL_SCOPES[1:]).issubset(scopes)
        return {
            "configured": self.configured,
            "connected": token is not None,
            "account_actions_enabled": account_actions_enabled,
        }

    async def search_tracks(self, query: str, limit: int = 20) -> list[dict[str, object]]:
        query = query.strip()
        if not query:
            return []
        if len(query) > 200:
            raise ValueError("Search query must be 200 characters or fewer")
        access_token = await self.access_token()
        response = await self.http_client.get(
            f"{TIDAL_API_URL}/searchResults",
            params={
                "countryCode": self.country_code,
                "filter[query]": query,
                "include": "tracks.artists,tracks.albums,tracks.albums.coverArt",
                "limit": limit,
            },
            headers={
                "Authorization": f"Bearer {access_token}",
            },
        )
        response.raise_for_status()
        return normalize_search_results(response.json(), limit)

    async def search_collections(
        self, query: str, kind: str, limit: int = 20
    ) -> list[dict[str, object]]:
        query = query.strip()
        if not query:
            return []
        if len(query) > 200:
            raise ValueError("Search query must be 200 characters or fewer")
        include = {
            "albums": "albums,albums.coverArt,albums.artists",
            "playlists": "playlists,playlists.coverArt",
            "artists": "artists,artists.profileArt",
        }[kind]
        access_token = await self.access_token()
        response = await self.http_client.get(
            f"{TIDAL_API_URL}/searchResults",
            params={
                "countryCode": self.country_code,
                "filter[query]": query,
                "include": include,
                "limit": limit,
            },
            headers={"Authorization": f"Bearer {access_token}"},
        )
        response.raise_for_status()
        return normalize_collection_results(response.json(), kind, limit)

    async def collection_track_ids(self, kind: str, collection_id: str, limit: int = 100) -> list[str]:
        payload = await self._account_request(
            "GET",
            f"/{kind}/{collection_id}/relationships/items",
            params={"countryCode": self.country_code},
        )
        return [
            str(item["id"])
            for item in _records(payload.get("data"))
            if item.get("type") == "tracks" and item.get("id")
        ][:limit]

    async def collection_tracks(self, kind: str, collection_id: str) -> list[dict[str, object]]:
        ids = await self.collection_track_ids(kind, collection_id)
        details = await self.tracks_by_ids(ids)
        return [details[track_id] for track_id in ids if track_id in details]

    async def artist_albums(self, artist_id: str, limit: int = 50) -> list[dict[str, object]]:
        payload = await self._account_request(
            "GET",
            f"/artists/{artist_id}/relationships/albums",
            params={
                "countryCode": self.country_code,
                "include": "albums,albums.coverArt,albums.artists",
            },
        )
        return normalize_collection_results(payload, "albums", limit)

    async def library_page(self, kind: str, cursor: str | None = None) -> dict[str, object]:
        collections = {
            "albums": ("userCollectionAlbums", "items,items.coverArt,items.artists"),
            "artists": ("userCollectionArtists", "items,items.profileArt"),
            "playlists": ("userCollectionPlaylists", "items,items.coverArt"),
        }
        resource, include = collections[kind]
        params = {"include": include}
        if cursor:
            params["page[cursor]"] = cursor
        payload = await self._account_request(
            "GET", f"/{resource}/me/relationships/items", params=params
        )
        links = payload.get("links")
        next_link = links.get("next") if isinstance(links, dict) else None
        next_cursor = None
        if next_link:
            if not isinstance(next_link, str):
                raise ValueError("Tidal returned an invalid library page link")
            cursors = parse_qs(urlsplit(next_link).query).get("page[cursor]", [])
            if len(cursors) != 1 or not cursors[0]:
                raise ValueError("Tidal returned an invalid library page cursor")
            next_cursor = cursors[0]
        return {
            "items": normalize_collection_results(payload, kind, limit=len(_records(payload.get("data")))),
            "next_cursor": next_cursor,
        }

    async def track_details(self, track_id: str) -> dict[str, object]:
        payload = await self._account_request(
            "GET",
            f"/tracks/{track_id}",
            params={
                "countryCode": self.country_code,
                "include": "artists,albums,albums.coverArt,albums.items",
            },
        )
        return normalize_track_details(payload)

    async def track_isrc(self, track_id: str) -> str | None:
        payload = await self._account_request(
            "GET", f"/tracks/{track_id}", params={"countryCode": self.country_code}
        )
        data = payload.get("data")
        attributes = data.get("attributes") if isinstance(data, dict) else None
        isrc = attributes.get("isrc") if isinstance(attributes, dict) else None
        return str(isrc) if isrc else None

    async def tracks_by_ids(self, track_ids: list[str]) -> dict[str, dict[str, object]]:
        unique_ids = list(dict.fromkeys(track_ids))
        tracks: dict[str, dict[str, object]] = {}
        for offset in range(0, len(unique_ids), 20):
            batch = unique_ids[offset : offset + 20]
            payload = await self._account_request(
                "GET",
                "/tracks",
                params={
                    "countryCode": self.country_code,
                    "filter[id]": ",".join(batch),
                    "include": "artists,albums,albums.coverArt",
                },
            )
            for track in normalize_search_results(payload, len(batch)):
                tracks[str(track["id"])] = track
        return tracks

    async def _account_request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, str] | None = None,
        json_body: dict[str, object] | None = None,
    ) -> dict[str, object]:
        access_token = await self.access_token()
        response = await self.http_client.request(
            method,
            f"{TIDAL_API_URL}{path}",
            params=params,
            json=json_body,
            headers={
                "Authorization": f"Bearer {access_token}",
                **(
                    {"Content-Type": "application/vnd.api+json"}
                    if json_body is not None
                    else {}
                ),
            },
        )
        response.raise_for_status()
        if not response.content:
            return {}
        payload = response.json()
        if not isinstance(payload, dict):
            raise TypeError("Tidal API response must be a JSON object")
        return payload

    async def _current_user_id(self) -> str:
        payload = await self._account_request("GET", "/users/me")
        data = payload.get("data")
        user_id = data.get("id") if isinstance(data, dict) else None
        if not isinstance(user_id, str) or not user_id:
            raise ValueError("Tidal did not return the connected user's ID")
        return user_id

    async def list_playlists(self) -> list[dict[str, object]]:
        user_id = await self._current_user_id()
        payload = await self._account_request(
            "GET",
            "/playlists",
            params={"filter[owners.id]": user_id, "sort": "-name"},
        )
        return normalize_playlists(payload)

    async def create_playlist(
        self, name: str, description: str = ""
    ) -> dict[str, object]:
        name = name.strip()
        if not name or len(name) > 250:
            raise ValueError("Playlist name must be between 1 and 250 characters")
        if len(description) > 500:
            raise ValueError("Playlist description must be 500 characters or fewer")
        payload = await self._account_request(
            "POST",
            "/playlists",
            json_body={
                "data": {
                    "type": "playlists",
                    "attributes": {"name": name, "description": description.strip()},
                }
            },
        )
        playlists = normalize_playlists(payload)
        if not playlists:
            raise ValueError("Tidal did not return the created playlist")
        return playlists[0]

    async def add_track_to_playlist(self, playlist_id: str, track_id: str) -> None:
        await self._account_request(
            "POST",
            f"/playlists/{quote(playlist_id, safe='')}/relationships/items",
            json_body={"data": [{"id": track_id, "type": "tracks"}]},
        )

    async def add_tracks_to_playlist(self, playlist_id: str, track_ids: list[str]) -> None:
        for offset in range(0, len(track_ids), PLAYLIST_ADD_BATCH):
            batch = track_ids[offset : offset + PLAYLIST_ADD_BATCH]
            await self._account_request(
                "POST",
                f"/playlists/{quote(playlist_id, safe='')}/relationships/items",
                json_body={"data": [{"id": track_id, "type": "tracks"} for track_id in batch]},
            )

    async def save_tracks_as_playlist(
        self, name: str, track_ids: list[str]
    ) -> dict[str, object]:
        """Create a new playlist and fill it batch by batch.

        A failure after the playlist exists is returned, not raised, so the caller
        can say how many songs made it in; creating the playlist still raises.
        """
        playlist = await self.create_playlist(name)
        added = 0
        failure: str | None = None
        for offset in range(0, len(track_ids), PLAYLIST_ADD_BATCH):
            batch = track_ids[offset : offset + PLAYLIST_ADD_BATCH]
            try:
                await self.add_tracks_to_playlist(str(playlist["id"]), batch)
            except (httpx.HTTPError, PermissionError, RuntimeError) as exc:
                failure = str(exc)
                break
            added += len(batch)
        return {"playlist": playlist, "added": added, "requested": len(track_ids), "failure": failure}

    async def add_track_to_favorites(self, track_id: str) -> None:
        await self._account_request(
            "POST",
            "/userCollectionTracks/me/relationships/items",
            json_body={"data": [{"id": track_id, "type": "tracks"}]},
        )

    async def remove_track_from_favorites(self, track_id: str) -> None:
        await self._account_request(
            "DELETE",
            "/userCollectionTracks/me/relationships/items",
            json_body={"data": [{"id": track_id, "type": "tracks"}]},
        )
