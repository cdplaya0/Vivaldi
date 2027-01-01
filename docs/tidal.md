# Tidal Integration

The hub uses Tidal's official OpenAPI v2 catalog search and OAuth 2.0
authorization-code flow with PKCE. The speaker uses Mozart's Tidal queue
provider for track playback; the hub does not fetch or proxy audio.

## Setup

1. Register an API client in the [Tidal Developer Portal](https://developer.tidal.com/).
2. Register this redirect URI exactly:

   ```text
   http://localhost:8000/tidal/callback
   ```

   Allow the `search.read` scope for the client. The hub requests this scope
   for catalog search.

3. Set the client ID and territory in `hub/.env`:

   ```env
   BEO_TIDAL_CLIENT_ID=your-client-id
   BEO_TIDAL_COUNTRY_CODE=US
   ```

4. Restart the hub and open its UI on the hub computer.
5. Select **Connect Tidal** and authorize the account.

The hub stores access and refresh tokens in the gitignored
`data/tidal-auth.json`. It never requests or stores a Tidal password. Tokens are
refreshed when needed. This login is used for catalog search only; the speaker
must also have its own Tidal account signed in through the Bang & Olufsen app
for playback.

## Current Features

- Search track catalog metadata with Tidal's official API.
- Display track, artist, album, and artwork metadata.
- Select an online speaker and enqueue/play a selected Tidal track through the
  Mozart API.
- Show current-track metadata and artwork.
- Send play, pause, next, previous, and stop commands.

Search requires a Tidal Developer API client ID and an authorized account.
Playback on a Balance also requires the speaker to be reachable by the hub and
signed in to Tidal through the Bang & Olufsen app.
Album, playlist and artist search, detail pages, Up Next queue viewing and editing
(edit mode, applied by one rebuild of the speaker's Tidal queue at Done, keeping
the playing song plus at most 99 upcoming songs), Save as playlist (creates a new
Tidal playlist through `POST /playlists` and adds items 20 per request to
`/playlists/{id}/relationships/items`; it needs the `playlists.write` scope, so an
older login must reconnect), seeking, and collection and playlist
writes are also implemented; see the README. Broader hardware playback testing
remains follow-up work.
