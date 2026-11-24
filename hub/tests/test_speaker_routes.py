from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from mozart_api import MozartClient

from beocontrol.api.routes_speakers import create_speaker_routes
from beocontrol.speakers import MozartSpeaker, SpeakerManager, SpeakerStatus


@pytest.mark.asyncio
@pytest.mark.parametrize("with_token", [False, True])
async def test_add_speaker_requires_header_token(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    with_token: bool,
) -> None:
    async def connected(self: MozartSpeaker) -> SpeakerStatus:
        return SpeakerStatus(
            speaker_id=self.speaker_id,
            host=self.host,
            online=True,
        )

    async def close_client(self: MozartClient) -> None:
        return None

    monkeypatch.setattr(MozartSpeaker, "refresh", connected)
    monkeypatch.setattr(MozartClient, "close_api_client", close_client)

    app = FastAPI()
    app.include_router(
        create_speaker_routes(
            SpeakerManager((), tmp_path / "speakers.json"),
            "secret",
        )
    )
    headers = {"X-BEO-TOKEN": "secret"} if with_token else {}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/speakers/discover/add",
            json={"host": "192.168.1.50", "name": "Living Room"},
            headers=headers,
        )

    assert response.status_code == (200 if with_token else 401)


@pytest.mark.asyncio
@pytest.mark.parametrize("with_token", [False, True])
async def test_rename_speaker_requires_header_token_and_persists(
    tmp_path: Path,
    with_token: bool,
) -> None:
    manager = SpeakerManager((), tmp_path / "speakers.json")
    manager.add("192.168.1.50", "Balance")
    app = FastAPI()
    app.include_router(create_speaker_routes(manager, "secret"))
    headers = {"X-BEO-TOKEN": "secret"} if with_token else {}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.patch(
            "/speakers/speaker-1",
            json={"name": "  Living Room  "},
            headers=headers,
        )

    assert response.status_code == (200 if with_token else 401)
    if with_token:
        assert response.json()["name"] == "Living Room"
        reloaded = SpeakerManager((), tmp_path / "speakers.json")
        assert reloaded.get("speaker-1").display_name == "Living Room"
