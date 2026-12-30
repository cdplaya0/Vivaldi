"""Intent: playback the hub starts on a speaker also plays on the speakers chosen to play
together with it, by expanding the Beolink experience to them once playback runs."""

import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from mozart_api.exceptions import ApiException

from beocontrol import speakers as speakers_module
from beocontrol.api.routes_speakers import create_speaker_routes
from beocontrol.speakers import MozartSpeaker, PlayTogetherPeer, SpeakerManager

PEER = "6470.1200629.35836188@products.bang-olufsen.com"
OTHER = "2714.1200304.26451293@products.bang-olufsen.com"


@pytest.fixture(autouse=True)
def fast_polling(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(speakers_module, "PLAY_TOGETHER_START_WAIT_SECONDS", 0.05)
    monkeypatch.setattr(speakers_module, "PLAY_TOGETHER_CONFIRM_SECONDS", 0.05)
    monkeypatch.setattr(speakers_module, "PLAY_TOGETHER_POLL_SECONDS", 0.01)


class FakeBeolinkClient:
    def __init__(
        self,
        states: list[tuple[str | None, str | None]],
        listeners: set[str] | None = None,
        *,
        joins: bool = True,
        refuse: set[str] | None = None,
    ) -> None:
        self.states = list(states)
        self.listeners = set(listeners or ())
        self.joins = joins
        self.refuse = refuse or set()
        self.expanded: list[str] = []
        self.queued: list[object] = []
        self.peers = [
            SimpleNamespace(jid=PEER, friendly_name="Balance right", ip_address="10.0.0.77"),
        ]

    async def get_product_state(self, _request_timeout: float | None = None) -> SimpleNamespace:
        state, source = self.states.pop(0) if len(self.states) > 1 else self.states[0]
        return SimpleNamespace(
            playback=SimpleNamespace(
                state=SimpleNamespace(value=state) if state else None,
                source=SimpleNamespace(id=source) if source else None,
            )
        )

    async def get_beolink_listeners(self, _request_timeout: float | None = None) -> list:
        return [SimpleNamespace(jid=jid) for jid in sorted(self.listeners)]

    async def get_beolink_peers(self, _request_timeout: float | None = None) -> list:
        return self.peers

    async def post_beolink_expand(self, jid: str, _request_timeout: float | None = None) -> None:
        if jid in self.refuse:
            raise ApiException(status=500, reason="No active experience")
        self.expanded.append(jid)
        if self.joins:
            self.listeners.add(jid)

    async def add_to_queue(self, item: object, _request_timeout: float | None = None) -> None:
        self.queued.append(item)

    async def post_playback_command(self, command: str) -> None:
        return None


def speaker_with(client: FakeBeolinkClient, *jids: str) -> MozartSpeaker:
    speaker = MozartSpeaker(
        "speaker-1", "10.0.0.104", "Bedroom", [PlayTogetherPeer(jid=jid) for jid in jids]
    )
    speaker.client = client
    return speaker


@pytest.mark.asyncio
async def test_starting_a_track_expands_playback_to_the_chosen_speaker() -> None:
    client = FakeBeolinkClient([("idle", None), ("started", "tidal")])
    speaker = speaker_with(client, PEER)

    await speaker.play_tidal_track({"id": "123"})
    result = await speaker._play_together_task

    assert client.queued
    assert client.expanded == [PEER]
    assert result.joined == [PEER]
    assert result.failed == []


@pytest.mark.asyncio
async def test_a_speaker_already_listening_is_not_expanded_again() -> None:
    client = FakeBeolinkClient([("started", "tidal")], listeners={PEER})
    speaker = speaker_with(client, PEER, OTHER)

    result = await speaker.join_play_together()

    assert client.expanded == [OTHER]
    assert result.already_listening == [PEER]
    assert result.joined == [OTHER]


@pytest.mark.asyncio
async def test_a_refused_or_silent_expand_is_reported_and_does_not_stop_the_others() -> None:
    client = FakeBeolinkClient([("started", "tidal")], refuse={PEER}, joins=False)
    speaker = speaker_with(client, PEER, OTHER)

    result = await speaker.join_play_together()

    assert client.expanded == [OTHER]
    assert result.joined == []
    assert result.failed == [PEER, OTHER]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "state",
    [("idle", None), ("paused", "tidal"), ("started", "beolink")],
    ids=["never-starts", "paused", "following-another-speaker"],
)
async def test_nothing_is_expanded_unless_this_speaker_plays_its_own_source(
    state: tuple[str, str | None],
) -> None:
    client = FakeBeolinkClient([state])
    speaker = speaker_with(client, PEER)

    result = await speaker.join_play_together()

    assert client.expanded == []
    assert result.joined == result.failed == []


@pytest.mark.asyncio
async def test_without_chosen_speakers_playback_schedules_no_join() -> None:
    client = FakeBeolinkClient([("started", "tidal")])
    speaker = speaker_with(client)

    await speaker.play_tidal_track({"id": "123"})
    await speaker.playback_command("play")

    assert speaker._play_together_task is None
    assert client.expanded == []


@pytest.mark.asyncio
async def test_a_burst_of_starts_sends_one_expand() -> None:
    client = FakeBeolinkClient([("idle", None), ("started", "tidal")])
    speaker = speaker_with(client, PEER)

    await speaker.play_tidal_track({"id": "1"})
    first = speaker._play_together_task
    await speaker.playback_command("play")
    await speaker.play_tidal_track({"id": "2"})

    assert speaker._play_together_task is first
    await first
    assert client.expanded == [PEER]


