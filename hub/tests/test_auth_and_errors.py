"""Intent: one shared constant-time token check on write routes, and narrowed exception
handlers that log upstream failures but let programming errors surface."""

import logging

import httpx
import pytest
from fastapi import Depends, FastAPI

from beocontrol.api.auth import create_token_dependency, token_matches
from beocontrol.scenes.apply import apply_scene
from beocontrol.scenes.models import Scene, SceneAction


@pytest.mark.parametrize(
    ("expected", "supplied", "result"),
    [
        ("secret", "secret", True),
        ("secret", "secreT", False),
        ("secret", "secret ", False),
        ("secret", None, False),
        ("secret", "", False),
        ("", "", False),
        ("", None, False),
        ("secret", "sécret", False),
    ],
)
def test_token_matches(expected: str, supplied: str | None, result: bool) -> None:
    assert token_matches(expected, supplied) is result


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("expected", "headers", "status"),
    [
        ("secret", {"X-BEO-TOKEN": "secret"}, 200),
        ("secret", {"X-BEO-TOKEN": "wrong"}, 401),
        ("secret", {}, 401),
        ("", {"X-BEO-TOKEN": ""}, 401),
    ],
)
async def test_token_dependency_guards_route(expected: str, headers: dict, status: int) -> None:
    app = FastAPI()

    @app.post("/write", dependencies=[Depends(create_token_dependency(expected))])
    async def write():
        return {"ok": True}

    @app.get("/read")
    async def read():
        return {"ok": True}

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        assert (await client.post("/write", headers=headers)).status_code == status
        assert (await client.get("/read")).status_code == 200


class _Speaker:
    def __init__(self, error: Exception) -> None:
        self.error = error

    async def set_volume(self, volume: int) -> None:
        raise self.error


def _scene() -> Scene:
    from datetime import UTC, datetime

    now = datetime.now(UTC)
    return Scene(
        id="s",
        name="S",
        created_at=now,
        updated_at=now,
        actions=[SceneAction(speaker_id="a", volume=10)],
    )


@pytest.mark.asyncio
async def test_scene_apply_logs_and_reports_upstream_failure(caplog) -> None:
    speaker = _Speaker(httpx.ConnectError("unreachable"))
    with caplog.at_level(logging.WARNING, logger="beocontrol.scenes.apply"):
        results = await apply_scene(_scene(), lambda _id: speaker)

    assert [(r.status, r.message) for r in results] == [("error", "unreachable")]
    assert "Scene action failed for speaker a" in caplog.text


@pytest.mark.asyncio
async def test_scene_apply_does_not_swallow_programming_errors() -> None:
    speaker = _Speaker(KeyError("bug"))
    with pytest.raises(KeyError):
        await apply_scene(_scene(), lambda _id: speaker)
