"""Intent: the two Beosound Balance speakers Bedroom L and Bedroom R show and play as one
speaker named Bedroom, and the groups core room groups build on: saved groups, a group
speaker acting on its leader and joining the other members over Beolink, Play together
replaced by pairs and groups (VIVA-49, part stereo-pair) and the saved room groups built on it: the group sheet's edit route, the
follower shown in Settings with Leave group, and scene music on a group (VIVA-49, part
room-groups)."""

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from mozart_api.exceptions import ApiException

from beocontrol import speakers as speakers_module
from beocontrol.api.routes_scenes import create_scene_routes
from beocontrol.api.routes_speakers import create_speaker_routes
from beocontrol.hue import HueService
from beocontrol.scenes.models import Scene
from beocontrol.scenes.store import SceneStore
from beocontrol.speakers import GroupSpeaker, MozartSpeaker, PlayTogetherPeer, SpeakerManager
from beocontrol.tidal import TidalService

JID_L = "6470.1200629.35836188@products.bang-olufsen.com"
JID_R = "2714.1200304.26451293@products.bang-olufsen.com"
JID_DEN = "1111.1200111.11111111@products.bang-olufsen.com"


@pytest.fixture(autouse=True)
def fast_polling(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(speakers_module, "PLAY_TOGETHER_START_WAIT_SECONDS", 0.05)
    monkeypatch.setattr(speakers_module, "PLAY_TOGETHER_CONFIRM_SECONDS", 0.05)
    monkeypatch.setattr(speakers_module, "PLAY_TOGETHER_POLL_SECONDS", 0.01)


class FakeClient:
    """One Beosound Balance. Speakers in one Room share Beolink listeners."""

    def __init__(self, name: str, jid: str, *, volume: int = 20, online: bool = True) -> None:
        self.name = name
        self.jid = jid
        self.volume = volume
        self.online = online
        self.source: str | None = None
        self.state = "idle"
        self.listeners: set[str] = set()
        self.followers: dict[str, FakeClient] = {}
        self.queued: list[object] = []
        self.expanded: list[str] = []
        self.refuse_expand = False
        self.events: list[str] = []
        self.state_reads = 0
        self.fail_queue = False
        self.fail_queue_after: int | None = None
        self.attempts = 0
        self.settings_reads = 0
        self.add_delay = 0.0

    def _require_online(self) -> None:
        self.attempts += 1
        if not self.online:
            raise OSError("unreachable")

    async def get_product_state(self, _request_timeout: float | None = None) -> SimpleNamespace:
        self.state_reads += 1
        self._require_online()
        return SimpleNamespace(
            name=self.name,
            playback=SimpleNamespace(
                state=SimpleNamespace(value=self.state),
                source=SimpleNamespace(id=self.source) if self.source else None,
            ),
        )

    async def get_current_volume(self, _request_timeout: float | None = None) -> SimpleNamespace:
        self._require_online()
        return SimpleNamespace(level=SimpleNamespace(level=self.volume))

    async def set_current_volume_level(self, volume: object) -> None:
        self._require_online()
        self.volume = volume.level

    async def get_beolink_self(self, _request_timeout: float | None = None) -> SimpleNamespace:
        self._require_online()
        return SimpleNamespace(jid=self.jid, friendly_name=self.name)

    async def get_beolink_listeners(self, _request_timeout: float | None = None) -> list:
        self._require_online()
        return [SimpleNamespace(jid=jid) for jid in sorted(self.listeners)]

    async def post_beolink_expand(self, jid: str, _request_timeout: float | None = None) -> None:
        self._require_online()
        if self.refuse_expand:
            raise ApiException(status=500, reason="No active experience")
        self.expanded.append(jid)
        self.events.append("expand")
        self.listeners.add(jid)
        follower = self.followers.get(jid)
        if follower is not None:
            follower.source = "beolink"
            follower.state = "started"

    async def add_to_queue(self, item: object, _request_timeout: float | None = None) -> None:
        self._require_online()
        await asyncio.sleep(self.add_delay)
        if self.fail_queue or (
            self.fail_queue_after is not None and len(self.queued) >= self.fail_queue_after
        ):
            raise OSError("connection reset")
        self.queued.append(item)
        self.events.append("queue")
        self.source = "tidal"
        self.state = "started"

    async def get_settings_queue(self, _request_timeout: float | None = None) -> SimpleNamespace:
        self._require_online()
        self.settings_reads += 1
        return SimpleNamespace(repeat="sideways", shuffle=False)

    async def post_clear_queue(self, _request_timeout: float | None = None) -> None:
        self._require_online()

    async def post_playback_command(self, command: str) -> None:
        self._require_online()

    async def post_beolink_leave(self, _request_timeout: float | None = None) -> None:
        self._require_online()
        self.events.append("leave")
        self.source, self.state = None, "idle"


def speaker(client: FakeClient, speaker_id: str = "speaker-1", host: str = "10.0.0.104") -> MozartSpeaker:
    mozart = MozartSpeaker(speaker_id, host, client.name)
    mozart.client = client
    return mozart


def bedroom(tmp_path: Path, *, l_online: bool = True, r_online: bool = True):
    """A manager holding Bedroom L and R as a saved pair, and the fake clients behind them."""
    left = FakeClient("Bedroom L", JID_L, volume=20, online=l_online)
    right = FakeClient("Bedroom R", JID_R, volume=35, online=r_online)
    left.followers[JID_R] = right
    right.followers[JID_L] = left
    manager = SpeakerManager((), tmp_path / "speakers.json", tmp_path / "groups.json")
    for index, (host, client) in enumerate((("10.0.0.104", left), ("10.0.0.105", right)), start=1):
        manager.add(host, client.name).client = client
        assert manager.speakers[f"speaker-{index}"].client is client
    manager.create_group(["speaker-1", "speaker-2"], "pair")
    return manager, left, right


@pytest.mark.asyncio
async def test_join_expands_playback_to_a_peer_once_the_speaker_plays_its_own_source() -> None:
    client = FakeClient("Bedroom L", JID_L)
    client.source, client.state = "tidal", "started"
    client.followers[JID_R] = FakeClient("Bedroom R", JID_R)

    result = await speaker(client).join_play_together([PlayTogetherPeer(JID_R)])

    assert client.expanded == [JID_R]
    assert result.joined == [JID_R]


@pytest.mark.asyncio
async def test_join_skips_a_peer_already_listening_and_reports_a_refused_one() -> None:
    client = FakeClient("Bedroom L", JID_L)
    client.source, client.state = "tidal", "started"
    client.listeners = {JID_R}

    result = await speaker(client).join_play_together(
        [PlayTogetherPeer(JID_R), PlayTogetherPeer(JID_DEN)]
    )

    assert client.expanded == [JID_DEN]
    assert result.already_listening == [JID_R]

    client.refuse_expand = True
    client.listeners = set()
    refused = await speaker(client).join_play_together([PlayTogetherPeer(JID_DEN)])
    assert refused.failed == [JID_DEN]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "state, source",
    [("idle", None), ("paused", "tidal"), ("started", "beolink")],
    ids=["never-starts", "paused", "following-another-speaker"],
)
async def test_join_expands_nothing_unless_the_speaker_plays_its_own_source(
    state: str, source: str | None
) -> None:
    client = FakeClient("Bedroom L", JID_L)
    client.state, client.source = state, source

    result = await speaker(client).join_play_together([PlayTogetherPeer(JID_R)])

    assert client.expanded == []
    assert result.joined == result.failed == []


