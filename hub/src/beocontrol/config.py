from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv


@dataclass(frozen=True)
class Settings:
    speaker_hosts: tuple[str, ...]
    api_token: str
    scenes_file: Path
    tidal_client_id: str
    tidal_country_code: str
    tidal_auth_file: Path


def get_settings() -> Settings:
    load_dotenv()
    raw_hosts = os.getenv("BEO_SPEAKER_HOSTS", os.getenv("BEO_SPEAKER_HOST", ""))
    hosts = tuple(host.strip() for host in raw_hosts.split(",") if host.strip())
    hub_dir = Path(__file__).resolve().parents[2]
    project_root = hub_dir.parent
    scenes_value = os.getenv("BEO_SCENES_FILE", "../data/scenes.json")
    scenes_path = Path(scenes_value)
    if not scenes_path.is_absolute():
        scenes_path = (hub_dir / scenes_path).resolve()
        if not scenes_path.exists() and scenes_value == "../data/scenes.json":
            scenes_path = project_root / "data" / "scenes.json"
    return Settings(
        speaker_hosts=hosts,
        api_token=os.getenv("BEO_API_TOKEN", ""),
        scenes_file=scenes_path,
        tidal_client_id=os.getenv("BEO_TIDAL_CLIENT_ID", ""),
        tidal_country_code=os.getenv("BEO_TIDAL_COUNTRY_CODE", "US"),
        tidal_auth_file=project_root / "data" / "tidal-auth.json",
    )
