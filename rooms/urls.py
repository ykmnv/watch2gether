from django.urls import path

from . import views

urlpatterns = [
    path("", views.home, name="home"),
    path("room/create/", views.create_room, name="create_room"),
    path("room/join/", views.join_room, name="join_room"),
    path("room/<slug:slug>/", views.room, name="room"),
]