@pytest.mark.asyncio
async def test_playing_on_a_pair_starts_on_the_leader_and_joins_the_other_with_its_own_id(
    tmp_path: Path,
) -> None:
    manager, left, right = bedroom(tmp_path)
    pair = manager.get("group-1")

    await pair.play_tidal_track({"id": "123"})
    result = await pair._join_task

    assert len(left.queued) == 1 and right.queued == []
    assert left.expanded == [JID_R]
    assert result.joined == [JID_R]
    status = await pair.refresh()
    assert (status.source, status.volume) == ("tidal", 20)


@pytest.mark.asyncio
async def test_a_burst_of_starts_on_a_pair_sends_one_expand(tmp_path: Path) -> None:
    manager, left, _right = bedroom(tmp_path)
    pair = manager.get("group-1")

    await pair.play_tidal_track({"id": "1"})
    first = pair._join_task
    await pair.playback_command("play")
    await pair.play_tidal_track({"id": "2"})

    assert pair._join_task is first
    await first
    assert left.expanded == [JID_R]


@pytest.mark.asyncio
async def test_pausing_a_pair_joins_nothing(tmp_path: Path) -> None:
    manager, _left, _right = bedroom(tmp_path)
    pair = manager.get("group-1")

    for command in ("pause", "toggle", "next", "previous", "stop"):
        await pair.playback_command(command)

    assert pair._join_task is None


@pytest.mark.asyncio
async def test_the_next_online_member_leads_when_the_leader_is_off(tmp_path: Path) -> None:
    manager, _left, right = bedroom(tmp_path, l_online=False)
    pair = manager.get("group-1")

    await pair.play_tidal_track({"id": "123"})
    await pair._join_task

    assert len(right.queued) == 1
    assert right.expanded == []
    assert (await pair.refresh()).online is True


