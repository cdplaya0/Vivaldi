from __future__ import annotations

import asyncio
import os
from pathlib import Path

from dotenv import load_dotenv
from mozart_api import MozartClient
from mozart_api.models import VolumeLevel


def summarize(value: object) -> str:
    if value is None:
        return "None"
    return str(value).replace("\n", " ")


async def main() -> int:
    load_dotenv(Path(__file__).parents[1] / ".env")
    hosts = [
        host.strip()
        for host in os.getenv("BEO_SPEAKER_HOSTS", os.getenv("BEO_SPEAKER_HOST", "")).split(",")
        if host.strip()
    ]
    if not hosts:
        print("Set BEO_SPEAKER_HOSTS or BEO_SPEAKER_HOST in hub/.env")
        return 2

    for host in hosts:
        print(f"\n== Speaker {host} ==")
        client = MozartClient(host)
        try:
            product = await client.get_product_state()
            print("Product:", summarize(product))
        except Exception as exc:  # noqa: BLE001 - report each hardware probe independently
            print("Product read failed:", exc)

        try:
            original = await client.get_current_volume()
            level_value = getattr(original, "level", None)
            level = getattr(level_value, "level", level_value)
            print("Volume:", summarize(level))
            if isinstance(level, int):
                restore = VolumeLevel(level=level)
                test_level = max(0, level - 1)
                await client.set_current_volume_level(VolumeLevel(level=test_level))
                await client.set_current_volume_level(restore)
                print("Volume set/restore: OK")
        except Exception as exc:  # noqa: BLE001 - report each hardware probe independently
            print("Volume check failed:", exc)

        try:
            sources = await client.get_available_sources()
            print("Available sources:", summarize(sources))
        except Exception as exc:  # noqa: BLE001 - report each hardware probe independently
            print("Source listing failed:", exc)

        try:
            product = await client.get_product_state()
            playback = getattr(product, "playback", None)
            source = getattr(playback, "source", None)
            print("Active source:", summarize(getattr(source, "name", source)))
        except Exception as exc:  # noqa: BLE001 - report each hardware probe independently
            print("Active source read failed:", exc)

        try:
            group = await client.get_speakergroup_active()
            print("Active speaker group:", summarize(group))
        except Exception as exc:  # noqa: BLE001 - report each hardware probe independently
            print("Speaker group read failed:", exc)

        print("WebSocket: attempting notification connection...")
        try:
            await client.connect_notifications()
            await asyncio.sleep(5)
            client.disconnect_notifications()
            print("WebSocket: connected/disconnected; three state-change events may need manual verification")
        except Exception as exc:  # noqa: BLE001 - report each hardware probe independently
            print("WebSocket failed:", exc)
        finally:
            await client.close_api_client()

    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
