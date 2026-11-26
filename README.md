# Watch2Gether

A Django + Channels watch room for synchronized YouTube playback, real-time chat, and opt-in peer-to-peer voice. The interface is a responsive cyberpunk dashboard. Rooms have short shareable codes; no user account is required.

## Requirements

- Python 3.11+
- Redis 7+ for multi-process/deployed use (the development configuration uses in-memory channel/cache backends when `REDIS_URL` is empty)
- PostgreSQL for a production deployment (SQLite is the default for local development)
- HTTPS for deployed microphone access and secure cookies
- A TURN service is strongly recommended for WebRTC voice across restrictive NATs. Configure it using `RTC_ICE_SERVERS`.

## Local setup

```bash
cd Projects/watch2gether
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python manage.py migrate
python manage.py runserver
```

Visit <http://127.0.0.1:8000>. `runserver` serves ASGI because Daphne is installed. The development fallback uses an in-memory Channels layer and is only suitable for a single process.

For Redis locally, start `redis-server` and set `REDIS_URL=redis://localhost:6379/0`. Run with Daphne directly for an explicit ASGI server:

```bash
daphne -b 0.0.0.0 -p 8000 config.asgi:application
```

## Production configuration

Set environment variables (or provide them through your deployment secret manager):

```dotenv
DEBUG=false
SECRET_KEY=<unique-random-secret>
ALLOWED_HOSTS=watch.example.com
CSRF_TRUSTED_ORIGINS=https://watch.example.com
SECURE_SSL_REDIRECT=true
TRUST_X_FORWARDED_PROTO=true
REDIS_URL=redis://redis:6379/0
DATABASE_URL=postgres://watchuser:password@postgres:5432/watchdb
RTC_ICE_SERVERS=[{"urls":"stun:stun.example.net:3478"},{"urls":"turn:turn.example.net:3478","username":"user","credential":"secret"}]
```

`RTC_ICE_SERVERS` is a JSON array in the standard `RTCIceServer` format. Do not expose long-lived TURN credentials publicly; use time-limited credentials from your TURN provider for internet-facing deployments. Terminate TLS at a trusted reverse proxy and forward WebSocket upgrade requests to Daphne. Set `TRUST_X_FORWARDED_PROTO=true` only when the trusted proxy strips client-supplied forwarding headers and sets `X-Forwarded-Proto` itself. Use a managed Redis with authentication/TLS in production. SQLite is supported for local/single-instance use only.

Apply migrations and collect static files as part of deployment:

```bash
python manage.py migrate
python manage.py collectstatic --noinput
daphne -b 0.0.0.0 -p 8000 config.asgi:application
```

Run `python manage.py check --deploy` after setting production environment variables. Set `SECURE_SSL_REDIRECT=false` only when TLS termination is handled in a way that preserves Django's secure scheme detection.

The Compose stack requires `SECRET_KEY`, `POSTGRES_PASSWORD`, and `DATABASE_URL` to be set in the environment. The database URL should use the `postgres` service as its host, for example `postgres://watch:<url-encoded-password>@postgres:5432/watch`. Set `SECURE_SSL_REDIRECT=false` only for local testing without TLS.

## Publish on Render with `ykmnv.com`

`render.yaml` defines a **free trial** deployment in Frankfurt: the Docker web service, PostgreSQL, and Redis-compatible Key Value. The container applies database migrations on startup and binds to Render's `PORT`. The service is configured to accept `ykmnv.com`, `www.ykmnv.com`, and its Render hostname.

1. The `.com` registry lookup returned no RDAP record for `ykmnv.com` when checked on 2026-11-26. That is a promising sign, not a reservation: confirm availability and the current annual price at a domain registrar and register it yourself.
2. Push this project to a GitHub repository you control. In Render, choose **New → Blueprint**, connect that repository, and apply `render.yaml`. Review the resources and costs before confirming; Render may require a payment method even when choosing free plans.
3. Wait for the web service to deploy. Render assigns a temporary `*.onrender.com` address; this deployment is live at <https://watch2gether-ackt.onrender.com>.
4. In that Render web service's **Settings → Custom Domains**, add `ykmnv.com`. Render also supports adding/redirecting `www.ykmnv.com`.
5. At your registrar, use the DNS records Render displays. Render's general DNS guide uses an `A` record to `216.24.57.1` for the root domain and a `CNAME` for `www` to your Render service hostname. Remove conflicting `AAAA` records. Verify the domain in Render and wait for its managed HTTPS certificate.
6. Visit `https://ykmnv.com`, create a room, and check chat, reconnects, and playback. Microphone access requires HTTPS. For voice chat across restrictive networks, later configure a TURN provider through `RTC_ICE_SERVERS`.

**Free-tier caveats:** Render free web services sleep after 15 minutes without inbound traffic, so waking them can take about a minute and interrupt rooms. Free filesystems are ephemeral; the configured PostgreSQL database expires after 30 days, and free Key Value has no persistence. This is a trial/preview setup, not suitable for reliable public production use or important data. Upgrade the web service, database, and Key Value to paid plans before relying on it; check current Render pricing before provisioning. The domain registration is a separate purchase.

## Project layout

```text
config/                 Django settings, HTTP/ASGI routing
rooms/                  Room model, views, Channels consumer and migration
render.yaml             Render free-trial Blueprint
templates/rooms/        Landing page and watch-room views
static/css/style.css    Responsive neon/cyberpunk theme
static/js/              WebSocket, YouTube sync, chat, and WebRTC modules
requirements.txt
```

## Realtime protocol

The room WebSocket is `/ws/room/<slug>/`. The server validates message types and payload sizes, validates YouTube IDs and playback positions, and persists the current video/playback snapshot in the database. Chat content is rendered as text (never HTML). Presence uses the configured shared cache, so Redis is required for consistent rosters across workers. Video state changes are broadcast to room members; timestamps are reconciled on updates and every eight seconds. WebRTC signaling is relayed only to the addressed peer; media itself is not sent through Django.

Voice is optional and requires a secure browser context (`https://` or localhost), microphone permission, and valid ICE configuration. Audio is peer-to-peer mesh, so each participant adds a connection per other participant; this is intended for small private rooms, not large broadcasts.
