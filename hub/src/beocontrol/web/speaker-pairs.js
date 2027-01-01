// Only a pair is listed in place of its speakers. A room group's members stay listed on their
// own, so a saved choice of one of them is not the group's.
function speakerIsIn(entry, speakerId) {
  return entry.speaker_id === speakerId ||
    (entry.kind === "pair" && (entry.members || []).some(member => member.speaker_id === speakerId));
}

// The Play on picker lists rooms first, the pair before the groups, each with its speaker
// count, then the single speakers. Without rooms the list stays flat.
function playOnMarkup(speakers, escape) {
  const rooms = speakers.filter(speaker => speaker.kind === "pair")
    .concat(speakers.filter(speaker => speaker.kind === "group"));
  const singles = speakers.filter(speaker => speaker.kind !== "pair" && speaker.kind !== "group");
  const option = speaker => {
    const name = speaker.name || speaker.speaker_id;
    const count = (speaker.members || []).length;
    return `<option value="${escape(speaker.speaker_id)}" data-name="${escape(name)}">${
      escape(count ? `${name} · ${count} speakers` : name)}</option>`;
  };
  if (!rooms.length) return singles.map(option).join("");
  return `<optgroup label="Rooms">${rooms.map(option).join("")}</optgroup>` +
    (singles.length ? `<optgroup label="Speakers">${singles.map(option).join("")}</optgroup>` : "");
}
