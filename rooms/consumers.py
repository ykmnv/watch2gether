import asyncio
import json
import math
import re
import time
import uuid

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncWebsocketConsumer
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone

from .models import Room

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
MAX_MESSAGE_LENGTH = 500
MAX_SIGNAL_BYTES = 16_000
PRESENCE_TTL = 90


def room_state(room):
    return {
        "video_id": room.video_id,
        "playback_state": room.playback_state,
        "position": room.position,
        "updated_at": room.updated_at.timestamp(),
    }


class RoomConsumer(AsyncWebsocketConsumer):
    async def connect(self):
        self.slug = self.scope["url_route"]["kwargs"]["slug"]
        self.group_name = f"room_{self.slug}"
        self.nickname = (self.scope.get("session", {}).get("nickname") or "Guest")[:24]
        self.client_id = str(uuid.uuid4())
        self.presence_key = f"room:{self.slug}:presence"
        self.room = await self.get_room()
        if self.room is None:
            await self.close(code=4404)
            return

        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.accept()
        await self.update_presence()
        await self.send_json({"type": "welcome", "client_id": self.client_id, "state": await self.get_state()})
        await self.channel_layer.group_send(
            self.group_name,
            {"type": "room.event", "payload": {"type": "presence", "action": "join", "client_id": self.client_id, "nickname": self.nickname, "muted": True}},
        )
        await self.send_roster()
        self.presence_task = asyncio.create_task(self.presence_heartbeat())

    async def disconnect(self, close_code):
        task = getattr(self, "presence_task", None)
        if task:
            task.cancel()
        if hasattr(self, "group_name"):
            await self.channel_layer.group_discard(self.group_name, self.channel_name)
            await self.remove_presence()
            await self.channel_layer.group_send(
                self.group_name,
                {"type": "room.event", "payload": {"type": "presence", "action": "leave", "client_id": self.client_id}},
            )

    async def receive(self, text_data=None, bytes_data=None):
        if not text_data or len(text_data) > MAX_SIGNAL_BYTES:
            await self.send_error("Message is empty or too large.")
            return
        try:
            data = json.loads(text_data)
        except (json.JSONDecodeError, TypeError):
            await self.send_error("Invalid message format.")
            return
        if not isinstance(data, dict):
            await self.send_error("Message must be a JSON object.")
            return
        kind = data.get("type")
        if kind == "chat":
            await self.handle_chat(data)
        elif kind in {"load_video", "play", "pause", "seek", "sync"}:
            await self.handle_playback(kind, data)
        elif kind in {"offer", "answer", "ice_candidate"}:
            await self.handle_signal(kind, data)
        elif kind == "voice_state":
            await self.handle_voice_state(data)
        elif kind == "roster_request":
            await self.send_roster()
        else:
            await self.send_error("Unsupported event.")

    async def handle_chat(self, data):
        message = data.get("message")
        if not isinstance(message, str):
            await self.send_error("Message must be text.")
            return
        message = " ".join(message.strip().split())[:MAX_MESSAGE_LENGTH]
        if not message:
            return
        await self.channel_layer.group_send(
            self.group_name,
            {"type": "room.event", "payload": {"type": "chat", "client_id": self.client_id, "nickname": self.nickname, "message": message, "timestamp": time.time()}},
        )

    async def handle_playback(self, kind, data):
        state = {}
        if kind == "load_video":
            video_id = data.get("video_id")
            if not isinstance(video_id, str) or not VIDEO_ID_RE.fullmatch(video_id):
                await self.send_error("Use a valid YouTube video ID or URL.")
                return
            state["video_id"] = video_id
        if kind in {"load_video", "seek", "sync"}:
            try:
                position = float(data.get("position", 0))
            except (TypeError, ValueError):
                await self.send_error("Invalid playback position.")
                return
            if not math.isfinite(position) or not 0 <= position <= 86400:
                await self.send_error("Playback position must be between 0 and 24 hours.")
                return
            state["position"] = position
        elif kind in {"play", "pause"} and "position" in data:
            try:
                position = float(data["position"])
            except (TypeError, ValueError):
                await self.send_error("Invalid playback position.")
                return
            if not math.isfinite(position) or not 0 <= position <= 86400:
                await self.send_error("Playback position must be between 0 and 24 hours.")
                return
            state["position"] = position
        if kind in {"play", "pause"}:
            state["playback_state"] = "playing" if kind == "play" else "paused"
        if kind == "load_video":
            state["playback_state"] = "paused"
        current = await self.save_state(state)
        await self.channel_layer.group_send(
            self.group_name,
            {"type": "room.event", "payload": {"type": kind, "client_id": self.client_id, "state": current}},
        )

    async def handle_signal(self, kind, data):
        target = data.get("target")
        payload = data.get("payload")
        if not isinstance(target, str) or not isinstance(payload, dict):
            await self.send_error("Invalid peer signal.")
            return
        if len(json.dumps(payload)) > MAX_SIGNAL_BYTES:
            await self.send_error("Peer signal is too large.")
            return
        await self.channel_layer.group_send(
            self.group_name,
            {"type": "room.event", "payload": {"type": kind, "client_id": self.client_id, "target": target, "payload": payload}},
        )

    async def handle_voice_state(self, data):
        muted = data.get("muted")
        if not isinstance(muted, bool):
            await self.send_error("Invalid voice state.")
            return
        await self.update_voice_presence(muted)
        await self.channel_layer.group_send(
            self.group_name,
            {"type": "room.event", "payload": {"type": "voice_state", "client_id": self.client_id, "muted": muted}},
        )

    async def room_event(self, event):
        payload = event["payload"]
        if payload.get("client_id") != self.client_id or payload.get("type") == "chat":
            await self.send_json(payload)

    async def send_json(self, payload):
        await self.send(text_data=json.dumps(payload, separators=(",", ":")))

    async def send_error(self, message):
        await self.send_json({"type": "error", "message": message})

    async def send_roster(self):
        roster = await self.get_presence()
        await self.send_json({"type": "roster", "users": roster})

    async def presence_heartbeat(self):
        try:
            while True:
                await asyncio.sleep(PRESENCE_TTL // 3)
                await self.update_presence()
        except asyncio.CancelledError:
            pass

    async def get_presence(self):
        async with cache_lock(self.presence_key):
            now = time.time()
            roster = await database_cache_get(self.presence_key, {})
            roster = {key: value for key, value in roster.items() if now - value["seen"] < PRESENCE_TTL}
            await database_cache_set(self.presence_key, roster, PRESENCE_TTL)
        return [
            {"client_id": key, "nickname": value["nickname"], "muted": value.get("muted", True)}
            for key, value in roster.items()
        ]

    async def update_presence(self):
        async with cache_lock(self.presence_key):
            roster = await database_cache_get(self.presence_key, {})
            current = roster.get(self.client_id, {})
            roster[self.client_id] = {
                "nickname": self.nickname,
                "seen": time.time(),
                "muted": current.get("muted", True),
            }
            await database_cache_set(self.presence_key, roster, PRESENCE_TTL)

    async def update_voice_presence(self, muted):
        async with cache_lock(self.presence_key):
            roster = await database_cache_get(self.presence_key, {})
            if self.client_id in roster:
                roster[self.client_id]["muted"] = muted
                await database_cache_set(self.presence_key, roster, PRESENCE_TTL)

    async def remove_presence(self):
        async with cache_lock(self.presence_key):
            roster = await database_cache_get(self.presence_key, {})
            roster.pop(self.client_id, None)
            await database_cache_set(self.presence_key, roster, PRESENCE_TTL)

    @database_sync_to_async
    def get_room(self):
        return Room.objects.filter(slug=self.slug).first()

    @database_sync_to_async
    def get_state(self):
        self.room.refresh_from_db()
        return room_state(self.room)

    @database_sync_to_async
    def save_state(self, values):
        with transaction.atomic():
            room = Room.objects.select_for_update().get(pk=self.room.pk)
            for key, value in values.items():
                setattr(room, key, value)
            room.updated_at = timezone.now()
            room.save(update_fields=[*values.keys(), "updated_at"])
        self.room = room
        return room_state(room)


@database_sync_to_async
def database_cache_get(key, default):
    return cache.get(key, default)


@database_sync_to_async
def database_cache_set(key, value, timeout):
    cache.set(key, value, timeout)


class cache_lock:
    def __init__(self, key):
        self.key = f"{key}:lock"

    async def __aenter__(self):
        for _ in range(20):
            acquired = await database_cache_add(self.key, True, 2)
            if acquired:
                self.acquired = True
                return self
            await asyncio.sleep(0.025)
        raise TimeoutError("Unable to acquire the room presence lock.")

    async def __aexit__(self, exc_type, exc, tb):
        if getattr(self, "acquired", False):
            await database_cache_delete(self.key)


@database_sync_to_async
def database_cache_add(key, value, timeout):
    return cache.add(key, value, timeout)


@database_sync_to_async
def database_cache_delete(key):
    cache.delete(key)