@pytest.mark.asyncio
async def test_a_pair_with_both_speakers_off_is_offline_and_refuses_playback(tmp_path: Path) -> None:
    manager, _left, _right = bedroom(tmp_path, l_online=False, r_online=False)
    pair = manager.get("group-1")

    assert (await pair.refresh()).online is False
    with pytest.raises(OSError):
        await pair.play_tidal_track({"id": "123"})


@pytest.mark.asyncio
async def test_a_pair_volume_sets_every_member_to_the_same_level(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path)

    await manager.get("group-1").set_volume(42)

    assert (left.volume, right.volume) == (42, 42)


@pytest.mark.asyncio
async def test_a_pair_volume_still_reaches_the_member_that_is_on(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path, r_online=False)

    await manager.get("group-1").set_volume(42)

    assert (left.volume, right.volume) == (42, 35)


@pytest.mark.asyncio
async def test_a_pair_reads_its_state_from_the_member_playing_its_own_source(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path)
    right.source, right.state = "tidal", "started"
    left.source, left.state = "beolink", "started"

    status = await manager.get("group-1").refresh()

    assert (status.source, status.volume, status.name) == ("tidal", 35, "Bedroom")
    assert [member["speaker_id"] for member in status.members] == ["speaker-1", "speaker-2"]


@pytest.mark.asyncio
async def test_a_room_group_moves_every_speaker_by_the_same_step(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path)
    manager.split_group("group-1")
    group = manager.create_group(["speaker-1", "speaker-2"], "group", "Upstairs")
    await group.refresh()  # L at 20, R at 35

    await group.set_volume(50)  # the leader goes up 30
    assert (left.volume, right.volume) == (50, 65)

    await group.set_volume(90)  # a step of 40 stops R at 100, not above
    assert (left.volume, right.volume) == (90, 100)


@pytest.mark.asyncio
async def test_a_call_does_not_read_every_members_state_first(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path, r_online=False)
    pair = manager.get("group-1")
    await pair.refresh()
    reads = (left.state_reads, right.state_reads)

    for track in ("1", "2", "3"):
        await pair.enqueue_tidal_track(track)

    assert (left.state_reads, right.state_reads) == reads


@pytest.mark.asyncio
async def test_a_member_known_to_be_off_is_not_tried_again(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path, l_online=False)
    pair = manager.get("group-1")
    await pair.refresh()
    tried = left.attempts

    for track in ("1", "2", "3"):
        await pair.enqueue_tidal_track(track)

    assert left.attempts == tried
    assert len(right.queued) == 3


@pytest.mark.asyncio
async def test_a_refusal_from_the_leader_stays_with_the_leader(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path)
    pair = manager.get("group-1")
    await pair.refresh()

    with pytest.raises(ValueError):
        await pair.get_repeat_mode()  # the fake reports a repeat mode the hub does not know

    assert (left.settings_reads, right.settings_reads) == (1, 0)
    assert manager.speakers["speaker-1"].status.online is True


@pytest.mark.asyncio
async def test_a_rebuild_that_breaks_after_its_first_track_is_not_rerun_on_the_other_speaker(
    tmp_path: Path,
) -> None:
    manager, left, right = bedroom(tmp_path)
    pair = manager.get("group-1")
    await pair.refresh()
    left.fail_queue_after = 1

    with pytest.raises(RuntimeError):
        await pair.rebuild_tidal_queue(["1", "2", "3"], resume=False)
    await pair._join_task

    assert len(left.queued) == 1
    assert right.queued == []


@pytest.mark.asyncio
async def test_a_call_that_fails_on_the_leader_moves_on_to_the_next_member(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path)
    pair = manager.get("group-1")
    await pair.refresh()
    left.fail_queue = True

    await pair.play_tidal_track({"id": "123"})

    assert len(right.queued) == 1 and left.queued == []


@pytest.mark.asyncio
async def test_a_queue_rebuild_joins_the_other_speaker_when_the_first_track_starts(
    tmp_path: Path,
) -> None:
    manager, left, right = bedroom(tmp_path)
    pair = manager.get("group-1")
    await pair.refresh()
    left.add_delay = 0.03  # each add takes a moment, as on a real speaker

    await pair.rebuild_tidal_queue(["1", "2", "3"], resume=False)
    await pair._join_task

    assert left.events == ["queue", "expand", "queue", "queue"]
    assert right.source == "beolink"


