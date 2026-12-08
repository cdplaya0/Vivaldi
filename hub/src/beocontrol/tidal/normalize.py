from __future__ import annotations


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
