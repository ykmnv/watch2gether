from channels.testing import WebsocketCommunicator
from channels.db import database_sync_to_async
from django.test import TestCase, TransactionTestCase

from config.asgi import application
from .models import Room


class RoomPageTests(TestCase):
    def test_landing_and_room_render(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        room = Room.objects.create()
        invite = self.client.get(f"/room/{room.slug}/")
        self.assertRedirects(invite, f"/?join={room.slug}", fetch_redirect_response=False)
        self.assertContains(self.client.get(f"/?join={room.slug}"), f'value="{room.slug}"')
        session = self.client.session
        session["nickname"] = "viewer"
        session.save()
        response = self.client.get(f"/room/{room.slug}/")
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, room.slug)
        self.assertContains(response, "initial-room-state")
        self.assertContains(response, "/static/css/style.css")

    def test_create_room_redirects_and_sets_nickname(self):
        response = self.client.post("/room/create/", {"nickname": "neon rider"})
        self.assertEqual(response.status_code, 302)
        room = Room.objects.get()
        self.assertIn(room.slug, response["Location"])
        self.assertEqual(self.client.session["nickname"], "neon rider")

    def test_invalid_nickname_is_rejected(self):
        response = self.client.post("/room/create/", {"nickname": "<script>"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(Room.objects.count(), 0)

    def test_join_by_code_or_full_url(self):
        room = Room.objects.create()
        response = self.client.post("/room/join/", {
            "nickname": "viewer",
            "room_code": f"https://example.test/room/{room.slug}/",
        })
        self.assertRedirects(response, f"/room/{room.slug}/", fetch_redirect_response=False)


class RoomConsumerTests(TransactionTestCase):
    def setUp(self):
        self.room = Room.objects.create()

    async def connect_user(self):
        communicator = WebsocketCommunicator(
            application,
            f"/ws/room/{self.room.slug}/",
            headers=[(b"host", b"localhost"), (b"origin", b"http://localhost")],
        )
        connected, detail = await communicator.connect()
        self.assertTrue(connected, repr(detail))
        await communicator.receive_json_from()  # welcome
        await communicator.receive_json_from()  # roster
        return communicator

    async def test_invalid_video_is_rejected_and_valid_video_persists(self):
        communicator = await self.connect_user()
        observer = await self.connect_user()
        await communicator.receive_json_from()  # observer joined

        await communicator.send_json_to({"type": "load_video", "video_id": "bad-id"})
        error = await communicator.receive_json_from()
        self.assertEqual(error["type"], "error")

        await communicator.send_json_to({"type": "load_video", "video_id": "dQw4w9WgXcQ"})
        event = await observer.receive_json_from()
        self.assertEqual(event["type"], "load_video")
        self.assertEqual(event["state"]["video_id"], "dQw4w9WgXcQ")
        await communicator.send_json_to({"type": "play", "position": 42.5})
        event = await observer.receive_json_from()
        self.assertEqual(event["type"], "play")
        self.assertEqual(event["state"]["playback_state"], "playing")
        self.assertEqual(event["state"]["position"], 42.5)
        await communicator.disconnect()
        await observer.disconnect()
        await database_sync_to_async(self.room.refresh_from_db)()
        self.assertEqual(self.room.video_id, "dQw4w9WgXcQ")

    async def test_chat_is_trimmed_and_bounded(self):
        communicator = await self.connect_user()
        observer = await self.connect_user()
        await communicator.receive_json_from()  # observer joined
        await communicator.send_json_to({"type": "chat", "message": "  hello   crew  "})
        event = await observer.receive_json_from()
        self.assertEqual(event["type"], "chat")
        self.assertEqual(event["message"], "hello crew")
        await communicator.disconnect()
        await observer.disconnect()
