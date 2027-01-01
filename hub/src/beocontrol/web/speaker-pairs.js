// Only a pair is listed in place of its speakers. A room group's members stay listed on their
// own, so a saved choice of one of them is not the group's.
function speakerIsIn(entry, speakerId) {
  return entry.speaker_id === speakerId ||
    (entry.kind === "pair" && (entry.members || []).some(member => member.speaker_id === speakerId));
}
