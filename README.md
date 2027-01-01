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

## Running on a NAS with Docker

The included `compose.yaml` builds the hub and web UI for a Linux Docker host,
including UGOS Pro. It uses host networking for LAN discovery and exposes
port 8000 on the NAS. Only one Vivaldi hub should control the same lights:
stop the old hub before starting the NAS instance.

1. Copy the project, including the latest uncommitted changes, into a private
   NAS folder. Copy `hub/.env` and the complete `data` directory separately;
   they are ignored by Git and contain tokens and pairing credentials. Do not
   upload them to a public repository or image registry. Keep a private backup.
2. The container runs as UID and GID `10001`. Grant that identity read/write
   access to the NAS `data` directory and its existing files. The NAS Docker
   service must be able to read `hub/.env`. Check that the NAS time zone is
   correct for scheduled scenes.
3. Use `compose.yaml` from the project directory with Docker Compose, or create
   a Docker project in UGOS Pro and paste its contents into the Compose editor.
   If the editor creates its Compose file in a different folder, replace
   `./hub`, `./hub/.env`, and `./data` with the actual absolute NAS paths.
   The build context must contain `hub/Dockerfile`, `hub/pyproject.toml`, and
   `hub/src`. The `data` mount must contain the copied data files directly.
   The Docker project needs to support building a local Dockerfile; this has
   not yet been verified on the DXP4800 Pro.
4. Start the project and check its logs and running status. Open
   `http://<nas-ip>:8000` on a device on your trusted LAN. Reserve the NAS IP
   in your router. Port 8000 must be free on the NAS; host networking does not
   use Compose port mappings. Test speaker and Hue access, Tidal browsing,
   scene schedules, and recovery after a NAS restart. If discovery fails, use
   the configured speaker IPs rather than assuming multicast works.

Vivaldi's Tidal login callback is fixed to `http://localhost:8000/tidal/callback`.
Copying `data/tidal-auth.json` and the same Tidal client ID usually preserves
the existing authorization, but reconnecting from a tablet will not work. To
reconnect, a browser on a computer needs a secure tunnel that forwards its
local port 8000 to the NAS port 8000; complete the whole login through that
local address. Stop the old local hub first so the port is available.

LAN HTTP does not encrypt control tokens or other traffic, and microphone beat
sync on a tablet needs HTTPS. Restrict NAS access to trusted devices, never
forward port 8000 to the internet, and see "Install on Android (PWA over HTTPS)"
for HTTPS through the `tailscale` container. The `.env` and data backups contain
secrets.

## Speaker discovery

The hub can detect speakers by mDNS and scan the local `/24` Wi-Fi/LAN subnet.
Open the web UI and use **Find speakers**.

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

## Removing a speaker

Open a speaker on the Settings page and select **Remove speaker**. The hub forgets it,
including a host set in `BEO_SPEAKER_HOSTS`, until you add it again with **Add speaker**.

## Stereo pairs and groups

The hub can play two speakers as one. A **pair** is two speakers that act as one named
speaker; a **group** is the same idea for a room group. Both are saved in
`data/groups.json` as an id, a name, a kind (`pair` or `group`) and the speaker ids, leader
first.

Music starts on the leader, the first member that is online. Once the leader reports
that it is playing, the hub expands the Beolink session to each other member that is not
already listening, using that member's own Beolink id. If the leader is off, the next
online member leads. Both speakers play the same full mix; this is not a left and right
stereo pair made in the Bang & Olufsen app, which the speaker's API cannot create.

A pair's volume sets both speakers to the same level; a group's volume moves each speaker by
the same step. Scenes and the Lights setting saved on one speaker of a pair keep working: a
paired speaker's own id reads as its pair, and the saved files are not rewritten. A scheduled
scene counts a pair as playing when one of its speakers plays its own source or follows a
speaker outside the pair; a speaker still following its stopped partner over Beolink does not
count. Open a pair's
speaker from the pair's sheet for its address or to remove it, which also ends the pair. `GET /speakers` lists a pair once,
with its members inside the entry and hidden from the list, so Listen's Play on, Settings,
the sleep timer, the scene editor and Lights' Follow the music show **Bedroom** once. Its
state is read from the member that plays its own source.

On start the hub pairs two speakers whose names match apart from a trailing L and R (or
Left and Right), for example Bedroom L and Bedroom R, into one speaker named Bedroom with
the left one leading. It only does this for a speaker in no other pair, and never again for
a pair you split (kept in `data/groups.split.json`). Open the pair on the Settings page to
rename it, set each speaker's own volume or **Split pair**. Open a single speaker and use
**Pair with** to pair it with another one by hand.

Play together, the earlier per-speaker list of speakers to join in, is gone. The first time
the hub starts it turns each saved choice into a pair (one chosen speaker) or a group (more),
with the speaker that held the choice leading, then removes it from `data/speakers.json`. A
choice that names a speaker that is off waits for the next start. The play-together routes no
longer exist.

### Room groups

