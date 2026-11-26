from django.urls import path

from .consumers import RoomConsumer

websocket_urlpatterns = [path("ws/room/<slug:slug>/", RoomConsumer.as_asgi())]
