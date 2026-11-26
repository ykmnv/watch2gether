import secrets
import string

from django.core.validators import MaxValueValidator, MinValueValidator, RegexValidator
from django.db import models


def generate_slug():
    alphabet = string.ascii_lowercase + string.digits
    while True:
        slug = f"cyber-{''.join(secrets.choice(alphabet) for _ in range(4))}"
        if not Room.objects.filter(slug=slug).exists():
            return slug


class Room(models.Model):
    slug = models.SlugField(max_length=32, unique=True, default=generate_slug)
    video_id = models.CharField(max_length=11, blank=True, default="", validators=[
        RegexValidator(r"^[A-Za-z0-9_-]{11}$", "Enter a valid YouTube video ID.", inverse_match=False)
    ])
    playback_state = models.CharField(
        max_length=8, choices=(("paused", "Paused"), ("playing", "Playing")), default="paused"
    )
    position = models.FloatField(default=0, validators=[MinValueValidator(0), MaxValueValidator(86400)])
    updated_at = models.DateTimeField(auto_now=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.slug
