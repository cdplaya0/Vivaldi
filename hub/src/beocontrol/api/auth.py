from __future__ import annotations

import hmac
from collections.abc import Callable
from typing import Annotated

from fastapi import Header, HTTPException


def token_matches(expected: str, supplied: str | None) -> bool:
    """Compare tokens in constant time. An empty expected token never matches."""
    if not expected or supplied is None:
        return False
    # Encode first: hmac.compare_digest raises TypeError on non-ASCII str.
    return hmac.compare_digest(expected.encode(), supplied.encode())


def create_token_dependency(expected: str) -> Callable[..., None]:
    """Build a FastAPI dependency requiring the X-BEO-TOKEN header on write routes.

    Read-only routes stay open: the hub is a LAN service and the web UI reads state
    without a token. Anything that changes state or reveals the token's validity uses this.
    """

    def require_token(
        x_beo_token: Annotated[str | None, Header(alias="X-BEO-TOKEN")] = None,
    ) -> None:
        if not token_matches(expected, x_beo_token):
            raise HTTPException(401, "Invalid API token")

    return require_token
