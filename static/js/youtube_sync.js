const YT_API = "https://www.youtube.com/iframe_api";
let apiReady;

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve();
  if (!apiReady) {
    apiReady = new Promise(resolve => {
      const previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        previous?.();
        resolve();
      };
      if (!document.querySelector(`script[src="${YT_API}"]`)) {
        const script = document.createElement("script");
        script.src = YT_API;
        document.head.append(script);
      }
    });
  }
  return apiReady;
}

export function extractVideoId(value) {
  try {
    const url = new URL(value);
    if (url.hostname === "youtu.be" || url.hostname.endsWith(".youtu.be")) {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? id : null;
    }
    if (["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(url.hostname)) {
      const id = url.searchParams.get("v") || url.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/)?.[1];
      return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? id : null;
    }
  } catch { return null; }
  return null;
}

export function createVideoSync({ initialState, send, onTitle, onStatus }) {
  let player = null;
  let ready = false;
  let suppressEvents = false;
  let suppressTimer;
  let pendingState;
  let lastSyncSent = 0;
  let lastPosition = null;
  let lastPositionAt = 0;
  let lastVideoId = initialState.video_id || "";
  let playerReadyPromise;

  function suppressFor(ms = 900) {
    suppressEvents = true;
    window.clearTimeout(suppressTimer);
    suppressTimer = window.setTimeout(() => { suppressEvents = false; }, ms);
  }

  async function createPlayer() {
    if (playerReadyPromise) return playerReadyPromise;
    playerReadyPromise = (async () => {
      await loadYouTubeApi();
      player = new YT.Player("youtube-player", {
        width: "100%",
        height: "100%",
        videoId: lastVideoId || undefined,
        playerVars: { autoplay: 0, controls: 1, rel: 0, playsinline: 1, origin: location.origin, modestbranding: 1 },
        events: {
          onReady: () => {
            ready = true;
            document.getElementById("player-placeholder").classList.add("is-hidden");
            if (pendingState) applyState(pendingState.state);
          },
          onStateChange: ({ data }) => {
            if (!ready || suppressEvents) return;
            if (data === YT.PlayerState.PLAYING) {
              send({ type: "play", position: player.getCurrentTime() });
            } else if (data === YT.PlayerState.PAUSED && player.getVideoUrl()) {
              send({ type: "pause", position: player.getCurrentTime() });
            }
          },
          onError: () => onStatus("VIDEO UNAVAILABLE"),
        },
      });
    })();
    return playerReadyPromise;
  }

  function updateTitle() {
    const title = player?.getVideoData?.()?.title;
    if (title) onTitle(title.toUpperCase());
  }

  function applyState(state) {
    if (!state?.video_id) return;
    if (!ready) {
      pendingState = { state };
      createPlayer();
      return;
    }
    const changedVideo = player.getVideoData()?.video_id !== state.video_id;
    suppressFor(1400);
    lastPosition = null;
    if (changedVideo) {
      lastVideoId = state.video_id;
      const options = { videoId: state.video_id, startSeconds: state.position || 0 };
      if (state.playback_state === "playing") player.loadVideoById(options);
      else player.cueVideoById(options);
    } else if (Number.isFinite(state.position)) {
      const elapsed = state.playback_state === "playing"
        ? Math.max(0, Date.now() / 1000 - (state.updated_at || Date.now() / 1000))
        : 0;
      const target = Math.max(0, state.position + elapsed);
      if (Math.abs(player.getCurrentTime() - target) > 1.8) player.seekTo(target, true);
    }
    if (state.playback_state === "playing") player.playVideo();
    else player.pauseVideo();
    onStatus("SYNCED");
    window.setTimeout(updateTitle, 500);
  }

  document.getElementById("video-form").addEventListener("submit", async event => {
    event.preventDefault();
    const input = document.getElementById("video-url");
    const videoId = extractVideoId(input.value.trim());
    if (!videoId) {
      input.setCustomValidity("Paste a valid YouTube video URL.");
      input.reportValidity();
      return;
    }
    input.setCustomValidity("");
    await createPlayer();
    lastVideoId = videoId;
    send({ type: "load_video", video_id: videoId, position: 0 });
    applyState({ video_id: videoId, playback_state: "paused", position: 0 }, false);
    input.value = "";
  });

  document.getElementById("force-sync").addEventListener("click", () => {
    if (!ready) return;
    send({ type: "sync", position: player.getCurrentTime() });
    onStatus("SYNC SENT");
  });

  window.setInterval(() => {
    if (!ready || !player?.getVideoData?.()?.video_id) return;
    updateTitle();
    const now = Date.now();
    const position = player.getCurrentTime();
    const playerState = player.getPlayerState();
    const monotonicNow = performance.now();
    if (lastPosition !== null && !suppressEvents) {
      const elapsed = (monotonicNow - lastPositionAt) / 1000;
      const expectedDelta = playerState === YT.PlayerState.PLAYING ? elapsed : 0;
      if (Math.abs((position - lastPosition) - expectedDelta) > 1.5) {
        send({ type: "seek", position });
      }
    }
    lastPosition = position;
    lastPositionAt = monotonicNow;
    if (now - lastSyncSent > 8000) {
      lastSyncSent = now;
      send({ type: "sync", position });
    }
  }, 1000);

  return {
    applyRemoteState: state => applyState(state),
  };
}
