"""Intent: the web UI is an installable PWA (approved plan VIVA-13): a manifest, a root-scoped
service worker and icons, served by the hub."""

import json

import httpx
import pytest

from beocontrol.main import WEB_DIR, app


async def get(path: str) -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://hub") as client:
        return await client.get(path)


@pytest.mark.asyncio
async def test_service_worker_is_served_from_root_scope() -> None:
    response = await get("/sw.js")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/javascript")
    assert response.headers["service-worker-allowed"] == "/"
    assert response.headers["cache-control"] == "no-cache"


@pytest.mark.asyncio
async def test_service_worker_never_caches_hub_data_routes() -> None:
    body = (await get("/sw.js")).text

    assert "Hub unreachable" in body
    # Only the shell is precached; control and data routes are absent from it.
    for route in ('"/speakers', '"/scenes', '"/hue', '"/tidal'):
        assert route not in body


@pytest.mark.asyncio
async def test_manifest_makes_app_installable() -> None:
    response = await get("/static/manifest.webmanifest")
    manifest = json.loads(response.text)

    assert response.status_code == 200
    assert manifest["display"] == "standalone"
    assert manifest["start_url"] == "/"
    assert manifest["scope"] == "/"
    sizes = {(icon["sizes"], icon["purpose"]) for icon in manifest["icons"]}
    assert ("192x192", "any") in sizes
    assert ("512x512", "any") in sizes
    assert ("512x512", "maskable") in sizes


@pytest.mark.asyncio
async def test_manifest_icons_are_served_png() -> None:
    manifest = json.loads((WEB_DIR / "manifest.webmanifest").read_text(encoding="utf-8"))

    for icon in manifest["icons"]:
        response = await get(icon["src"])
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/png"
        assert response.content.startswith(b"\x89PNG")


@pytest.mark.asyncio
async def test_index_links_manifest_and_registers_worker() -> None:
    html = (await get("/")).text

    assert 'rel="manifest" href="/static/manifest.webmanifest"' in html
    assert 'name="theme-color"' in html
    assert 'register("/sw.js"' in html


def test_service_worker_shell_files_exist() -> None:
    import re

    shell = re.search(r"const SHELL = \[(.*?)\];", (WEB_DIR / "sw.js").read_text(encoding="utf-8"), re.DOTALL)
    assert shell
    for path in re.findall(r'"([^"]+)"', shell.group(1)):
        target = WEB_DIR / path.removeprefix("/static/") if path != "/" else WEB_DIR / "index.html"
        assert target.is_file(), path


def test_service_worker_precaches_every_script_and_style_the_page_loads() -> None:
    import re

    html = (WEB_DIR / "index.html").read_text(encoding="utf-8")
    worker = (WEB_DIR / "sw.js").read_text(encoding="utf-8")
    loaded = re.findall(r'(?:src|href)="(/static/[^"?]+\.(?:js|css))', html)

    assert loaded
    for path in loaded:
        assert f'"{path}"' in worker, path
