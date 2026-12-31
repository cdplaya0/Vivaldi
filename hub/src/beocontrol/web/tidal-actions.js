document.addEventListener("click", async event => {
  const infoButton = event.target.closest("[data-info-track][data-info-type]");
  if (infoButton && infoButton.dataset.infoTrack) {
    await showMusicInfo(infoButton.dataset.infoTrack, infoButton.dataset.infoType);
    return;
  }
  const favoriteButton = event.target.closest("[data-favorite-track]");
  if (favoriteButton) {
    const trackId = favoriteButton.dataset.favoriteTrack;
    const favorited = favoritedTrackIds.has(trackId);
    const token = await requestAccessCode();
    if (!token) return;
    favoriteButton.disabled = true;
    try {
      await tidalApi(`/tidal/favorites/${encodeURIComponent(trackId)}`, {
        method: favorited ? "DELETE" : "POST",
        headers: {"X-BEO-TOKEN": token}
      });
      if (favorited) {
        favoritedTrackIds.delete(trackId);
      } else {
        favoritedTrackIds.add(trackId);
      }
      updateFavoriteButtons(trackId);
      tidalStatus.textContent = favorited ? "Removed from Tidal favorites." : "Saved to Tidal favorites.";
    } catch (error) {
      if (handleHubTokenError(error)) {
        tidalStatus.textContent = "That access code did not work.";
      } else {
        tidalStatus.textContent = `Could not update favorite: ${error.message}`;
      }
    } finally {
      favoriteButton.disabled = false;
    }
    return;
  }

  const playlistButton = event.target.closest("[data-playlist-track]");
  if (playlistButton) {
    playlistTrackId = playlistButton.dataset.playlistTrack;
    const track = resultTracks.get(playlistTrackId)
      || (currentTrack?.id === playlistTrackId ? currentTrack : null);
    playlistDialogTrack.textContent = track ? `${track.title} · ${track.artist}` : "";
    playlistDialogStatus.textContent = "";
    playlistDialog.showModal();
    try {
      await loadPlaylists();
      playlistSelect.innerHTML = [...playlists.values()].map(playlist => `
        <option value="${escapeHtml(playlist.id)}">${escapeHtml(playlist.name)}</option>`
      ).join("");
      playlistAddButton.disabled = playlists.size === 0;
      if (!playlists.size) {
        playlistDialogStatus.textContent = "Create a playlist to add this track.";
      }
    } catch (error) {
      playlistDialogStatus.textContent = `Could not load playlists: ${error.message}`;
    }
    return;
  }

  if (event.target.closest("#playlist-dialog-cancel")) {
    playlistDialog.close();
    return;
  }

  if (event.target.closest("#create-playlist")) {
    const name = newPlaylistName.value.trim();
    if (!name) {
      playlistDialogStatus.textContent = "Enter a playlist name.";
      newPlaylistName.focus();
      return;
    }
    const token = await requestAccessCode();
    if (!token) return;
    playlistCreateButton.disabled = true;
    try {
      const result = await tidalApi("/tidal/playlists", {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({name})
      });
      const playlist = result.playlist;
      playlists.set(playlist.id, playlist);
      playlistSelect.innerHTML = [...playlists.values()].map(item => `
        <option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`
      ).join("");
      playlistSelect.value = playlist.id;
      newPlaylistName.value = "";
      playlistAddButton.disabled = false;
      playlistDialogStatus.textContent = `Created "${playlist.name}".`;
    } catch (error) {
      if (handleHubTokenError(error)) {
        playlistDialogStatus.textContent = "That access code did not work.";
      } else {
        playlistDialogStatus.textContent = `Could not create playlist: ${error.message}`;
      }
    } finally {
      playlistCreateButton.disabled = false;
    }
    return;
  }

  if (event.target.closest("#playlist-add-track")) {
    const playlistId = playlistSelect.value;
    if (!playlistTrackId || !playlistId) return;
    const token = await requestAccessCode();
    if (!token) return;
    playlistAddButton.disabled = true;
    try {
      await tidalApi(
        `/tidal/playlists/${encodeURIComponent(playlistId)}/tracks?track_id=${encodeURIComponent(playlistTrackId)}`,
        {method: "POST", headers: {"X-BEO-TOKEN": token}}
      );
      playlistDialogStatus.textContent = `Added to "${playlists.get(playlistId).name}".`;
    } catch (error) {
      if (handleHubTokenError(error)) {
        playlistDialogStatus.textContent = "That access code did not work.";
      } else {
        playlistDialogStatus.textContent = `Could not add track: ${error.message}`;
      }
    } finally {
      playlistAddButton.disabled = false;
    }
    return;
  }

  const openButton = event.target.closest("[data-open-kind]");
  if (openButton) {
    const {openKind, openId, openTitle, openParent} = openButton.dataset;
    let back = null;
    if (openParent) {
      const [parentId, ...parentTitle] = openParent.split("|");
      back = {id: parentId, title: parentTitle.join("|")};
    }
    openCollection(openKind, openId, openTitle, back);
    return;
  }

  const collectionButton = event.target.closest("[data-collection-id]");
  if (collectionButton) {
    const speaker = speakerSelect.value;
    if (!speaker) {
      tidalStatus.textContent = "Choose an online speaker first.";
      return;
    }
    const token = await requestAccessCode();
    if (!token) return;
    const {collectionKind, collectionId, collectionMode, collectionTitle} = collectionButton.dataset;
    collectionButton.disabled = true;
    tidalStatus.textContent = `${collectionMode === "play" ? "Starting" : "Queueing"} ${collectionTitle}...`;
    try {
      const result = await tidalApi(
        `/speakers/${encodeURIComponent(speaker)}/tidal/${collectionKind}/${encodeURIComponent(collectionId)}/${collectionMode}`,
        {method: "POST", headers: {"X-BEO-TOKEN": token}}
      );
      tidalStatus.textContent = `${collectionMode === "play" ? "Playing" : "Queued"} ${collectionTitle} (${result.tracks} tracks)`;
      if (collectionMode === "play") setTimeout(() => loadNowPlaying(), 1500);
      if (queueDialog.open && speaker === speakerSelect.value) await loadQueue();
    } catch (error) {
      handleHubTokenError(error);
      tidalStatus.textContent = `Could not ${collectionMode} ${collectionTitle}: ${error.message}`;
    } finally {
      collectionButton.disabled = false;
    }
    return;
  }

  const queueTrackButton = event.target.closest("[data-queue-track]");
  if (queueTrackButton) {
    const track = resultTracks.get(queueTrackButton.dataset.queueTrack);
    const speaker = speakerSelect.value;
    if (!track || !speaker) {
      tidalStatus.textContent = "Choose an online speaker first.";
      return;
    }
    const token = await requestAccessCode();
    if (!token) return;
    queueTrackButton.disabled = true;
    try {
      await tidalApi(`/speakers/${encodeURIComponent(speaker)}/playback/queue/tracks`, {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-BEO-TOKEN": token},
        body: JSON.stringify({id: track.id})
      });
      tidalStatus.textContent = `Added to speaker queue: ${track.title}`;
      if (queueDialog.open && speaker === speakerSelect.value) await loadQueue();
    } catch (error) {
      handleHubTokenError(error);
      tidalStatus.textContent = `Could not add track to queue: ${error.message}`;
    } finally {
      queueTrackButton.disabled = false;
    }
    return;
  }

  const trackButton = event.target.closest("[data-play-track]");
  if (trackButton) {
    const track = resultTracks.get(trackButton.dataset.playTrack);
    if (!track || !speakerSelect.value) {
      resultsElement.textContent = "Choose an online speaker first.";
      return;
    }
    trackButton.disabled = true;
    try {
      await playTidalTrack(track);
    } finally {
      trackButton.disabled = false;
    }
    return;
  }

  const playbackButton = event.target.closest("[data-playback]");
  if (!playbackButton || !speakerSelect.value) return;
  if (document.body.dataset.view === "swipe-mode") albumPlaybackStatus.textContent = "";
  const command = playbackButton.dataset.playback;
  if (command === "previous") {
    if (Date.now() - previousRestartedAt < 3000 && previousRestartedAt > 0) {
      previousRestartedAt = 0;
    } else {
      previousRestartedAt = Date.now();
      await restartCurrentTrack();
      return;
    }
  } else {
    previousRestartedAt = 0;
  }

  playbackButton.disabled = true;
  try {
    await sendPlaybackCommand(command);
  } finally {
    playbackButton.disabled = false;
  }
});
