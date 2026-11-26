export function createVoice({ send, getSelfId, onSpeaking, onPeerAudio, iceServers }) {
  const peers = new Map();
  const pendingCandidates = new Map();
  let localStream = null;
  let audioContext = null;
  let muted = true;
  let deafened = false;

  function setVoiceHint(message) {
    document.getElementById("voice-hint").innerHTML = message;
  }

  function makePeer(peerId) {
    if (peers.has(peerId)) return peers.get(peerId);
    const pc = new RTCPeerConnection({
      iceServers,
    });
    const entry = { pc, stream: null, audio: null, makingOffer: false, ignoreOffer: false };
    peers.set(peerId, entry);
    if (localStream) localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
    pc.addEventListener("icecandidate", ({ candidate }) => {
      if (candidate) send({ type: "ice_candidate", target: peerId, payload: candidate.toJSON() });
    });
    pc.addEventListener("track", event => {
      const stream = event.streams[0];
      entry.stream = stream;
      onPeerAudio(stream);
      attachAudio(stream, entry);
      detectSpeaking(peerId, stream);
    });
    pc.addEventListener("negotiationneeded", async () => {
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        send({ type: "offer", target: peerId, payload: pc.localDescription.toJSON() });
      } catch {
        onSpeaking(peerId, false);
      } finally {
        entry.makingOffer = false;
      }
    });
    return entry;
  }

  function attachAudio(stream, entry) {
    const target = entry || [...peers.values()].find(value => value.stream === stream);
    if (!target) return;
    if (!target.audio) {
      target.audio = document.createElement("audio");
      target.audio.autoplay = true;
      target.audio.playsInline = true;
      target.audio.dataset.voiceAudio = "true";
      document.body.append(target.audio);
    }
    target.audio.srcObject = stream;
    target.audio.muted = deafened;
    if (!deafened) target.audio.play().catch(() => setVoiceHint("CLICK THE PAGE<br><span>TO ENABLE AUDIO</span>"));
  }

  async function detectSpeaking(peerId, stream) {
    try {
      audioContext ||= new AudioContext();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      audioContext.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const poll = () => {
        if (!peers.has(peerId)) return;
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += (sample - 128) ** 2;
        onSpeaking(peerId, Math.sqrt(energy / samples.length) > 5.2);
        requestAnimationFrame(poll);
      };
      poll();
    } catch { /* Audio analysis is optional; the voice connection remains active. */ }
  }

  async function enableMic() {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (audioContext?.state === "suspended") await audioContext.resume();
    muted = false;
    peers.forEach(({ pc }) => localStream.getTracks().forEach(track => {
      if (!pc.getSenders().some(sender => sender.track?.kind === track.kind)) pc.addTrack(track, localStream);
    }));
    document.getElementById("mic-toggle").classList.add("is-on");
    document.getElementById("mic-toggle").setAttribute("aria-pressed", "true");
    document.querySelector("#mic-toggle small").textContent = "ON";
    setVoiceHint("MIC LIVE<br><span>YOU'RE IN THE MIX</span>");
    send({ type: "voice_state", muted: false });
  }

  async function handleSignal(event) {
    const entry = makePeer(event.client_id);
    if (event.type === "offer") {
      const collision = entry.makingOffer || entry.pc.signalingState !== "stable";
      entry.ignoreOffer = !politeFor(event.client_id) && collision;
      if (entry.ignoreOffer) return;
      if (collision) await entry.pc.setLocalDescription({ type: "rollback" });
      await entry.pc.setRemoteDescription(event.payload);
      for (const candidate of pendingCandidates.get(event.client_id) || []) {
        await entry.pc.addIceCandidate(candidate);
      }
      pendingCandidates.delete(event.client_id);
      if (localStream) localStream.getTracks().forEach(track => {
        if (!entry.pc.getSenders().some(sender => sender.track?.kind === track.kind)) entry.pc.addTrack(track, localStream);
      });
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      send({ type: "answer", target: event.client_id, payload: entry.pc.localDescription.toJSON() });
    } else if (event.type === "answer") {
      if (entry.pc.signalingState === "have-local-offer") await entry.pc.setRemoteDescription(event.payload);
    } else if (event.type === "ice_candidate") {
      if (entry.pc.remoteDescription) {
        if (!entry.ignoreOffer) await entry.pc.addIceCandidate(event.payload);
      } else {
        const candidates = pendingCandidates.get(event.client_id) || [];
        candidates.push(event.payload);
        pendingCandidates.set(event.client_id, candidates);
      }
    }
  }

  function politeFor(peerId) {
    const selfId = getSelfId();
    return typeof selfId === "string" && selfId > peerId;
  }

  document.getElementById("mic-toggle").addEventListener("click", async event => {
    try {
      if (muted) await enableMic();
      else {
        localStream?.getTracks().forEach(track => track.stop());
        localStream = null;
        muted = true;
        event.currentTarget.classList.remove("is-on");
        event.currentTarget.setAttribute("aria-pressed", "false");
        event.currentTarget.querySelector("small").textContent = "OFF";
        setVoiceHint("VOICE IS OPT-IN<br><span>MIC IS OFF</span>");
        send({ type: "voice_state", muted: true });
        peers.forEach(({ pc }) => pc.getSenders().forEach(sender => {
          if (sender.track?.kind === "audio") pc.removeTrack(sender);
        }));
      }
    } catch (error) {
      setVoiceHint(error.name === "NotAllowedError" ? "MIC PERMISSION DENIED<br><span>CHECK BROWSER SETTINGS</span>" : "MIC UNAVAILABLE<br><span>CHECK YOUR AUDIO DEVICE</span>");
    }
  });

  document.getElementById("deafen-toggle").addEventListener("click", event => {
    deafened = !deafened;
    document.querySelectorAll("[data-voice-audio]").forEach(audio => {
      audio.muted = deafened;
      if (!deafened) audio.play().catch(() => {});
    });
    event.currentTarget.classList.toggle("is-on", deafened);
    event.currentTarget.setAttribute("aria-pressed", String(deafened));
    event.currentTarget.querySelector("small").textContent = deafened ? "ON" : "OFF";
  });

  return {
    ensurePeer: peerId => {
      makePeer(peerId);
    },
    handleSignal,
    setPeerMuted: (peerId, isMuted) => {
      const row = document.querySelector(`[data-client-id="${CSS.escape(peerId)}"]`);
      row?.classList.toggle("is-muted", isMuted);
      const status = row?.querySelector(".crew-status");
      if (status) status.textContent = isMuted ? "ONLINE" : "MIC LIVE";
    },
    removePeer: peerId => {
      const peer = peers.get(peerId);
      peer?.pc.close();
      peer?.audio?.remove();
      peers.delete(peerId);
      pendingCandidates.delete(peerId);
      onSpeaking(peerId, false);
    },
    resetPeers: () => {
      peers.forEach(peer => {
        peer.pc.close();
        peer.audio?.remove();
      });
      peers.clear();
      pendingCandidates.clear();
    },
    announceState: () => send({ type: "voice_state", muted }),
    attachAudio: stream => attachAudio(stream),
  };
}
