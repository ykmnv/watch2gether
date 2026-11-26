import re

from django.conf import settings
from django.http import HttpResponseBadRequest
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.views.decorators.http import require_POST

from .models import Room

NICK_RE = re.compile(r"[\w .'-]{1,24}", re.UNICODE)


def clean_nickname(value):
    nickname = " ".join((value or "").split()).strip()
    return nickname[:24] if nickname and NICK_RE.fullmatch(nickname[:24]) else ""


def home(request):
    return render(request, "rooms/index.html", {"join_code": request.GET.get("join", "")})


@require_POST
def create_room(request):
    nickname = clean_nickname(request.POST.get("nickname"))
    if not nickname:
        return HttpResponseBadRequest("Enter a nickname using letters, numbers, spaces, apostrophes, periods, or hyphens.")
    room = Room.objects.create()
    request.session["nickname"] = nickname
    request.session.save()
    return redirect("room", slug=room.slug)


@require_POST
def join_room(request):
    nickname = clean_nickname(request.POST.get("nickname"))
    room_code = (request.POST.get("room_code") or "").strip().lower()
    slug = room_code.rstrip("/").rsplit("/", 1)[-1].removeprefix("room/").strip()
    if not nickname:
        return HttpResponseBadRequest("Enter a valid nickname.")
    room = get_object_or_404(Room, slug=slug)
    request.session["nickname"] = nickname
    request.session.save()
    return redirect("room", slug=room.slug)


def room(request, slug):
    room_obj = get_object_or_404(Room, slug=slug)
    nickname = clean_nickname(request.session.get("nickname", ""))
    if not nickname:
        return redirect(f"{reverse('home')}?join={slug}")
    return render(
        request,
        "rooms/room.html",
        {
            "room": room_obj,
            "nickname": nickname,
            "initial_state": {
                "video_id": room_obj.video_id,
                "playback_state": room_obj.playback_state,
                "position": room_obj.position,
            },
            "rtc_ice_servers": settings.RTC_ICE_SERVERS,
        },
    )
