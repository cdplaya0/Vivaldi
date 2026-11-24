from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable
from pathlib import Path

import httpx

logger = logging.getLogger(__name__)

DEEZER_TRACK_URL = "https://api.deezer.com/track/isrc:{isrc}"


class BpmLookup:
    """Looks up a track's tempo through its ISRC; Tidal's API does not expose BPM."""

    def __init__(
        self,
        isrc_for: Callable[[str], Awaitable[str | None]],
        cache_file: Path,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._isrc_for = isrc_for
        self._cache_file = cache_file
        self._transport = transport
        self._cache: dict[str, float] = {}
        try:
            raw = json.loads(cache_file.read_text(encoding="utf-8"))
            self._cache = {str(key): float(value) for key, value in raw.items()}
        except (OSError, ValueError, AttributeError):
            pass

    def _save(self) -> None:
        try:
            self._cache_file.parent.mkdir(parents=True, exist_ok=True)
            self._cache_file.write_text(json.dumps(self._cache), encoding="utf-8")
        except OSError:
            logger.debug("Could not write BPM cache", exc_info=True)

    async def __call__(self, track_id: str) -> float | None:
        """Return the BPM, or None when unknown. Definitive misses are cached too."""
        if track_id in self._cache:
            return self._cache[track_id] or None
        try:
            isrc = await self._isrc_for(track_id)
            if not isrc:
                return None
            async with httpx.AsyncClient(timeout=8.0, transport=self._transport) as client:
                response = await client.get(DEEZER_TRACK_URL.format(isrc=isrc))
            response.raise_for_status()
            data = response.json()
        except (httpx.HTTPError, ValueError, RuntimeError, PermissionError):
            return None
        bpm = data.get("bpm") if isinstance(data, dict) else None
        value = float(bpm) if isinstance(bpm, int | float) and 40 <= bpm <= 240 else 0.0
        self._cache[track_id] = value
        self._save()
        return value or None