A room group plays on any speakers you choose with one tap. On the Settings page, the
**Groups** section under Speakers has one row per group (its name and its speakers) and
**New group**. The group's sheet has a name, a tick box for each speaker (a pair counts as one and
is saved as its two speakers; the first one you tick leads), **Save** and **Delete group**.

On Listen, **Play on** lists Rooms first (the pair and each group, with its speaker count),
then the single speakers. Choosing a group sets where the next play goes: it starts on the
leader and the others join over Beolink once it runs; if the leader already plays, the rest
join at once. The Listen volume slider moves every member by the same step, and the player
names the group it plays on. A scene's music can target a group: tick the group as the
first speaker in the scene sheet.

A speaker that follows a group's music shows **Playing with** the group in Settings, and its
sheet has **Leave group** (a Beolink leave). Groups are saved and chosen ahead of time; there
is no live ticking of speakers while music plays.

The scene `grouping` field never did anything and its code is gone. Saved scenes keep the
field in their file, but no scene applies it; use a group instead.

Write routes: `POST /speakers/groups` with `kind`, `speaker_ids` (leader first) and an
optional `name`, `PUT /speakers/groups/{id}` with `name` and `speaker_ids` to change a group,
`DELETE /speakers/groups/{id}` to split a pair or delete a group, and
`POST /speakers/{id}/leave` for a speaker to leave the music it follows; rename with
`PATCH /speakers/{id}`. They need the `X-BEO-TOKEN` header.

## Interface design

The web UI takes direction from the public Bang & Olufsen storefront: a
full-bleed cinematic hero, restrained centered navigation, warm light editorial
sections, large quiet typography, generous whitespace, subtle materials, and
minimal outlined controls with one filled button per view. Speaker controls, album art, and scenes remain
functional and readable within that treatment. The design is an independent
interpretation; it does not use B&O logos, product photography, or imply
affiliation.

BeoSupreme is a proprietary brand typeface and is not bundled here. The apps
use platform/system typography instead.

For a wall-mounted display, turn on **Settings → This device → Dim when idle** on that browser.
After five minutes without interaction, a dim now-playing screen appears; tap
it to wake. Music and lights continue unchanged. This only darkens the app:
device brightness and the operating system's screen timeout remain separate.
The preference is stored on the device and is off by default.
Use **Settings → This device → Full screen** to enter or exit browser fullscreen. Browser
support and permission are required, and fullscreen must be entered manually
again after reopening the page.

## Sleep timer, favorites, and health

On the Listen page, select **Sleep timer** beside Up Next and choose a speaker and duration. The hub gradually
reduces its volume during the last minute, stops playback, then restores the
volume from the start of the fade. A timer continues after the browser closes,
but is not persisted across hub restarts. Cancelling during the fade restores
the volume; if the volume is changed during the fade, the timer stops without
overwriting the new setting. An unexpected hub or speaker outage during a fade
may prevent volume restoration. If a fade fails, the hub tries to stop playback once more;
the volume is restored only once playback has stopped, otherwise it stays at the faded level
and the timer status says so. Errors appear in the timer status. A hub
control token is required to set or cancel timers.

On **Scenes**, mark scenes as favorites; their selections are saved on the hub.
Edit a scene to optionally include a Hue scene from the connected bridge. Speaker
actions and the Hue scene are applied independently, and any failures are
reported separately. Hue-only scenes are supported. If music-to-light sync is
enabled, it may subsequently change the lights again.
Scenes can also start a Tidal album or playlist on a chosen speaker. Select from
your saved library or search Tidal. Applying the scene replaces that speaker's
queue with up to 100 tracks; the tracks are fetched before the queue is cleared.
Music failures are reported separately from speaker and Hue actions.

A scene can also start by itself. Its **Schedule** section (after Speakers in the scene
sheet) takes up to four times, each with Mon to Sun day buttons; the card then shows a
line such as "Weekdays 7:00 AM". The hub runs each time once a day at that minute by its
own clock (set the NAS time zone), checking every 15 seconds, and it needs no Hue bridge
to do so. Runs missed while the hub was off are skipped, not replayed. If the scene's music
speaker is already playing, the scheduled run keeps that music but still sets volume
and the Hue scene (it leaves source and sound alone, and treats a speaker that cannot report its state as playing); the Start button always replaces it. The last scheduled result
is kept in memory (lost on restart) and a failed run shows on the card. These schedules
are separate from the **Automations** on the Lights page, which only activate Hue scenes.
The **Favorites** page provides one-touch scene actions and shortcuts to saved
Tidal albums and playlists. The first page is shown; use Browse all for the
complete paginated library.

