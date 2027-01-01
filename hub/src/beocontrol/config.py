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
    speakers_file: Path
    groups_file: Path
    hue_file: Path
    bpm_file: Path


def get_settings() -> Settings:
    load_dotenv()
    raw_hosts = os.getenv("BEO_SPEAKER_HOSTS", os.getenv("BEO_SPEAKER_HOST", ""))
    hosts = tuple(host.strip() for host in raw_hosts.split(",") if host.strip())
    project_root = Path(__file__).resolve().parents[3]
    data_dir = Path(os.getenv("BEO_DATA_DIR") or project_root / "data").expanduser().resolve()
    scenes_value = os.getenv("BEO_SCENES_FILE")
    # A relative BEO_SCENES_FILE is resolved against the hub directory, as it was before
    # BEO_DATA_DIR existed, so existing .env files keep working.
    scenes_path = (
        (project_root / "hub" / scenes_value).resolve()
        if scenes_value
        else data_dir / "scenes.json"
    )
    return Settings(
        speaker_hosts=hosts,
        api_token=os.getenv("BEO_API_TOKEN", ""),
        scenes_file=scenes_path,
        tidal_client_id=os.getenv("BEO_TIDAL_CLIENT_ID", ""),
        tidal_country_code=os.getenv("BEO_TIDAL_COUNTRY_CODE", "US"),
        tidal_auth_file=data_dir / "tidal-auth.json",
        speakers_file=data_dir / "speakers.json",
        groups_file=data_dir / "groups.json",
        hue_file=data_dir / "hue.json",
        bpm_file=data_dir / "bpm.json",
    )