@pytest.mark.asyncio
async def test_a_paired_speakers_own_id_reads_as_its_pair_for_saved_choices(tmp_path: Path) -> None:
    manager, _left, _right = bedroom(tmp_path)

    assert manager.resolve("speaker-2") is manager.get("group-1")
    assert manager.resolve("group-1") is manager.get("group-1")
    assert manager.get("speaker-2") is manager.speakers["speaker-2"]
    manager.add("10.0.0.106", "Den")
    assert manager.resolve("speaker-3") is manager.speakers["speaker-3"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "names, expected",
    [
        (("Bedroom L", "Bedroom R"), "Bedroom"),
        (("Bedroom R", "Bedroom L"), "Bedroom"),
        (("Living Room Left", "Living Room Right"), "Living Room"),
        (("bedroom-l", "Bedroom_R"), "bedroom"),
        (("Kitchen L", "Den R"), None),
        (("Bedroom L", "Bedroom L"), None),
        (("Hotel", "Motel"), None),
    ],
)
async def test_two_speakers_named_the_same_apart_from_l_and_r_are_paired_at_start(
    tmp_path: Path, names: tuple[str, str], expected: str | None
) -> None:
    manager = SpeakerManager((), tmp_path / "speakers.json", tmp_path / "groups.json")
    for index, name in enumerate(names):
        manager.add(f"10.0.0.{10 + index}", name).client = FakeClient(name, f"{index}@x.com")

    await manager.set_up_groups()

    if expected is None:
        assert manager.groups == {}
    else:
        (pair,) = manager.groups.values()
        assert (pair.group.name, pair.group.kind) == (expected, "pair")
        # The leader is the left speaker whichever was added first.
        left_name = manager.speakers[pair.group.speaker_ids[0]].status.name
        assert left_name.lower().endswith(("l", "left"))


@pytest.mark.asyncio
async def test_a_pair_is_saved_in_groups_json_leader_first_and_survives_a_restart(
    tmp_path: Path,
) -> None:
    manager, _left, _right = bedroom(tmp_path)
    manager.rename("group-1", "Main bedroom")

    saved = json.loads((tmp_path / "groups.json").read_text(encoding="utf-8"))
    assert saved == [
        {
            "id": "group-1",
            "name": "Main bedroom",
            "kind": "pair",
            "speaker_ids": ["speaker-1", "speaker-2"],
        }
    ]
    reloaded = SpeakerManager((), tmp_path / "speakers.json", tmp_path / "groups.json")
    assert isinstance(reloaded.get("group-1"), GroupSpeaker)
    assert reloaded.get("group-1").group.name == "Main bedroom"


@pytest.mark.asyncio
async def test_a_split_pair_is_not_paired_again_at_the_next_start(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path)
    assert manager.split_group("group-1") is not None

    restarted = SpeakerManager((), tmp_path / "speakers.json", tmp_path / "groups.json")
    restarted.speakers["speaker-1"].client = left
    restarted.speakers["speaker-2"].client = right
    await restarted.set_up_groups()

    assert restarted.groups == {}


@pytest.mark.asyncio
async def test_pairing_again_by_hand_after_a_split_is_allowed_and_forgets_the_split(
    tmp_path: Path,
) -> None:
    manager, _left, _right = bedroom(tmp_path)
    manager.split_group("group-1")

    manager.create_group(["speaker-2", "speaker-1"], "pair", "Bedroom")

    assert json.loads((tmp_path / "groups.split.json").read_text(encoding="utf-8")) == []


@pytest.mark.asyncio
async def test_removing_a_speaker_dissolves_its_pair(tmp_path: Path) -> None:
    manager, _left, _right = bedroom(tmp_path)

    manager.remove("speaker-2")

    assert manager.groups == {}
    assert json.loads((tmp_path / "groups.json").read_text(encoding="utf-8")) == []


def routes_app(manager: SpeakerManager) -> httpx.AsyncClient:
    app = FastAPI()
    app.include_router(create_speaker_routes(manager, "secret"))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.mark.asyncio
async def test_the_speaker_list_shows_a_pair_once_with_its_members_hidden(tmp_path: Path) -> None:
    manager, left, _right = bedroom(tmp_path)
    den = FakeClient("Den", JID_DEN)
    manager.add("10.0.0.106", "Den").client = den
    left.source, left.state = "tidal", "started"

    async with routes_app(manager) as client:
        listed = (await client.get("/speakers")).json()
        member = await client.get("/speakers/speaker-2")

    assert [(item["speaker_id"], item["name"], item["kind"]) for item in listed] == [
        ("group-1", "Bedroom", "pair"),
        ("speaker-3", "Den", "speaker"),
    ]
    assert listed[0]["source"] == "tidal"
    assert [m["name"] for m in listed[0]["members"]] == ["Bedroom L", "Bedroom R"]
    # A hidden member can still be read on its own, for its own volume.
    assert member.json()["name"] == "Bedroom R"


