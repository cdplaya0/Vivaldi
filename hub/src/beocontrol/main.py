from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .api.routes_hue import create_hue_routes
from .api.routes_scenes import create_scene_routes
from .api.routes_sleep_timer import create_sleep_timer_routes
from .api.routes_speakers import create_speaker_routes
from .api.routes_tidal import create_tidal_routes
from .bpm import BpmLookup
from .config import get_settings
from .hue import HueService
from .scenes.apply import SceneResult, run_scene
from .scenes.models import Scene
from .scenes.schedule import SceneScheduler
from .scenes.store import SceneStore
from .sleep_timer import SleepTimer
from .speakers import SpeakerManager
from .tidal import TidalService

settings = get_settings()
store = SceneStore(settings.scenes_file)
manager = SpeakerManager(
    settings.speaker_hosts,
    settings.speakers_file,
    settings.groups_file,
)
tidal = TidalService(
    settings.tidal_client_id,
    settings.tidal_country_code,
    settings.tidal_auth_file,
)
hue = HueService(
    settings.hue_file,
    manager.resolve,
    bpm_lookup=BpmLookup(tidal.track_isrc, settings.bpm_file),
)
sleep_timers = SleepTimer()


async def run_scheduled_scene(scene: Scene) -> list[SceneResult]:
    # resolve, not get: a scene saved on Bedroom L before the pair must run on the pair.
    return await run_scene(
        scene, manager.resolve, manager.apply_grouping, hue, tidal, keep_playing_music=True
    )


scheduler = SceneScheduler(store, run_scheduled_scene)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    hue.start()
    # Pairs by saved name even for a speaker that is off; only a Play together choice that
    # names an unreachable speaker waits for the next start.
    await manager.set_up_groups()
    scheduler.start()
    yield
    await scheduler.close()
    await sleep_timers.close()
    await hue.close()
    await tidal.close()


app = FastAPI(title="Vivaldi", version="0.1.0", lifespan=lifespan)
app.include_router(create_speaker_routes(manager, settings.api_token))
app.include_router(create_sleep_timer_routes(sleep_timers, manager, settings.api_token))
app.include_router(create_scene_routes(store, manager, settings.api_token, hue, tidal, scheduler))
app.include_router(create_tidal_routes(tidal, manager, settings.api_token))
app.include_router(create_hue_routes(hue, settings.api_token))

WEB_DIR = Path(__file__).with_name("web")
app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")


@app.get("/sw.js", include_in_schema=False)
async def service_worker():
    # Served from the root so its scope covers "/"; a copy under /static/ could only control /static/.
    return FileResponse(
        WEB_DIR / "sw.js",
        media_type="text/javascript",
        headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-cache"},
    )


@app.get("/", include_in_schema=False)
async def index():
    return FileResponse(WEB_DIR / "index.html")
