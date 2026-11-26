from django.core.validators import MaxValueValidator, MinValueValidator, RegexValidator
from django.db import migrations, models
import rooms.models


class Migration(migrations.Migration):
    initial = True
    dependencies = []
    operations = [
        migrations.CreateModel(
            name="Room",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("slug", models.SlugField(default=rooms.models.generate_slug, max_length=32, unique=True)),
                ("video_id", models.CharField(blank=True, default="", max_length=11, validators=[RegexValidator("^[A-Za-z0-9_-]{11}$", "Enter a valid YouTube video ID.", inverse_match=False)])),
                ("playback_state", models.CharField(choices=[("paused", "Paused"), ("playing", "Playing")], default="paused", max_length=8)),
                ("position", models.FloatField(default=0, validators=[MinValueValidator(0), MaxValueValidator(86400)])),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
        ),
    ]
