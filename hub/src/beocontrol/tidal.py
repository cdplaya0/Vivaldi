from __future__ import annotations

import base64
import hashlib
import json
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, urlencode

import httpx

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


def normalize_playlists(payload: object) -> list[dict[str, object]]:
    data = payload.get("data") if isinstance(payload, dict) else None
    result = []
    for playlist in _records(data):
        attributes = playlist.get("attributes")
        if not isinstance(attributes, dict):
            continue
        result.append(
            {
                "id": str(playlist.get("id", "")),
                "name": str(attributes.get("name") or "Untitled playlist"),
                "description": str(attributes.get("description") or ""),
            }
        )
    return result


def _records(value: object) -> list[dict[str, object]]:
    if isinstance(value, list):
        return [item for item in value if isinstance(item, dict)]
    if isinstance(value, dict):
        return [value]
    return []


def _artist_names(
    attributes: dict[str, object],
    included: dict[tuple[str, str], dict[str, object]],
    relationships: dict[str, object],
) -> str:
    artists = attributes.get("artists")
    if isinstance(artists, list):
        names = [item.get("name") for item in artists if isinstance(item, dict)]
        if names:
            return ", ".join(str(name) for name in names if name)
    artist_relationship = relationships.get("artists") or relationships.get("artist")
    artist_data = (
        artist_relationship.get("data")
        if isinstance(artist_relationship, dict)
        else None
    )
    names = []
    for artist_ref in _records(artist_data):
        artist = included.get(
            (str(artist_ref.get("type", "artists")), str(artist_ref.get("id", "")))
        )
        artist_attributes = artist.get("attributes") if artist else None
        if isinstance(artist_attributes, dict) and artist_attributes.get("name"):
            names.append(str(artist_attributes["name"]))
    if names:
        return ", ".join(names)
    return str(attributes.get("artistName") or attributes.get("artist") or "")


def _artwork_url(*attributes: dict[str, object]) -> str | None:
    candidates: list[tuple[int | None, str]] = []
    for item in attributes:
        for key in ("imageLinks", "images", "artwork", "cover", "files"):
            links = item.get(key)
            if isinstance(links, str):
                return links
            for link in _records(links):
                url = link.get("href") or link.get("url")
                if isinstance(url, str) and url.startswith("https://"):
                    meta = link.get("meta")
                    width = meta.get("width") if isinstance(meta, dict) else None
                    candidates.append((width if isinstance(width, int) else None, url))
    if not candidates:
        return None
    sized_candidates = [candidate for candidate in candidates if candidate[0] is not None]
    if not sized_candidates:
        return candidates[0][1]
    sufficiently_large = [candidate for candidate in sized_candidates if candidate[0] >= 320]
    if sufficiently_large:
        return min(sufficiently_large, key=lambda candidate: candidate[0])[1]
    return max(sized_candidates, key=lambda candidate: candidate[0])[1]


def normalize_track_details(payload: dict[str, object]) -> dict[str, object]:
    track = payload.get("data")
    if not isinstance(track, dict):
        raise TypeError("Tidal returned an invalid track response")
    resources = {
        (str(item.get("type", "")), str(item.get("id", ""))): item
        for item in [track, *_records(payload.get("included"))]
    }

    def related(resource: dict[str, object], name: str) -> list[dict[str, object]]:
        relationships = resource.get("relationships")
        relationship = relationships.get(name) if isinstance(relationships, dict) else None
        data = relationship.get("data") if isinstance(relationship, dict) else None
        return [
            item
            for ref in _records(data)
            if (item := resources.get((str(ref.get("type", "")), str(ref.get("id", "")))))
        ]

    def attributes(resource: dict[str, object]) -> dict[str, object]:
        value = resource.get("attributes")
        return value if isinstance(value, dict) else {}

    def tidal_link(attrs: dict[str, object]) -> str | None:
        for link in _records(attrs.get("externalLinks")):
            meta = link.get("meta")
            href = link.get("href")
            if (
                isinstance(meta, dict)
                and meta.get("type") == "TIDAL_SHARING"
                and isinstance(href, str)
                and href.startswith("https://tidal.com/")
            ):
                return href
        return None

    artists = []
    for artist in related(track, "artists"):
        attrs = attributes(artist)
        name = attrs.get("name")
        if isinstance(name, str) and name:
            followers = attrs.get("numberOfFollowers")
            artists.append(
                {
                    "name": name,
                    "followers": followers if isinstance(followers, int) else None,
                    "url": tidal_link(attrs),
                }
            )

    albums = related(track, "albums")
    album_info: dict[str, object] | None = None
    if albums:
        album = albums[0]
        attrs = attributes(album)
        covers = related(album, "coverArt")
        album_info = {
            "title": attrs.get("title"),
            "release_date": attrs.get("releaseDate"),
            "album_type": attrs.get("albumType"),
            "track_count": attrs.get("numberOfItems"),
            "artwork_url": _artwork_url(*(attributes(cover) for cover in covers)),
            "url": tidal_link(attrs),
            "tracks": [
                {"title": attributes(item).get("title")}
                for item in related(album, "items")
                if isinstance(attributes(item).get("title"), str)
            ],
        }
    return {"artists": artists, "album": album_info}


