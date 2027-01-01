// Pure helpers for Up Next edit mode, kept free of the page so tests can load them alone.
const QUEUE_KEEP_LIMIT = 100;

function moveQueueItem(items, from, to) {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items.slice();
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

// Turns the edited list into one rebuild. `draft` holds {queue_id, track_id} rows that were
// upcoming when editing began; `latest` is a fresh read of the queue taken at Done.
// If the speaker moved on meanwhile, everything up to and including the new playing song
// is dropped, so Done never replays songs that already finished.
function planQueueRebuild(draft, latest) {
  if (!latest.current_found || !latest.current_track_id) {
    return {error: "The playing song could not be found. Close Up Next and open it again."};
  }
  const playingAt = draft.findIndex(row => row.queue_id === latest.current_queue_id);
  const remaining = playingAt >= 0 ? draft.slice(playingAt + 1) : draft;
  const kept = remaining.slice(0, QUEUE_KEEP_LIMIT - 1);
  return {
    trackIds: [latest.current_track_id, ...kept.map(row => row.track_id)],
    dropped: draft.length - remaining.length,
    cutOff: remaining.length - kept.length,
  };
}

function keepLimitNotice(upcomingTotal) {
  return upcomingTotal > QUEUE_KEEP_LIMIT - 1
    ? `Up Next has ${upcomingTotal} songs. Only the playing song and the next ${QUEUE_KEEP_LIMIT - 1} stay when you press Done.`
    : "";
}

function defaultPlaylistName(date) {
  const pad = value => String(value).padStart(2, "0");
  return `Up Next, ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function playlistSaveMessage(result) {
  const name = result.playlist?.name || "your new playlist";
  const notes = [];
  if (result.failure) {
    notes.push(`Saved ${result.added} of ${result.requested} songs to "${name}" before Tidal stopped (${result.failure}).`);
  } else {
    notes.push(`Saved ${result.added} ${result.added === 1 ? "song" : "songs"} to "${name}".`);
  }
  if (result.skipped) notes.push(`${result.skipped} non-Tidal ${result.skipped === 1 ? "item was" : "items were"} left out.`);
  if (result.truncated) notes.push("The speaker queue was longer than the 1000 songs the hub reads, so the rest was left out.");
  return notes.join(" ");
}