@pytest.mark.asyncio
@pytest.mark.parametrize("with_token", [False, True])
async def test_pairing_through_the_api_needs_the_token(tmp_path: Path, with_token: bool) -> None:
    manager, _left, _right = bedroom(tmp_path)
    manager.split_group("group-1")
    headers = {"X-BEO-TOKEN": "secret"} if with_token else {}

    async with routes_app(manager) as client:
        created = await client.post(
            "/speakers/groups",
            json={"kind": "pair", "speaker_ids": ["speaker-1", "speaker-2"], "name": "Bedroom"},
            headers=headers,
        )

    assert created.status_code == (200 if with_token else 401)
    assert [g.group.name for g in manager.groups.values()] == (["Bedroom"] if with_token else [])


@pytest.mark.asyncio
@pytest.mark.parametrize("with_token", [False, True])
async def test_splitting_through_the_api_needs_the_token(tmp_path: Path, with_token: bool) -> None:
    manager, _left, _right = bedroom(tmp_path)
    headers = {"X-BEO-TOKEN": "secret"} if with_token else {}

    async with routes_app(manager) as client:
        split = await client.delete("/speakers/groups/group-1", headers=headers)

    assert split.status_code == (200 if with_token else 401)
    assert bool(manager.groups) is (not with_token)


@pytest.mark.asyncio
async def test_a_speaker_cannot_join_two_pairs_or_an_unknown_speaker(tmp_path: Path) -> None:
    manager, _left, _right = bedroom(tmp_path)
    manager.add("10.0.0.106", "Den")

    async with routes_app(manager) as client:
        taken = await client.post(
            "/speakers/groups",
            json={"kind": "pair", "speaker_ids": ["speaker-1", "speaker-3"]},
            headers={"X-BEO-TOKEN": "secret"},
        )
        unknown = await client.post(
            "/speakers/groups",
            json={"kind": "pair", "speaker_ids": ["speaker-3", "speaker-9"]},
            headers={"X-BEO-TOKEN": "secret"},
        )
        gone = await client.delete("/speakers/groups/group-9", headers={"X-BEO-TOKEN": "secret"})

    assert (taken.status_code, unknown.status_code, gone.status_code) == (422, 422, 404)


@pytest.mark.asyncio
async def test_renaming_a_pair_through_the_speaker_route_keeps_the_members_names(
    tmp_path: Path,
) -> None:
    manager, _left, _right = bedroom(tmp_path)

    async with routes_app(manager) as client:
        response = await client.patch(
            "/speakers/group-1", json={"name": "Master"}, headers={"X-BEO-TOKEN": "secret"}
        )

    assert response.json()["name"] == "Master"
    assert manager.speakers["speaker-1"].status.name == "Bedroom L"


def registry_with_play_together(tmp_path: Path, saved: dict[str, list[dict[str, str]]]) -> Path:
    registry = tmp_path / "speakers.json"
    speakers = [
        ("speaker-1", "10.0.0.104", "Bedroom L"),
        ("speaker-2", "10.0.0.105", "Bedroom R"),
        ("speaker-3", "10.0.0.106", "Den"),
        ("speaker-4", "10.0.0.107", "Kitchen"),
    ]
    registry.write_text(
        json.dumps(
            [
                {"speaker_id": i, "host": host, "name": name,
                 **({"play_together": saved[i]} if i in saved else {})}
                for i, host, name in speakers
            ]
        ),
        encoding="utf-8",
    )
    return registry


def four_speakers(manager: SpeakerManager, *, off: tuple[str, ...] = ()) -> None:
    jids = {"speaker-1": JID_L, "speaker-2": JID_R, "speaker-3": JID_DEN, "speaker-4": "4@x.com"}
    for speaker_id, jid in jids.items():
        client = FakeClient(manager.speakers[speaker_id].display_name, jid)
        client.online = speaker_id not in off
        manager.speakers[speaker_id].client = client


