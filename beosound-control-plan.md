# Beosound Control: Project Plan

Vivaldi is a personal, independent app to control a Bang & Olufsen Beosound Balance using saved **Scenes** (volume, source, sound settings, multiroom grouping). Runs as a local hub on the computer with a web UI, plus an Android client for a Pixel 6a. Streaming source: Tidal.

This project is not affiliated with Bang & Olufsen. "Bang & Olufsen" and "Mozart" are trademarks of Bang & Olufsen a/s.

---

**Status:** The hub (scenes, speaker control and discovery, Tidal, Philips Hue light sync and scene triggers) is implemented. The Android app is discovery-only so far. Phase 0 findings, Syncthing sync, global hotkeys, themes and suggestions are not done. The checkboxes below track those phases and the README describes current behavior.

## 1. Goals

- Control one or more Mozart-platform speakers from a computer and an Android phone.
- Save and recall Scenes with one action (tap, widget, hotkey, or HTTP call).
- Keep everything local. No cloud account required.
- Night Mode and a small set of themes.
- Optional, transparent suggestions later. The app never acts without user input.

## 2. Non-goals (for now)

- Browsing Tidal beyond search, detail pages and playback control (Tidal search, detail pages, Up Next and playback are implemented; see section 7, Phase 4).
- Public distribution or App Store / Play Store release.
- Support for speakers outside the official Mozart API list.
- Internet-facing access. The hub is LAN-only.

## 3. Hardware and environment

| Item | Details |
|---|---|
| Speaker | Bang & Olufsen Beosound Balance (Mozart platform) |
| Phone | Google Pixel 6a (Android) |
| Computer | Windows or Linux desktop, runs the hub |
| Streaming | Tidal |
| Network | All devices on the same Wi-Fi/LAN |

## 4. Architecture

```
            ┌──────────────────────────┐
            │  Computer: Hub (Python)  │
            │  FastAPI + mozart-api    │
            │  - speaker connection    │
            │  - scene store (JSON)    │
            │  - web UI at :8000       │
            └──────────┬───────────────┘
                       │ REST + WebSocket (LAN)
                       ▼
            ┌──────────────────────────┐
            │  Beosound Balance        │
            └──────────▲───────────────┘
                       │ REST + WebSocket (LAN)
            ┌──────────┴───────────────┐
            │  Pixel 6a: Android app   │
            │  Kotlin + Jetpack Compose│
            │  generated API client    │
            └──────────────────────────┘

  scenes.json  <── synced via Syncthing ──>  Android app storage
```

Decisions:

- The **hub is the source of truth for scenes** on the computer. The Android app can talk to the speaker directly on Wi-Fi.
- The **Mozart OpenAPI spec** is the contract. Generate Kotlin client code from it; use the Python `mozart-api` package in the hub.
- **Scenes are stored as JSON**, so both clients read the same format.

## 5. Repository layout

```
beosound-control/
├── README.md
├── beosound-control-plan.md   # this file
├── hub/                       # Python service
│   ├── pyproject.toml
│   ├── src/beocontrol/
│   │   ├── __init__.py
│   │   ├── config.py          # settings, speaker IPs, token
│   │   ├── speakers.py        # connection, state cache, queue access
│   │   ├── discovery.py       # speaker discovery
│   │   ├── tidal.py           # Tidal OAuth, search, catalog
│   │   ├── hue.py             # Philips Hue sync and scene triggers
│   │   ├── bpm.py             # beat/BPM data
│   │   ├── scenes/
│   │   │   ├── models.py      # Scene, SceneAction (pydantic)
│   │   │   ├── store.py       # load/save scenes.json
│   │   │   └── apply.py       # apply scene, per-speaker results
│   │   ├── api/
│   │   │   ├── routes_speakers.py
│   │   │   ├── routes_scenes.py
│   │   │   ├── routes_tidal.py
│   │   │   └── routes_hue.py
│   │   └── web/               # static UI (index.html, app.js, scenes.js, tidal-*.js, hue.js)
│   ├── tests/
│   └── scripts/
│       └── phase0_check.py    # discovery + state + Tidal source check
├── android/                   # Kotlin, Jetpack Compose
│   ├── app/
│   └── api-client/            # generated from OpenAPI spec
├── spec/
│   └── mozart-api/            # planned: pinned copy of the OpenAPI YAML (not yet added)
├── data/
│   └── scenes.json            # example / local data (gitignored in real use)
└── .vscode/
    ├── settings.json
    ├── extensions.json
    └── launch.json
```

## 6. Data model

