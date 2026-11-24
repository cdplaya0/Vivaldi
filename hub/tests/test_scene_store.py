from datetime import UTC, datetime
from pathlib import Path

from beocontrol.scenes.models import Scene
from beocontrol.scenes.store import SceneStore


def test_save_get_delete(tmp_path: Path) -> None:
    now = datetime.now(UTC)
    store = SceneStore(tmp_path / "scenes.json")
    scene = Scene(id="evening", name="Evening", created_at=now, updated_at=now)

    assert store.save(scene).id == "evening"
    assert store.get("evening") is not None
    assert store.delete("evening") is True
    assert store.get("evening") is None
