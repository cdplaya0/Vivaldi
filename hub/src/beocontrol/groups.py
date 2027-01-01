"""Saved speaker groups: the data file and the naming rules for stereo pairs."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

GroupKind = Literal["pair", "group"]

# The separator is required so a name such as "Hotel" is not read as "Hote" plus L.
_SIDE_SUFFIX = re.compile(r"^(?P<stem>.+?)[\s_-]+(?P<side>L|R|Left|Right)$", re.IGNORECASE)


@dataclass
class SpeakerGroup:
    group_id: str
    name: str
    kind: GroupKind
    # The leader comes first; a group acts on the first member that is online.
    speaker_ids: list[str]

    def as_json(self) -> dict[str, object]:
        return {
            "id": self.group_id,
            "name": self.name,
            "kind": self.kind,
            "speaker_ids": list(self.speaker_ids),
        }


def stereo_side(name: str | None) -> tuple[str, str] | None:
    """The stem and side ("left" or "right") of a name ending in L, R, Left or Right."""
    match = _SIDE_SUFFIX.match((name or "").strip())
    if match is None:
        return None
    side = "left" if match["side"].lower() in ("l", "left") else "right"
    return match["stem"].strip(), side


def stereo_pair_name(first: str | None, second: str | None) -> str | None:
    """The shared name when two speaker names differ only by a trailing L and R."""
    one, two = stereo_side(first), stereo_side(second)
    if one is None or two is None:
        return None
    if one[0].casefold() != two[0].casefold() or one[1] == two[1]:
        return None
    return one[0]


def is_left(name: str | None) -> bool:
    side = stereo_side(name)
    return side is not None and side[1] == "left"


def _read_json(path: Path) -> object:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None


def _write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(temp, path)


class GroupStore:
    """data/groups.json, plus the pairs a person split so a restart does not pair them again."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.split_path = path.with_suffix(".split.json")

    def load(self) -> list[SpeakerGroup]:
        raw = _read_json(self.path) if self.path.exists() else None
        groups: list[SpeakerGroup] = []
        for item in raw if isinstance(raw, list) else []:
            if not isinstance(item, dict):
                continue
            ids = item.get("speaker_ids")
            if (
                not isinstance(item.get("id"), str)
                or not isinstance(item.get("name"), str)
                or item.get("kind") not in ("pair", "group")
                or not isinstance(ids, list)
                or not all(isinstance(speaker_id, str) for speaker_id in ids)
            ):
                continue
            groups.append(SpeakerGroup(item["id"], item["name"], item["kind"], list(ids)))
        return groups

    def save(self, groups: list[SpeakerGroup]) -> None:
        _write_json(self.path, [group.as_json() for group in groups])

    def load_split(self) -> set[frozenset[str]]:
        raw = _read_json(self.split_path) if self.split_path.exists() else None
        return {
            frozenset(item)
            for item in (raw if isinstance(raw, list) else [])
            if isinstance(item, list) and len(item) == 2 and all(isinstance(i, str) for i in item)
        }

    def save_split(self, split: set[frozenset[str]]) -> None:
        _write_json(self.split_path, sorted(sorted(pair) for pair in split))
