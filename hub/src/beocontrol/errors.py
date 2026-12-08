from __future__ import annotations

import aiohttp
import httpx
from mozart_api.exceptions import OpenApiException

# Failures expected when a speaker, Tidal or the Hue Bridge is unreachable or answers
# unexpectedly. TypeError and ValueError cover malformed upstream payloads; TimeoutError
# and connection errors are OSError subclasses. Anything else is a bug and should surface.
UPSTREAM_ERRORS: tuple[type[Exception], ...] = (
    httpx.HTTPError,
    aiohttp.ClientError,
    OpenApiException,
    OSError,
    RuntimeError,
    TypeError,
    ValueError,
)