@pytest.mark.asyncio
async def test_a_saved_play_together_with_one_speaker_becomes_a_pair_and_is_forgotten(
    tmp_path: Path,
) -> None:
    registry = registry_with_play_together(
        tmp_path, {"speaker-3": [{"jid": "4@x.com", "name": "Kitchen"}]}
    )
    manager = SpeakerManager((), registry, tmp_path / "groups.json")
    four_speakers(manager)

    await manager.set_up_groups()

    kinds = {g.group.name: (g.group.kind, g.group.speaker_ids) for g in manager.groups.values()}
    assert kinds == {
        "Bedroom": ("pair", ["speaker-1", "speaker-2"]),
        "Den + Kitchen": ("pair", ["speaker-3", "speaker-4"]),
    }
    assert "play_together" not in registry.read_text(encoding="utf-8")


@pytest.mark.asyncio
async def test_a_saved_play_together_with_several_speakers_becomes_a_group_led_by_its_owner(
    tmp_path: Path,
) -> None:
    registry = registry_with_play_together(
        tmp_path,
        {"speaker-3": [{"jid": "4@x.com"}, {"jid": JID_L}, {"jid": "5@elsewhere.com"}]},
    )
    manager = SpeakerManager((), registry, tmp_path / "groups.json")
    four_speakers(manager)

    await manager.set_up_groups()

    groups = [g.group for g in manager.groups.values() if g.group.kind == "group"]
    assert [(g.speaker_ids, g.kind) for g in groups] == [
        (["speaker-3", "speaker-4", "speaker-1"], "group")
    ]


@pytest.mark.asyncio
async def test_a_saved_play_together_waits_while_a_speaker_it_might_name_is_off(
    tmp_path: Path,
) -> None:
    registry = registry_with_play_together(
        tmp_path, {"speaker-3": [{"jid": "4@x.com"}, {"jid": JID_DEN.replace("1111", "9999")}]}
    )
    manager = SpeakerManager((), registry, tmp_path / "groups.json")
    four_speakers(manager, off=("speaker-4",))

    await manager.set_up_groups()

    assert [g.group.name for g in manager.groups.values()] == ["Bedroom"]
    assert "play_together" in registry.read_text(encoding="utf-8")


@pytest.mark.asyncio
async def test_the_play_together_routes_are_gone(tmp_path: Path) -> None:
    manager, _left, _right = bedroom(tmp_path)

    async with routes_app(manager) as client:
        read = await client.get("/speakers/speaker-1/play-together")
        write = await client.put(
            "/speakers/speaker-1/play-together",
            json={"peers": []},
            headers={"X-BEO-TOKEN": "secret"},
        )

    assert (read.status_code, write.status_code) == (404, 404)


@pytest.mark.asyncio
async def test_a_play_together_choice_between_speakers_already_paired_adds_no_group(
    tmp_path: Path,
) -> None:
    registry = registry_with_play_together(
        tmp_path,
        {"speaker-1": [{"jid": JID_R}], "speaker-2": [{"jid": JID_L}]},
    )
    manager = SpeakerManager((), registry, tmp_path / "groups.json")
    four_speakers(manager)
    manager.create_group(["speaker-1", "speaker-2"], "pair", "Bedroom")

    await manager.set_up_groups()

    assert [(g.group.name, g.group.kind) for g in manager.groups.values()] == [("Bedroom", "pair")]


