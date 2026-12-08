from __future__ import annotations

import colorsys
import io
import ipaddress

from PIL import Image

from .models import HueError

PALETTE_SIZE = 3

def rgb_to_xy(red: int, green: int, blue: int) -> tuple[float, float]:
    """Convert sRGB to CIE xy using the Hue wide-gamut conversion."""

    def linear(channel: int) -> float:
        value = channel / 255
        return ((value + 0.055) / 1.055) ** 2.4 if value > 0.04045 else value / 12.92

    r, g, b = linear(red), linear(green), linear(blue)
    x = r * 0.664511 + g * 0.154324 + b * 0.162028
    y = r * 0.283881 + g * 0.668433 + b * 0.047685
    z = r * 0.000088 + g * 0.072310 + b * 0.986039
    total = x + y + z
    if total == 0:
        return 0.3127, 0.3290
    return round(x / total, 4), round(y / total, 4)


def extract_palette(image_bytes: bytes, size: int = PALETTE_SIZE) -> list[str]:
    """Pick up to `size` vivid, distinct colors from album art as #rrggbb strings."""
    with Image.open(io.BytesIO(image_bytes)) as source:
        image = source.convert("RGB").resize((48, 48))
    quantized = image.quantize(colors=8, method=Image.Quantize.MEDIANCUT)
    palette = quantized.getpalette() or []
    candidates: list[tuple[float, float, tuple[int, int, int]]] = []
    for count, index in quantized.getcolors() or []:
        rgb = tuple(palette[index * 3 : index * 3 + 3])
        hue, saturation, value = colorsys.rgb_to_hsv(*(channel / 255 for channel in rgb))
        if value < 0.15:
            continue
        # Favor common colors, but let saturated ones beat large muddy areas.
        candidates.append((count * (0.2 + saturation) ** 2, hue, rgb))
    if not candidates:
        return ["#ffb46b"]
    candidates.sort(reverse=True)
    chosen: list[tuple[float, tuple[int, int, int]]] = []
    for _score, hue, rgb in candidates:
        distance_ok = all(
            min(abs(hue - other), 1 - abs(hue - other)) > 0.06 for other, _ in chosen
        )
        if distance_ok:
            chosen.append((hue, rgb))
        if len(chosen) == size:
            break
    return ["#{:02x}{:02x}{:02x}".format(*rgb) for _hue, rgb in chosen]


def hex_to_rgb(value: str) -> tuple[int, int, int]:
    return int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16)


def validate_bridge_host(host: str) -> str:
    try:
        address = ipaddress.ip_address(host.strip())
    except ValueError as exc:
        raise HueError("Enter the bridge's IP address, for example 192.168.1.20") from exc
    if not address.is_private:
        raise HueError("The bridge must be on your local network")
    return str(address)
