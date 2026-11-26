import { createVideoSync } from "./youtube_sync.js";
import { createChat } from "./chat.js";
import { createVoice } from "./webrtc_voice.js";

const config = window.ROOM_CONFIG;
const initialState = JSON.parse(document.getElementById("initial-room-state").textContent);
const socketUrl = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${config.socketPath}`;
const connectionLabel = document.getElementById("connection-state");
const members = new Map();
const mutedMembers = new Map();
let ownId = null;
let socket;
let reconnectDelay = 500;
const outboundQueue = [];

function connect() {
  socket = new WebSocket(socketUrl);
  socket.addEventListener("open", () => {
    connectionLabel.innerHTML = "<i></i> CONNECTED";
    connectionLabel.classList.add("is-connected");
    reconnectDelay = 500;
    while (outboundQueue.length) send(outboundQueue.shift());
  });
  socket.addEventListener("close", () => {
    connectionLabel.innerHTML = "<i></i> RECONNECTING";
    connectionLabel.classList.remove("is-connected");
    voice.resetPeers();
    window.setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 10000);
  });
  socket.addEventListener("error", () => socket.close());
  socket.addEventListener("message", ({ data }) => {
    let event;
    try { event = JSON.parse(data); } catch { return; }
    handleEvent(event);
  });
}

function send(event) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(event));
    if (event.type === "load_video") chat.systemMessage("You loaded a new video.");
    else if (event.type === "play") chat.systemMessage("You started the stream.");
    else if (event.type === "pause") chat.systemMessage("You paused the stream.");
  } else if (
    ["chat", "load_video", "play", "pause", "seek", "sync", "voice_state"].includes(event.type)
    && outboundQueue.length < 20
  ) {
    outboundQueue.push(event);
  }
}

function renderRoster(users) {
  members.clear();
  mutedMembers.clear();
  users.forEach(user => {
    members.set(user.client_id, user.nickname);
    mutedMembers.set(user.client_id, user.muted !== false);
  });
  if (ownId && !members.has(ownId)) members.set(ownId, config.nickname);
  renderCrew();
}

function renderCrew() {
  const list = document.getElementById("crew-list");
  list.replaceChildren();
  for (const [id, nickname] of members) {
    const item = document.createElement("div");
    item.className = "crew-member";
    item.dataset.clientId = id;
    item.classList.toggle("is-muted", id !== ownId && mutedMembers.get(id) !== false);
    const avatar = document.createElement("span");
    avatar.className = `crew-avatar ${id === ownId ? "self-avatar" : ""}`;
    avatar.textContent = nickname.slice(0, 1).toUpperCase();
    const name = document.createElement("span");
    name.className = "crew-name";
    name.textContent = id === ownId ? `${nickname} (YOU)` : nickname;
    const status = document.createElement("span");
    status.className = "crew-status";
    status.textContent = id === ownId ? "YOU" : mutedMembers.get(id) === false ? "MIC LIVE" : "ONLINE";
    item.append(avatar, name, status);
    list.append(item);
  }
  const count = members.size;
  document.getElementById("user-count").textContent = count;
  document.getElementById("crew-count").textContent = String(count).padStart(2, "0");
}

const video = createVideoSync({
  initialState,
  send,
  onTitle: title => { document.getElementById("video-title").textContent = title; },
  onStatus: text => { document.getElementById("sync-status").textContent = `[ ${text} ]`; },
});
const chat = createChat({ send, nickname: config.nickname });
const voice = createVoice({
  send,
  iceServers: config.iceServers,
  getSelfId: () => ownId,
  onSpeaking: (id, speaking) => document.querySelector(`[data-client-id="${CSS.escape(id)}"]`)?.classList.toggle("is-speaking", speaking),
  onPeerAudio: stream => voice.attachAudio(stream),
});

function handleEvent(event) {
  switch (event.type) {
    case "welcome":
      if (ownId) members.delete(ownId);
      ownId = event.client_id;
      video.applyRemoteState(event.state);
      members.set(ownId, config.nickname);
      renderCrew();
      voice.announceState();
      break;
    case "roster":
      renderRoster(event.users || []);
      event.users?.forEach(user => {
        if (user.client_id !== ownId) {
          voice.ensurePeer(user.client_id);
          voice.setPeerMuted(user.client_id, user.muted !== false);
        }
      });
      break;
    case "presence":
      if (event.action === "join") {
        members.set(event.client_id, event.nickname);
        mutedMembers.set(event.client_id, event.muted !== false);
        renderCrew();
        voice.setPeerMuted(event.client_id, event.muted !== false);
        voice.ensurePeer(event.client_id);
      } else {
        members.delete(event.client_id);
        mutedMembers.delete(event.client_id);
        renderCrew();
        voice.removePeer(event.client_id);
      }
      break;
    case "chat": chat.receive(event); break;
    case "load_video":
    case "play":
    case "pause":
    case "seek":
    case "sync":
      video.applyRemoteState(event.state);
      if (event.type === "load_video" || event.type === "play" || event.type === "pause") {
        const actor = members.get(event.client_id) || "Someone";
        const action = event.type === "load_video" ? "loaded a new video" : event.type === "play" ? "started the stream" : "paused the stream";
        chat.systemMessage(`${actor} ${action}.`);
      }
      break;
    case "offer":
    case "answer":
    case "ice_candidate":
      if (event.target === ownId) voice.handleSignal(event).catch(() => chat.systemMessage("Voice connection negotiation failed."));
      break;
    case "voice_state":
      mutedMembers.set(event.client_id, event.muted);
      voice.setPeerMuted(event.client_id, event.muted);
      break;
    case "error": chat.systemMessage(event.message); break;
  }
}

document.getElementById("copy-link").addEventListener("click", async event => {
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText(location.href);
    button.classList.add("copied");
    button.title = "Copied!";
    window.setTimeout(() => { button.classList.remove("copied"); button.title = "Copy invite link"; }, 1600);
  } catch {
    chat.systemMessage("Copy was blocked by the browser. Copy the address bar URL instead.");
  }
});

connect();