def normalize_collection_results(
    payload: object, kind: str, limit: int = 20
) -> list[dict[str, object]]:
    """Normalize album or playlist search results (kind is 'albums' or 'playlists')."""
    if not isinstance(payload, dict):
        raise TypeError("Tidal returned an invalid search response")
    included = {
        (str(item.get("type", "")), str(item.get("id", ""))): item
        for item in _records(payload.get("included"))
    }
    ordered: list[dict[str, object]] = []
    for result in _records(payload.get("data")):
        if result.get("type") == kind:
            item = included.get((kind, str(result.get("id", ""))))
            if item:
                ordered.append(item)
            continue
        relationships = result.get("relationships")
        relationship = relationships.get(kind) if isinstance(relationships, dict) else None
        for ref in _records(relationship.get("data") if isinstance(relationship, dict) else None):
            item = included.get((kind, str(ref.get("id", ""))))
            if item:
                ordered.append(item)

    results: list[dict[str, object]] = []
    for item in ordered:
        attributes = item.get("attributes")
        item_id = str(item.get("id", ""))
        if not item_id or not isinstance(attributes, dict):
            continue
        relationships = item.get("relationships")
        if not isinstance(relationships, dict):
            relationships = {}
        cover = relationships.get("coverArt") or relationships.get("profileArt")
        cover_refs = _records(cover.get("data") if isinstance(cover, dict) else None)
        artwork = (
            included.get((str(cover_refs[0].get("type", "artworks")), str(cover_refs[0].get("id", ""))))
            if cover_refs
            else None
        )
        artwork_attributes = artwork.get("attributes") if artwork else None
        count = attributes.get("numberOfItems")
        entry: dict[str, object] = {
            "id": item_id,
            "kind": kind,
            "title": str(attributes.get("title") or attributes.get("name") or "Untitled"),
            "track_count": count if isinstance(count, int) else None,
            "artwork_url": _artwork_url(
                attributes, artwork_attributes if isinstance(artwork_attributes, dict) else {}
            ),
        }
        if kind == "albums":
            entry["artist"] = _artist_names(attributes, included, relationships)
        elif kind == "playlists":
            entry["artist"] = str(attributes.get("description") or "")[:120]
        else:
            entry["artist"] = ""
        results.append(entry)
        if len(results) >= limit:
            break
    return results


def normalize_search_results(payload: object, limit: int = 20) -> list[dict[str, object]]:
    if not isinstance(payload, dict):
        raise TypeError("Tidal returned an invalid search response")
    included = {
        (str(item.get("type", "")), str(item.get("id", ""))): item
        for item in _records(payload.get("included"))
    }
    data = _records(payload.get("data"))
    tracks = [
        item
        for item in [*data, *_records(payload.get("included"))]
        if item.get("type") in ("tracks", "track")
    ]

    results: list[dict[str, object]] = []
    seen: set[str] = set()
    for track in tracks:
        track_id = str(track.get("id", ""))
        attributes = track.get("attributes")
        if not track_id or track_id in seen or not isinstance(attributes, dict):
            continue
        seen.add(track_id)
        relationships = track.get("relationships")
        if not isinstance(relationships, dict):
            relationships = {}
        album_attributes: dict[str, object] = {}
        artwork_attributes: dict[str, object] = {}
        albums = relationships.get("albums") or relationships.get("album")
        album_data = albums.get("data") if isinstance(albums, dict) else None
        album_ref = _records(album_data)
        if album_ref:
            album = included.get(
                (str(album_ref[0].get("type", "albums")), str(album_ref[0].get("id", "")))
            )
            if album and isinstance(album.get("attributes"), dict):
                album_attributes = album["attributes"]
                album_relationships = album.get("relationships")
                cover_art = (
                    album_relationships.get("coverArt")
                    if isinstance(album_relationships, dict)
                    else None
                )
                cover_data = cover_art.get("data") if isinstance(cover_art, dict) else None
                artwork_ref = _records(cover_data)
                if artwork_ref:
                    artwork = included.get(
                        (
                            str(artwork_ref[0].get("type", "artworks")),
                            str(artwork_ref[0].get("id", "")),
                        )
                    )
                    if artwork and isinstance(artwork.get("attributes"), dict):
                        artwork_attributes = artwork["attributes"]
        artist = _artist_names(attributes, included, relationships)
        album = str(album_attributes.get("title") or attributes.get("albumTitle") or "")
        duration = attributes.get("duration")
        if isinstance(duration, (int, float)):
            duration_ms = int(duration * 1000) if duration < 10000 else int(duration)
        else:
            duration_ms = None
        results.append(
            {
                "id": track_id,
                "title": str(attributes.get("title") or "Unknown title"),
                "artist": artist,
                "album": album,
                "duration_ms": duration_ms,
                "explicit": bool(attributes.get("explicit", False)),
                "artwork_url": _artwork_url(
                    attributes,
                    album_attributes,
                    artwork_attributes,
                ),
                "uri": f"tidal://track/{track_id}",
            }
        )
        if len(results) >= limit:
            break
    return results
