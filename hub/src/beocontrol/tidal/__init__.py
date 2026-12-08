"""Tidal OpenAPI client and response normalizers."""

from .normalize import (
    normalize_collection_results,
    normalize_playlists,
    normalize_search_results,
    normalize_track_details,
)
from .service import (
    CALLBACK_URI,
    TIDAL_API_URL,
    TIDAL_AUTH_URL,
    TIDAL_SCOPES,
    TIDAL_TOKEN_URL,
    PendingAuthorization,
    TidalService,
)

__all__ = [
    "CALLBACK_URI",
    "TIDAL_API_URL",
    "TIDAL_AUTH_URL",
    "TIDAL_SCOPES",
    "TIDAL_TOKEN_URL",
    "PendingAuthorization",
    "TidalService",
    "normalize_collection_results",
    "normalize_playlists",
    "normalize_search_results",
    "normalize_track_details",
]