@pytest.mark.asyncio
async def test_a_scene_saved_on_bedroom_l_plays_and_sets_volume_on_the_whole_pair(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager, left, right = bedroom(tmp_path)
    tidal = TidalService("", "US", tmp_path / "tidal-auth.json")
    monkeypatch.setattr(tidal, "collection_track_ids", AsyncMock(return_value=["1", "2"]))
    store = SceneStore(tmp_path / "scenes.json")
    now = datetime.now(UTC).isoformat()
    store.save(
        Scene(
            id="evening", name="Evening", created_at=now, updated_at=now,
            actions=[{"speaker_id": "speaker-1", "volume": 30}],
            music={"speaker_id": "speaker-1", "kind": "albums", "collection_id": "a", "title": "A"},
        )
    )
    app = FastAPI()
    hue = HueService(tmp_path / "hue.json", manager.resolve)
    app.include_router(create_scene_routes(store, manager, "secret", hue, tidal))

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        results = (await client.post("/scenes/evening/apply", headers={"X-BEO-TOKEN": "secret"})).json()
    await tidal.close()

    assert [item["status"] for item in results] == ["ok", "ok"]
    assert (left.volume, right.volume) == (30, 30)
    assert len(left.queued) == 2
    await manager.get("group-1")._join_task
    assert left.expanded == [JID_R]


# Scheduled scenes on the pair (VIVA-49 parts stereo-pair and scene-schedules: a scene saved on
# Bedroom L runs on Bedroom, and a scheduled run keeps music that plays). The stale follower is
# what the real Bedroom speakers reported after L stopped: R still started over Beolink on L.
def wake_up() -> Scene:
    now = datetime.now(UTC).isoformat()
    return Scene(
        id="wake-up", name="Wake up", created_at=now, updated_at=now,
        actions=[{"speaker_id": "speaker-1", "volume": 30}],
        music={"speaker_id": "speaker-1", "kind": "albums", "collection_id": "a", "title": "A"},
    )


async def run_on_schedule(manager: SpeakerManager, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    from beocontrol import main

    tidal = AsyncMock()
    tidal.collection_track_ids.return_value = ["1", "2"]
    monkeypatch.setattr(main, "manager", manager)
    monkeypatch.setattr(main, "hue", AsyncMock())
    monkeypatch.setattr(main, "tidal", tidal)
    return [result.status for result in await main.run_scheduled_scene(wake_up())]


@pytest.mark.asyncio
async def test_a_scheduled_scene_on_bedroom_l_starts_music_on_the_pair_past_a_stale_follower(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager, left, right = bedroom(tmp_path)
    left.source, left.state, left.listeners = "tidal", "stopped", {JID_R}
    right.source, right.state = "beolink", "started"

    statuses = await run_on_schedule(manager, monkeypatch)

    assert statuses == ["ok", "ok"]
    assert len(left.queued) == 2
    assert (left.volume, right.volume) == (30, 30)


@pytest.mark.asyncio
async def test_a_scheduled_scene_keeps_the_music_the_pair_plays_and_sets_its_volume(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager, left, right = bedroom(tmp_path)
    left.source, left.state, left.listeners = "tidal", "started", {JID_R}
    right.source, right.state = "beolink", "started"

    statuses = await run_on_schedule(manager, monkeypatch)

    assert statuses == ["ok", "skipped"]
    assert left.queued == []
    assert (left.volume, right.volume) == (30, 30)


@pytest.mark.asyncio
async def test_a_member_following_a_speaker_outside_the_pair_counts_as_playing(tmp_path: Path) -> None:
    manager, left, right = bedroom(tmp_path)
    left.source, left.state = "tidal", "stopped"
    right.source, right.state = "beolink", "started"

    assert await manager.get("group-1").is_playing() is True


JID_KITCHEN = "2222.1200222.22222222@products.bang-olufsen.com"


def downstairs(tmp_path: Path):
    """Den leads a saved group with Kitchen and Bedroom L; Bedroom R stays outside it."""
    manager, left, _right = bedroom(tmp_path)
    den = FakeClient("Den", JID_DEN, volume=10)
    kitchen = FakeClient("Kitchen", JID_KITCHEN, volume=40)
    den.followers[JID_KITCHEN], den.followers[JID_L] = kitchen, left
    manager.add("10.0.0.106", "Den").client = den
    manager.add("10.0.0.107", "Kitchen").client = kitchen
    group = manager.create_group(["speaker-3", "speaker-4", "speaker-1"], "group", "Downstairs")
    return manager, group, den, kitchen, left


@pytest.mark.asyncio
async def test_playing_on_a_room_group_starts_on_its_first_speaker_and_the_rest_join(
    tmp_path: Path,
) -> None:
    _manager, group, den, kitchen, left = downstairs(tmp_path)

    await group.play_tidal_track({"id": "7"})
    await group._join_task

    assert [item.uri for item in den.queued] == ["7"]
    assert kitchen.queued == [] and left.queued == []
    assert den.expanded == [JID_KITCHEN, JID_L]


@pytest.mark.asyncio
async def test_a_room_group_whose_leader_already_plays_joins_the_rest_at_once(
    tmp_path: Path,
) -> None:
    _manager, group, den, _kitchen, _left = downstairs(tmp_path)
    den.source, den.state = "tidal", "started"

    await group.playback_command("play")
    await asyncio.wait_for(group._join_task, timeout=1)

    assert den.expanded == [JID_KITCHEN, JID_L]
    assert den.queued == []


@pytest.mark.asyncio
async def test_a_group_can_be_renamed_and_its_members_and_leader_changed(tmp_path: Path) -> None:
    manager, _group, _den, _kitchen, _left = downstairs(tmp_path)

    async with routes_app(manager) as client:
        changed = await client.put(
            "/speakers/groups/group-2",
            json={"name": " Evening ", "speaker_ids": ["speaker-4", "speaker-3"]},
            headers={"X-BEO-TOKEN": "secret"},
        )

    assert changed.status_code == 200
    saved = json.loads((tmp_path / "groups.json").read_text(encoding="utf-8"))
    assert saved[-1] == {
        "id": "group-2", "name": "Evening", "kind": "group", "speaker_ids": ["speaker-4", "speaker-3"],
    }
    assert [m.speaker_id for m in manager.groups["group-2"].members] == ["speaker-4", "speaker-3"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "body", "status"),
    [
        ("group-2", {"name": "Solo", "speaker_ids": ["speaker-3", "speaker-3"]}, 422),
        ("group-2", {"name": "Ghost", "speaker_ids": ["speaker-3", "speaker-99"]}, 422),
        ("group-1", {"name": "Not a group", "speaker_ids": ["speaker-1", "speaker-2"]}, 404),
        ("group-9", {"name": "None", "speaker_ids": ["speaker-1", "speaker-2"]}, 404),
    ],
)
async def test_editing_a_group_refuses_one_speaker_unknown_speakers_pairs_and_unknown_groups(
    tmp_path: Path, path: str, body: dict, status: int
) -> None:
    manager, *_ = downstairs(tmp_path)

    async with routes_app(manager) as client:
        refused = await client.put(
            f"/speakers/groups/{path}", json=body, headers={"X-BEO-TOKEN": "secret"}
        )

    assert refused.status_code == status
    assert manager.groups["group-2"].group.name == "Downstairs"


@pytest.mark.asyncio
async def test_editing_or_leaving_needs_the_token(tmp_path: Path) -> None:
    manager, _group, _den, kitchen, _left = downstairs(tmp_path)

    async with routes_app(manager) as client:
        edit = await client.put(
            "/speakers/groups/group-2", json={"name": "X", "speaker_ids": ["speaker-3", "speaker-4"]}
        )
        leave = await client.post("/speakers/speaker-4/leave")

    assert (edit.status_code, leave.status_code) == (401, 401)
    assert "leave" not in kitchen.events and manager.groups["group-2"].group.name == "Downstairs"


@pytest.mark.asyncio
async def test_a_speaker_following_a_group_says_which_and_can_leave_it(tmp_path: Path) -> None:
    manager, _group, den, kitchen, _left = downstairs(tmp_path)
    den.source, den.state = "tidal", "started"
    kitchen.source, kitchen.state = "beolink", "started"

    async with routes_app(manager) as client:
        listed = {item["speaker_id"]: item for item in (await client.get("/speakers")).json()}
        left = await client.post("/speakers/speaker-4/leave", headers={"X-BEO-TOKEN": "secret"})
        after = {item["speaker_id"]: item for item in (await client.get("/speakers")).json()}

    assert listed["speaker-4"]["following"] == "Downstairs"
    assert listed["speaker-3"]["following"] is None
    assert left.status_code == 200 and kitchen.events == ["leave"]
    assert after["speaker-4"]["following"] is None


@pytest.mark.asyncio
async def test_nobody_follows_a_group_that_plays_nothing(tmp_path: Path) -> None:
    manager, _group, _den, kitchen, _left = downstairs(tmp_path)
    kitchen.source = "beolink"  # a leftover follower of something outside the group

    async with routes_app(manager) as client:
        listed = (await client.get("/speakers")).json()

    assert {item["following"] for item in listed if item["kind"] == "speaker"} == {None}


@pytest.mark.asyncio
async def test_scene_music_can_target_a_room_group_and_a_saved_grouping_is_kept(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager, group, den, kitchen, _left = downstairs(tmp_path)
    tidal = TidalService("", "US", tmp_path / "tidal-auth.json")
    monkeypatch.setattr(tidal, "collection_track_ids", AsyncMock(return_value=["1", "2"]))
    store = SceneStore(tmp_path / "scenes.json")
    now = datetime.now(UTC).isoformat()
    store.save(
        Scene(
            id="party", name="Party", created_at=now, updated_at=now,
            actions=[{
                "speaker_id": "group-2", "volume": 25,
                "grouping": {"leader_id": "speaker-3", "member_ids": ["speaker-4"]},
            }],
            music={"speaker_id": "group-2", "kind": "albums", "collection_id": "a", "title": "A"},
        )
    )
    app = FastAPI()
    hue = HueService(tmp_path / "hue.json", manager.resolve)
    app.include_router(create_scene_routes(store, manager, "secret", hue, tidal))

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        results = (await client.post("/scenes/party/apply", headers={"X-BEO-TOKEN": "secret"})).json()
    await tidal.close()
    await group._join_task

    assert [item["status"] for item in results] == ["ok", "ok"]
    assert len(den.queued) == 2 and kitchen.queued == []
    assert den.expanded == [JID_KITCHEN, JID_L]
    assert SceneStore(tmp_path / "scenes.json").get("party").actions[0].grouping.member_ids == ["speaker-4"]