@pytest.mark.asyncio
async def test_pause_and_skip_do_not_schedule_a_join() -> None:
    client = FakeBeolinkClient([("started", "tidal")])
    speaker = speaker_with(client, PEER)

    for command in ("pause", "toggle", "next", "previous", "stop"):
        await speaker.playback_command(command)

    assert speaker._play_together_task is None


def test_play_together_choice_persists_and_bad_entries_are_dropped(tmp_path: Path) -> None:
    registry = tmp_path / "speakers.json"
    manager = SpeakerManager((), registry)
    manager.add("10.0.0.104", "Bedroom")

    manager.set_play_together("speaker-1", [PlayTogetherPeer(jid=PEER, name="Balance right")])
    saved = json.loads(registry.read_text(encoding="utf-8"))
    saved[0]["play_together"].extend([{"name": "no id"}, "junk", {"jid": OTHER, "name": 5}])
    registry.write_text(json.dumps(saved), encoding="utf-8")

    reloaded = SpeakerManager((), registry).get("speaker-1")
    assert reloaded.play_together == [
        PlayTogetherPeer(jid=PEER, name="Balance right"),
        PlayTogetherPeer(jid=OTHER, name=None),
    ]
    assert reloaded.status.play_together == reloaded.play_together


def test_a_registry_from_before_play_together_still_loads(tmp_path: Path) -> None:
    registry = tmp_path / "speakers.json"
    registry.write_text(
        json.dumps([{"speaker_id": "speaker-1", "host": "10.0.0.104", "name": "Bedroom"}]),
        encoding="utf-8",
    )

    speaker = SpeakerManager((), registry).get("speaker-1")

    assert speaker.display_name == "Bedroom"
    assert speaker.play_together == []


def routes_app(manager: SpeakerManager) -> httpx.AsyncClient:
    app = FastAPI()
    app.include_router(create_speaker_routes(manager, "secret"))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.mark.asyncio
async def test_listing_marks_chosen_peers_and_keeps_unreachable_choices(tmp_path: Path) -> None:
    manager = SpeakerManager((), tmp_path / "speakers.json")
    speaker = manager.add("10.0.0.104", "Bedroom")
    speaker.client = FakeBeolinkClient([("idle", None)], listeners={PEER})
    manager.set_play_together(
        "speaker-1",
        [PlayTogetherPeer(jid=PEER, name="Balance right"), PlayTogetherPeer(jid=OTHER, name="Den")],
    )

    async with routes_app(manager) as client:
        response = await client.get("/speakers/speaker-1/play-together")

    assert response.status_code == 200
    assert response.json()["peers"] == [
        {
            "jid": PEER,
            "name": "Balance right",
            "host": "10.0.0.77",
            "listening": True,
            "selected": True,
        },
        {"jid": OTHER, "name": "Den", "host": None, "listening": False, "selected": True},
    ]


@pytest.mark.asyncio
async def test_listing_reports_an_unreachable_speaker_as_bad_gateway(tmp_path: Path) -> None:
    class Offline(FakeBeolinkClient):
        async def get_beolink_peers(self, _request_timeout: float | None = None) -> list:
            raise OSError("unreachable")

    manager = SpeakerManager((), tmp_path / "speakers.json")
    manager.add("10.0.0.104", "Bedroom").client = Offline([("idle", None)])

    async with routes_app(manager) as client:
        response = await client.get("/speakers/speaker-1/play-together")

    assert response.status_code == 502


@pytest.mark.asyncio
@pytest.mark.parametrize("with_token", [False, True])
async def test_saving_requires_the_token_persists_and_joins_now(
    tmp_path: Path, with_token: bool
) -> None:
    registry = tmp_path / "speakers.json"
    manager = SpeakerManager((), registry)
    speaker = manager.add("10.0.0.104", "Bedroom")
    fake = FakeBeolinkClient([("started", "tidal")])
    speaker.client = fake
    headers = {"X-BEO-TOKEN": "secret"} if with_token else {}

    async with routes_app(manager) as client:
        response = await client.put(
            "/speakers/speaker-1/play-together",
            json={"peers": [{"jid": PEER, "name": "Balance right"}, {"jid": PEER}]},
            headers=headers,
        )

    assert response.status_code == (200 if with_token else 401)
    reloaded = SpeakerManager((), registry).get("speaker-1")
    if with_token:
        assert response.json()["play_together"] == [{"jid": PEER, "name": "Balance right"}]
        assert reloaded.play_together == [PlayTogetherPeer(jid=PEER, name="Balance right")]
        await speaker._play_together_task
        assert fake.expanded == [PEER]
    else:
        assert reloaded.play_together == []
        assert fake.expanded == []


@pytest.mark.asyncio
async def test_saving_rejects_something_that_is_not_a_beolink_id(tmp_path: Path) -> None:
    manager = SpeakerManager((), tmp_path / "speakers.json")
    manager.add("10.0.0.104", "Bedroom")

    async with routes_app(manager) as client:
        response = await client.put(
            "/speakers/speaker-1/play-together",
            json={"peers": [{"jid": "../state/standby"}]},
            headers={"X-BEO-TOKEN": "secret"},
        )
        missing = await client.put(
            "/speakers/speaker-9/play-together",
            json={"peers": []},
            headers={"X-BEO-TOKEN": "secret"},
        )

    assert response.status_code == 422
    assert missing.status_code == 404
