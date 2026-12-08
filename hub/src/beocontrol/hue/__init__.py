"""Philips Hue bridge pairing, scenes, triggers and music-synced lighting."""

from .color import extract_palette, hex_to_rgb, rgb_to_xy, validate_bridge_host
from .models import (
    HueError,
    HuePairingError,
    ScheduleEntry,
    SyncConfig,
    SyncTarget,
    TriggerConfig,
)
from .service import HueService

__all__ = [
    "HueError",
    "HuePairingError",
    "HueService",
    "ScheduleEntry",
    "SyncConfig",
    "SyncTarget",
    "TriggerConfig",
    "extract_palette",
    "hex_to_rgb",
    "rgb_to_xy",
    "validate_bridge_host",
]
