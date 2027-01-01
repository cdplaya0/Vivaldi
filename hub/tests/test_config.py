"""Intent: data paths live in config with a BEO_DATA_DIR env override."""
from pathlib import Path

from beocontrol.config import get_settings


def test_default_data_dir_is_project_data(monkeypatch):
    monkeypatch.delenv("BEO_DATA_DIR", raising=False)
    monkeypatch.delenv("BEO_SCENES_FILE", raising=False)
    s = get_settings()
    root = Path(__file__).resolve().parents[2]
    assert s.speakers_file == root / "data" / "speakers.json"
    assert s.groups_file == root / "data" / "groups.json"
    assert s.scenes_file == root / "data" / "scenes.json"


def test_data_dir_override_moves_every_file(monkeypatch, tmp_path):
    monkeypatch.setenv("BEO_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("BEO_SCENES_FILE", raising=False)
    s = get_settings()
    base = tmp_path.resolve()
    assert s.scenes_file == base / "scenes.json"
    assert s.speakers_file == base / "speakers.json"
    assert s.groups_file == base / "groups.json"
    assert s.hue_file == base / "hue.json"
    assert s.bpm_file == base / "bpm.json"
    assert s.tidal_auth_file == base / "tidal-auth.json"


def test_scenes_file_override_wins(monkeypatch, tmp_path):
    monkeypatch.setenv("BEO_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BEO_SCENES_FILE", str(tmp_path / "x.json"))
    assert get_settings().scenes_file == tmp_path / "x.json"
