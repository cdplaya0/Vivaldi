# Vivaldi

Vivaldi is a local FastAPI hub and web UI for Bang & Olufsen Mozart-platform speakers.

## Start the hub

Run these commands from the project root:

```powershell
cd hub
Copy-Item .env.example .env
# Edit .env with the Balance IP and a strong API token
python -m pip install -e ".[dev]"
python -m uvicorn beocontrol.main:app --reload --host 0.0.0.0 --port 8000
```

Open `http://localhost:8000`.

## Speaker discovery

The hub can detect speakers by mDNS and scan the local `/24` Wi-Fi/LAN subnet.
Open the web UI and use **Detect speakers on Wi-Fi/LAN**.

Write routes (anything that changes state) require the `X-BEO-TOKEN` header, checked in
constant time by one shared dependency. Read-only routes stay open because the hub is a
LAN service. Discovered speakers can be added with the write-token; entries are persisted in
`data/speakers.json`.

On Android 12 and newer, Bluetooth discovery requires `BLUETOOTH_SCAN` and
`BLUETOOTH_CONNECT`; older devices require location access. Bluetooth discovery
finds nearby devices, while Mozart API control still requires the speaker IP and
LAN/Wi-Fi connectivity.

The Android app includes Wi-Fi/LAN discovery using both local DNS-SD/mDNS
and a bounded `/24` subnet probe. Detected hosts can populate the Speaker IP
field directly; discovery does not require entering an IP manually.

## Interface design

The web UI takes direction from the public Bang & Olufsen storefront: a
full-bleed cinematic hero, restrained centered navigation, warm light editorial
sections, large quiet typography, generous whitespace, subtle materials, and
minimal outlined controls. Speaker controls, album art, and scenes remain
functional and readable within that treatment. The design is an independent
interpretation; it does not use B&O logos, product photography, or imply
affiliation.

BeoSupreme is a proprietary brand typeface and is not bundled here. The apps
use platform/system typography instead.

## Hardware verification

From the project root:

```powershell
cd hub
python scripts/phase0_check.py
```

Record confirmed behavior locally in `docs/phase0-findings.md`; it is not tracked by Git.

## Tidal search and playback

The hub uses Tidal's official OpenAPI and OAuth PKCE authorization flow. Create
a Tidal developer API client and register this exact redirect URI:

```text
http://localhost:8000/tidal/callback
```

Set its client ID in `hub/.env`:

```env
BEO_TIDAL_CLIENT_ID=your-tidal-client-id
BEO_TIDAL_COUNTRY_CODE=US
```

Restart the hub, open it on the hub computer, and select **Connect Tidal**.
Tidal access and refresh tokens are stored locally in the gitignored
`data/tidal-auth.json`. The hub never asks for or stores your Tidal password.
Search and select a track, then use the play controls and artwork panel. Choose
Albums or Playlists in the search drawer to find those too; Play starts the
first track and queues the rest (up to 100 tracks), while Queue appends all of
them. The
speaker-side queue/play command support uses Mozart's Tidal source.
Select an artist or album name in Now Playing or search results to view available
Tidal information. Artist biographies are not available through this API.
**Repeat song** uses the selected speaker's native queue setting and remains
active without this page open. Enabling it replaces repeat-all; turning it off
sets repeat to none. Other queue settings are preserved.
**Up Next** shows the selected speaker's queue, with shuffle and repeat-all
controls. Search results can be added to that queue; Next and Previous follow
the speaker's queue rather than the browser's search results. The list shows
up to 50 upcoming entries and reports when it is incomplete. The Up Next dialog
can move, remove and jump to tracks only when the whole queue is visible, every
entry is a Tidal track and the queue was read completely; the hub does this by
rebuilding the speaker's Tidal queue, as the speaker has no per-item edit call.
**Swipe mode** shows the current track and neighboring queue entries with artwork.
Swipe left to play the next track or right to play the previous track. Shuffle
and repeat can change the actual playback order.

To save tracks to your Tidal collection or create and add tracks to playlists,
reconnect Tidal when prompted so the account can grant collection and playlist
access. These write actions also require the hub control token saved on the
System page.

The OAuth callback uses `localhost`, so complete account connection in a browser
on the hub computer rather than from the Android phone.

## Install on Android (PWA over HTTPS)

Chrome on Android only installs a web app, with its own window and service worker,
from an HTTPS origin. The hub serves plain HTTP, so put Tailscale Serve in front of it.
This keeps the hub private to your tailnet; do not use Funnel or port-forward.

1. Install Tailscale on the hub computer and on the phone, signed in to the same tailnet,
   and enable MagicDNS and HTTPS certificates in the Tailscale admin console.
2. On the hub computer, with the hub running on port 8000:

   ```powershell
   tailscale serve --bg 8000
   ```

3. On the phone, open the `https://<machine>.<tailnet>.ts.net` address that
   `tailscale serve status` prints, then choose Install app from the Chrome menu.

The app shell (page, scripts, styles, icons) is cached by a service worker so the app
opens when the hub is unreachable and shows "Hub unreachable"; speaker, scene, Hue and
Tidal calls are never cached. Bump `CACHE_VERSION` in `web/sw.js` when you add shell files.

The hub control token is now kept in `localStorage` instead of `sessionStorage`, so the
installed app does not ask for it on every launch. The tradeoff: it stays on that device
until you clear site data. Microphone beat sync also works on the phone over HTTPS.
Connecting Tidal still happens in a browser on the hub computer (see above).

## Philips Hue lights

Open **Lights**, enter your Hue Bridge (v2) IP address, press the bridge's link
button, and select Connect. The app key is stored in `data/hue.json` (not
committed). Pick a speaker, rooms and lights, then enable sync: the hub polls the
speaker and sets the chosen lights to colors extracted from the playing track's
album art whenever the track changes. Hue scenes can be activated from the same
page. Changes require the hub control token saved on the System page.

Optional extras: color rotation with fades, pulsing, microphone beat sync
(needs `localhost` or HTTPS), and **Scene triggers** that activate a Hue scene
when music has stopped for a chosen delay or at scheduled times and weekdays.

Albums, playlists and artists open detail pages from search.

## Tests

From the project root:

```powershell
cd hub
python -m pytest
python -m ruff check src tests scripts
```