Scenes file (`data/scenes.json`):

```json
{
  "version": 1,
  "updated_at": "2026-11-22T19:00:00Z",
  "scenes": [
    {
      "id": "evening-vinyl",
      "name": "Evening Listening",
      "created_at": "2026-11-22T19:00:00Z",
      "actions": [
        {
          "speaker_id": "balance-living",
          "volume": 35,
          "source": "tidal",
          "sound": { "bass": 0, "treble": 0 },
          "fade_seconds": 3
        }
      ]
    }
  ]
}
```

Rules:

- `id` is a stable slug. `name` can change without breaking references.
- `apply` is idempotent and returns a per-speaker result: `ok`, `offline`, or `error` with a message.
- If a speaker is offline, the other actions still run.
- Sync conflicts use last-write-wins per scene, based on `updated_at`.

## 7. Phases and tasks

Each phase ends with something runnable. Check items off as you go.

### Phase 0: Verify on hardware (about 1 week)

- [ ] Clone or download the official Mozart OpenAPI spec from `bang-olufsen/mozart-open-api` into `spec/mozart-api/`.
- [ ] Install `mozart-api` in a virtualenv and confirm the Balance answers on the LAN.
- [ ] Write `hub/scripts/phase0_check.py`:
  - [ ] Read the speaker's name, software version, volume, and current source.
  - [ ] Set volume and restore it.
  - [ ] List available sources and report whether Tidal appears and is controllable.
  - [ ] Subscribe to the WebSocket and print three state-change events.
- [ ] Record results in `docs/phase0-findings.md`, including anything that doesn't work.
- [ ] Confirm the Pixel 6a can reach the speaker's IP on the same network.

**Exit criteria:** You can read and change volume and source from a script, and you know the Tidal limitations.

### Phase 1: Hub core and web UI (2 to 3 weeks)

- [ ] `config.py`: load speaker IP(s) and access token from `.env` (python-dotenv).
- [ ] `speakers.py`: connect, keep a state cache, reconnect on failure.
- [ ] `events.py`: WebSocket listener that updates the cache.
- [ ] FastAPI routes:
  - [ ] `GET /speakers` and `GET /speakers/{id}`
  - [ ] `POST /speakers/{id}/volume`
  - [ ] `POST /speakers/{id}/source`
  - [ ] `GET /scenes`, `POST /scenes`, `PUT /scenes/{id}`, `DELETE /scenes/{id}`
  - [ ] `POST /scenes/{id}/apply`
  - [ ] `POST /scenes/capture` (snapshot current state into a new scene)
- [ ] Static web UI served from `/`: live status, volume slider, source buttons, scene list with apply and capture.
- [ ] Access token required on all write endpoints. Bind to `0.0.0.0` only on the LAN; document the firewall rule.
- [ ] Unit tests for scene models, store, and apply logic (mock the speaker client).

**Exit criteria:** From a browser on the computer, you can see live state, change volume, and apply a saved scene.

### Phase 2: Android app (3 to 4 weeks)

- [ ] Generate the API client from `spec/mozart-api/` into `android/api-client/`.
- [ ] Project setup: Kotlin, Jetpack Compose, Material 3, Hilt or manual DI, DataStore for settings.
- [ ] Speaker screen: live volume, source, playback state.
- [ ] Scene list: apply, capture current state, edit name.
- [ ] Settings: speaker IP, optional hub URL and token.
- [ ] Home-screen widget with three pinned scenes.
- [ ] App shortcuts (long-press the app icon) for pinned scenes.

**Exit criteria:** On the Pixel 6a, you can apply a scene from the widget and see the speaker respond.

### Phase 3: Sync (1 to 2 weeks)

- [ ] Install Syncthing on the computer and on the Pixel 6a. Share the `scenes.json` folder.
- [ ] Hub watches `scenes.json` and reloads on change.
- [ ] Android app reads the same file, or uses a copy synced into app storage (decide and document which).
- [ ] Conflict test: edit the same scene on both devices and confirm the newer `updated_at` wins.
- [ ] Add JSON export and import in the web UI.

**Exit criteria:** A scene created on the computer appears on the phone within a minute.

### Phase 4: Tidal (research, then about 2 weeks)

- [x] Register an official Tidal API client and configure its client ID for OAuth PKCE.
- [x] Search the Tidal catalog from the hub using the official API and display track metadata/artwork.
- [x] Select a track and enqueue/play it through the Mozart Tidal source.
- [x] Add current-track artwork and standard play, pause, next, previous, and stop controls.
- [x] Store access/refresh tokens locally; never store the user's Tidal password.
- [ ] Verify OAuth, search, artwork, and playback on the Balance; document remaining API limitations in `docs/tidal.md`.