The **Settings** page shows a banner only when something needs attention (an
offline speaker, an unreachable Hue bridge, Tidal not connected), with the
fix in plain words; the header status summarises it, for example
"1 speaker offline".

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
them. **Find and browse music** also shows saved albums, artists, and playlists
from your Tidal library, with more results available via **Load more**.
The
speaker-side queue/play command support uses Mozart's Tidal source.
Select an artist or album name in Now Playing or search results to view available
Tidal information. Artist biographies are not available through this API.
**Repeat song** uses the selected speaker's native queue setting and remains
active without this page open. Enabling it replaces repeat-all; turning it off
sets repeat to none. Other queue settings are preserved.
**Up Next** shows the selected speaker's queue, with shuffle and repeat-all
controls. Search results can be added to that queue; Next and Previous follow
the speaker's queue rather than the browser's search results. The list shows
up to 99 upcoming entries and reports when it is incomplete. **Edit** opens edit
mode when every visible entry is a Tidal track: each row gets a drag handle
(touch and mouse), Move up and Move down buttons for keyboards, and a remove
button. Nothing changes on the speaker until **Done**, which rebuilds the queue
once; **Cancel** discards the edits. If the playing song changed while you
edited, Done drops the songs before it. The speaker has no per-item edit call,
so a rebuild clears the queue and adds the songs again. One rebuild keeps the
playing song plus at most 99 upcoming songs; a longer Up Next shows a notice
before Done and the rest are not kept.
**Save as playlist** in the Up Next header opens a sheet with a Name (default
"Up Next, <date>") and the song count, then creates a new Tidal playlist holding
the playing song and all of Up Next (up to the 1000 entries the hub reads),
adding tracks 20 per request. Non-Tidal entries are left out and the result
says so. A Tidal login without playlist write access shows **Reconnect Tidal**.
**Swipe mode** shows the current track and neighboring queue entries with artwork.
Swipe left to play the next track or right to play the previous track. Shuffle
and repeat can change the actual playback order. Tap the screen to reveal
playback controls and the seek bar; seeking requires the hub control token.
If the queue position is unknown or the queue cannot be loaded, Swipe mode
explains the problem and offers a retry.

To save tracks to your Tidal collection or create and add tracks to playlists,
reconnect Tidal when prompted so the account can grant collection and playlist
access. These write actions also require the hub control token saved on the
Settings page (**This device**).

The OAuth callback uses `localhost`, so complete account connection in a browser
on the hub computer rather than from the Android phone.

## Install on Android (PWA over HTTPS)

Chrome on Android only installs a web app, with its own window and service worker,
from an HTTPS origin. The hub serves plain HTTP, so `compose.yaml` adds a `tailscale`
container next to the hub. It runs Tailscale Serve, which answers
`https://vivaldi.<tailnet>.ts.net` and forwards to the hub on port 8000. The hub stays
private to your tailnet; never enable Funnel or forward ports.

The container uses host networking in userspace mode, so it needs no `/dev/net/tun` or
extra capabilities and does not bind the NAS's ports 80 or 443, which the UGOS web
server uses. Inline `configs` need Docker Compose 2.23.1 or newer.

1. In the Tailscale admin console, enable MagicDNS and HTTPS certificates (DNS page).
2. Update the Docker project from `compose.yaml` and start it. There is no auth key:
   open the `tailscale` container's log and follow the sign-in link it prints, signing in
   to your tailnet. The machine joins as `vivaldi`; its login state lives in the
   `tailscale-state` volume, so it survives restarts.
3. In the admin console's Machines page, open the `vivaldi` machine's menu and choose
   Disable key expiry, so the NAS does not drop off the tailnet after the default
   key lifetime.
4. Install the Tailscale app on the phone and sign in to the same tailnet.
5. On the phone, open `https://vivaldi.<tailnet>.ts.net` in Chrome (the exact name is in
   the Tailscale admin console), enter the hub token again, then choose Install app from
   the Chrome menu. The token is stored per origin, so the HTTPS address does not reuse
   the one saved for the LAN address.

LAN HTTP keeps working: `http://<nas-ip>:8000` still serves the hub, with no
encryption. Only the HTTPS address installs as an app. The phone must be signed in to
the Tailscale app, at home or away, to reach the HTTPS address.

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
page. Changes require the hub control token saved on the Settings page (**This device**).

Optional extras: color rotation with fades, pulsing, microphone beat sync
(needs `localhost` or HTTPS), and **Automations** that activate a Hue scene
when music has stopped for a chosen delay or at scheduled times and weekdays.
Sync settings and automations save as you change them. The bridge address and
Disconnect bridge are in the Bridge fold at the bottom of Lights.

Albums, playlists and artists open detail pages from search.

## Tests

From the project root:

```powershell
cd hub
python -m pytest
python -m ruff check src tests scripts
node --test "tests/web/*.test.js"
```

The web tests need Node 22. `tests/web/contrast.test.js` opens every page and its sheets in
headless Chrome at phone (390 px) and desktop (1440 px) widths over a stand-in hub, and fails when
the text of any picker, its open list or any text field reads below 4.5:1 against its background.
It also fails when a new field is on no view it opens; add the step that shows it to `VIEWS`.
It uses the installed Chrome, or the one `CHROME_PATH` names, and is skipped outside CI when there
is none.