**Exit criteria:** Documented and tested baseline. Stretch goal is optional.

### Phase 5: Triggers (1 to 2 weeks)

- [ ] Hub: `POST /scenes/{id}/apply` is callable from any local tool. Document the URLs and token.
- [ ] Computer: global hotkeys (`pynput` or `keyboard` package), and/or a Stream Deck plugin.
- [ ] Pixel: Google Assistant or Gemini routines, Tasker or Automate tasks, and NFC tag support.
- [ ] Browser bookmarks for common scenes.

**Exit criteria:** At least three different triggers work for one scene.

### Phase 6: Interface and themes (2 to 3 weeks)

- [ ] Define theme tokens (surface, text, accent, muted, danger) as JSON in `hub/src/beocontrol/web/themes/` and `android/app/src/main/res/` or a theme module.
- [ ] Ship three themes first: Silver, Gold, Titanium-inspired.
- [ ] Night Mode: black and dark red, reduced brightness, no bright whites.
- [ ] Accessibility: 48 dp touch targets, content descriptions, WCAG AA contrast.

**Exit criteria:** Same theme appears consistently in the web UI and the Android app.

### Phase 7: Suggestions (optional, later)

- [ ] Log scene usage locally (time of day, weekday, scene id). Store in SQLite.
- [ ] Rule-based suggestion: show "You often play Evening Listening around 7 pm" on the dashboard.
- [ ] Suggestion is dismissible and never triggers an action on its own.
- [ ] Only consider an on-device model (TensorFlow Lite or ONNX) if the rules are not enough.

**Exit criteria:** Suggestions appear, can be dismissed, and never change speaker state.

## 8. Known risks

| Risk | Mitigation |
|---|---|
| Tidal not controllable via Mozart API | Scenes control everything else; Tidal playback stays in the Tidal app. Decide in Phase 0. |
| Firmware update changes the API | Pin the spec version in `spec/`. Keep a Phase 0 script as a regression check. |
| Speaker IP changes (DHCP) | Give the Balance a DHCP reservation on your router, or use mDNS discovery. |
| Hub offline when phone is away | Expected. Phone talks to speaker directly for basic control. Optional always-on hub later. |
| Tokens or LAN exposure | Token on all write routes; never port-forward; keep `.env` out of git. |

## 9. Development setup in VS Code

### Recommended extensions (`.vscode/extensions.json`)

```json
{
  "recommendations": [
    "ms-python.python",
    "charliermarsh.ruff",
    "ms-python.debugpy",
    "mathiasfrohlich.Kotlin",
    "fwcd.kotlin",
    "redhat.vscode-yaml",
    "yzhang.markdown-all-in-one",
    "ms-azuretools.vscode-docker"
  ]
}
```

### Python hub setup

```bash
cd hub
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -e ".[dev]"          # fastapi, uvicorn, mozart-api, pydantic, python-dotenv, pytest, ruff
uvicorn beocontrol.main:app --reload --host 0.0.0.0 --port 8000
```

### Environment file (`hub/.env`, never commit)

```
BEO_SPEAKER_HOST=192.168.1.50
BEO_API_TOKEN=change-me-to-a-long-random-string
BEO_SCENES_FILE=../data/scenes.json
```

### Android setup

- Open `android/` in Android Studio (VS Code can edit the Kotlin files, but use Android Studio for builds and the emulator).
- Enable USB debugging on the Pixel 6a, or use wireless debugging.

## 10. Conventions

- Python: formatted and linted with `ruff`, typed with pydantic models, tests with `pytest`.
- Kotlin: standard Android style, ViewModels per screen, no network calls on the main thread.
- Commits: small, one feature or fix each. Use conventional prefixes (`feat:`, `fix:`, `docs:`, `chore:`).
- Document every decision that depends on speaker behavior in `docs/phase0-findings.md`.

## 11. Open questions

- [ ] Does the Balance's queue API support native per-item queue edits? Today the hub rebuilds the Tidal queue (up to 100 tracks) for Up Next edits; selecting Tidal tracks directly works.
- [ ] Should the Android app talk to the speaker directly, or always go through the hub when it's reachable?
- [ ] Which scene fields are worth supporting beyond volume and source (balance, sound presets, grouping)?
- [ ] Do you want an always-on hub (Raspberry Pi, NAS) so phone control works while the computer is off?
