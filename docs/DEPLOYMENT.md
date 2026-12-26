# Deployment and operations

This guide takes AYHAM CINEMA from a local build to a public HTTPS/WSS deployment: a single Node.js server (behind your own TLS reverse proxy on a VPS, or as a managed **Render.com** web service using the bundled `render.yaml`), with an optional TURN relay for strict networks, plus the Windows desktop app and operational notes. It ends with the known limitations and a troubleshooting table.

**In a hurry and hosting on Render?** Jump to [Option C — Render.com](#option-c--rendercom-managed-no-vps); it is self-contained.

---

## 1. What a deployment looks like

```
                 ┌──────────────────────────── VPS / server ───────────────────────────┐
 Host browser ──►│  Caddy or nginx  (TLS :443)                                          │
 (or Electron    │     ├── /            → reverse proxy to 127.0.0.1:3001               │
  app pointed    │     ├── /api/*       → reverse proxy to 127.0.0.1:3001               │
  at the domain) │     └── /socket.io/* → WebSocket-capable proxy to 127.0.0.1:3001     │
       │         │                                                                     │
       │         │  Node.js process (PORT=3001) — signaling + static client            │
       │         │  coturn (optional, :3478 UDP/TCP, :5349, relay ports)               │
       │         └─────────────────────────────────────────────────────────────────────┘
       │
       │  WebRTC media (DTLS-SRTP): direct host ⇄ viewer, or relayed through coturn
       ▼
 Viewer browsers (phones, laptops, other networks)
```

- Only **one** Node.js process is needed. It serves the built web app, the REST API and Socket.IO on the same origin, so the browser uses same-origin signaling automatically and no `VITE_SIGNALING_URL` is needed.
- **Media never touches the server** unless TURN relaying is required for a particular viewer. Even then the traffic is TURN-relayed DTLS-SRTP ciphertext.
- TLS is mandatory for a public deployment: `wss://` and reliable WebRTC/ICE behavior need a secure context, and browsers block `http://` media URLs on HTTPS pages as mixed content. Caddy obtains Let's Encrypt certificates automatically; nginx + certbot is the alternative shown below.

### Requirements

| Item | Notes |
| --- | --- |
| Server | Any small Linux VPS (1 vCPU / 1 GB RAM is enough for signaling) or a Windows machine. Public IPv4 (IPv6 optional). |
| Domain | e.g. `cinema.example.com` with an A/AAAA record pointing at the server. |
| Node.js | 20+ (24.20 tested) and npm on the server for building; Node is needed at runtime. |
| Reverse proxy | Caddy (automatic HTTPS, simplest) or nginx + certbot. |
| Open ports | 80/tcp and 443/tcp for the web. Optional coturn: 3478/udp+tcp, 5349/tcp+udp (if `turns:` is used), relay range 49160–49200/udp. Do **not** expose 3001 publicly. |
| Clock | NTP-synchronized server clock (TURN HMAC credentials and playback timestamps depend on it). |

---

## 2. Build the app on the server

```bash
# 1) Get the code onto the server
git clone <your-repo> /opt/ayham-cinema      # or copy the project folder (without node_modules, release)
cd /opt/ayham-cinema

# 2) Install dependencies. Skip the Electron binary download on a headless server.
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci

# 3) Build client + server
npm run build
```

`npm run build` writes `client/dist` (static web app) and `server/dist` (compiled signaling server). If your build machine is Windows, run `npm run build` there and copy the repository including `client/dist` and `server/dist` (plus `node_modules` installed for the target platform, or run `npm ci --omit=dev` on the server after copying `package.json`/`package-lock.json` — note `--omit=dev` skips `typescript`/`vite`, so build first).

> `ELECTRON_SKIP_BINARY_DOWNLOAD=1` only matters when installing dev dependencies; it prevents the Electron post-install script from downloading a desktop binary you do not need on a server.

---

## 3. Configure the server (`/opt/ayham-cinema/.env`)

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3001
TRUST_PROXY=1

# The public web origin(s). Same-origin requests are always allowed; list every
# additional origin that hosts the client (www, alternate domains).
CLIENT_ORIGINS=https://cinema.example.com

# Room limits (defaults shown)
MAX_ROOMS=500
MAX_ROOM_PARTICIPANTS=8
HOST_GRACE_MS=120000
VIEWER_GRACE_MS=30000
ROOM_TTL_MS=21600000

# STUN (defaults shown)
STUN_URLS=stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302,stun:stun.cloudflare.com:3478

# TURN — fill these in after setting up coturn (section 6). Leave empty to run STUN-only.
TURN_URLS=turn:turn.cinema.example.com:3478?transport=udp,turn:turn.cinema.example.com:3478?transport=tcp,turns:turn.cinema.example.com:5349?transport=tcp
TURN_SECRET=<same long random secret as coturn static-auth-secret>
TURN_TTL_SECONDS=3600

# Fallback only (used when TURN_SECRET is empty): static TURN credentials
# TURN_USERNAME=ayham
# TURN_CREDENTIAL=<strong-password>
```

Notes:

- `HOST=127.0.0.1` keeps Node reachable only through the reverse proxy. Use `0.0.0.0` only if clients connect to port 3001 directly (not recommended for the public internet).
- `TRUST_PROXY=1` makes `express-rate-limit` use the client IP from `X-Forwarded-For`; make sure the proxy overwrites that header (both Caddy and the nginx config below do).
- `CLIENT_ORIGINS` must list the exact browser origins (scheme + host + port, no trailing slash). Missing entries cause 403 handshakes from those origins. On startup the server logs a warning when `CLIENT_ORIGINS` is empty in production.
- **Never** put `TURN_SECRET` or static TURN credentials in the client, in `VITE_*` variables, or in a public repository. The client only receives short-lived credentials from `GET /api/ice`.
- Keep `TURN_TTL_SECONDS` reasonable (1 hour default). Credentials are minted when `/api/ice` is requested, so a stale ICE cache only matters for long-lived sessions.
- `.env` is read from the project root and from `server/.env`. Existing environment variables take precedence.
- The server no longer sends `upgrade-insecure-requests` in its CSP, so plain-HTTP redirects of direct video URLs are not rewritten inside the app. When the app is served over HTTPS, use `https://` media URLs anyway — browsers block mixed-content media.

---

## 4. Run the server as a service

### Linux (systemd)

```ini
# /etc/systemd/system/ayham-cinema.service
[Unit]
Description=AYHAM CINEMA signaling server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ayham
Group=ayham
WorkingDirectory=/opt/ayham-cinema
EnvironmentFile=/opt/ayham-cinema/.env
ExecStart=/usr/bin/node /opt/ayham-cinema/server/dist/index.js
Restart=on-failure
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=10
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd --system --home /opt/ayham-cinema --shell /usr/sbin/nologin ayham
sudo chown -R ayham:ayham /opt/ayham-cinema
sudo systemctl daemon-reload
sudo systemctl enable --now ayham-cinema
sudo systemctl status ayham-cinema --no-pager
journalctl -u ayham-cinema -f        # logs
```

`SIGTERM` triggers a graceful shutdown: rooms are closed with `SERVER_SHUTDOWN` and sockets are disconnected cleanly.

### Windows Server (optional)

Run `node server\dist\index.js` as a service with [NSSM](https://nssm.cc/) or Task Scheduler ("At startup", "Run whether user is logged on or not"):

```powershell
nssm install AyhamCinema "C:\Program Files\nodejs\node.exe" "D:\AYHAM-CINEMA\server\dist\index.js"
nssm set AyhamCinema AppDirectory "D:\AYHAM-CINEMA"
nssm set AyhamCinema AppStdout "D:\AYHAM-CINEMA\logs\server.out.log"
nssm set AyhamCinema AppStderr "D:\AYHAM-CINEMA\logs\server.err.log"
nssm start AyhamCinema
```

Configuration comes from `D:\AYHAM-CINEMA\.env`. Put Caddy (Windows build) or IIS with ARR + WebSocket Protocol in front for TLS.

---

## 5. Reverse proxy with HTTPS/WSS

### Option A — Caddy (recommended, automatic TLS)

```caddyfile
cinema.example.com {
    encode zstd gzip

    # Socket.IO: WebSocket upgrade + long-lived connections
    @socketio path /socket.io/*
    reverse_proxy @socketio 127.0.0.1:3001 {
        transport http {
            read_timeout 1h
            write_timeout 1h
        }
    }

    # REST API and the web app
    reverse_proxy 127.0.0.1:3001
}
```

Caddy automatically obtains/renews certificates, redirects HTTP to HTTPS and forwards WebSocket upgrades. `trusted_proxies` defaults are fine for a local proxy; Caddy sets `X-Forwarded-For` to the real client IP.

### Option B — nginx + certbot

```nginx
# /etc/nginx/sites-available/ayham-cinema
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    listen [::]:80;
    server_name cinema.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name cinema.example.com;

    ssl_certificate     /etc/letsencrypt/live/cinema.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/cinema.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    # Only small JSON signaling bodies ever reach the app.
    client_max_body_size 64k;

    location /socket.io/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/ayham-cinema /etc/nginx/sites-enabled/
sudo certbot --nginx -d cinema.example.com        # obtains the certificate and reloads nginx
sudo nginx -t && sudo systemctl reload nginx
```

Important nginx details:

- `/socket.io/` needs HTTP/1.1, the `Upgrade`/`Connection` headers and `proxy_buffering off`; otherwise Socket.IO silently degrades to long-polling or fails. (With the app's 10 s ping interval, the default 60 s read timeout is usually fine, but 1 h avoids surprises.)
- `$http_host` vs `$host`: `Host $host` (without port) is correct here because the public site is on standard port 443 and `CLIENT_ORIGINS` is `https://cinema.example.com`.
- Keep `client_max_body_size` small: the application rejects bodies over 32 KB anyway.
- Firewall: allow 80/tcp and 443/tcp only (plus TURN ports if used); keep 3001 closed.

### Option C — Render.com (managed, no VPS)

The repository ships a `render.yaml` Blueprint so the whole app (built client + API + Socket.IO) can run as a single Render **Web Service** with automatic HTTPS/WSS. No reverse proxy, certificate or systemd unit is needed; skip sections 2–5 in that case.

1. Push the repository to GitHub/GitLab.
2. In Render: **New + → Blueprint → select the repo → Apply**, or create a **Web Service** manually with:
   - Runtime: Node, Node version `24.x`; Region of your choice; Instance type: Free or Starter (single instance — the app holds rooms in memory).
   - Build Command: `npm ci --include=dev && npm run build`
   - Start Command: `npm start`
   - Health Check Path: `/api/health`
3. Environment variables (the Blueprint sets the first four):

   | Variable | Value | Why |
   | --- | --- | --- |
   | `NODE_ENV` | `production` | Enables HSTS and the strict same-origin origin policy. |
   | `NODE_VERSION` | `24.x` | Matches the Node 24 LTS tested here. |
   | `TRUST_PROXY` | `1` | Render terminates TLS at its proxy; needed for correct client IPs in rate limiting. |
   | `ELECTRON_SKIP_BINARY_DOWNLOAD` | `1` | Skips the desktop binary download on the server. |
   | `CLIENT_ORIGINS` | unset (optional) | Same-origin is always allowed, so the `onrender.com` URL and any custom domain attached to the same service need nothing. Set it only if you host the client on another origin. |
   | `PORT` | set by Render | Do **not** hardcode a port; the server listens on `PORT` and `HOST` (defaults to `0.0.0.0` when unset). |
   | `TURN_URLS`, `TURN_SECRET` | optional | Add in the dashboard (marked `sync: false` in the Blueprint) if you want relay for strict NATs. Render only exposes HTTP(S)/WebSocket ports, so TURN must be an external coturn VPS or a managed TURN provider. |

4. Deploy. The first build installs dev dependencies (`--include=dev`, needed for Vite/TypeScript even though Render sets `NODE_ENV=production`), runs `npm run build`, then starts `node server/dist/index.js`. Open `https://<service-name>.onrender.com`: pages, API and Socket.IO (`wss://`) all share that HTTPS origin, so the browser's mic/camera calls work (HTTPS is a secure context) and the desktop app in Settings uses the same URL.

Render notes:

- **Free plan behaviour**: free web services spin down after about 15 minutes without traffic and cold-start on the next request (tens of seconds). Rooms, chat and call rosters live in memory, so any spin-down, deploy or manual restart drops active rooms (clients see the closed-room state). Use the Starter plan for an always-on server.
- **Single instance only**: do not scale the service to multiple instances; in-memory rooms and Socket.IO require one process (see Limitations).
- **Warnings at start**: `CONFIG WARNING: No TURN relay configured` and `CLIENT_ORIGINS is empty in production` are expected on a STUN-only same-origin Render deployment and harmless.
- **Custom domain**: add it in Render's Settings → Custom Domains and point DNS as instructed; Render issues the certificate. Because the app is served from the same origin as the API, no `CLIENT_ORIGINS` change is required for the custom domain itself.
- **Verification**:

  ```bash
  curl -s https://<service-name>.onrender.com/api/health
  curl -s -o /dev/null -w "%{http_code} %{content_type}\n" https://<service-name>.onrender.com/manifest.webmanifest   # 200 application/manifest+json
  curl -s -o /dev/null -w "%{http_code}\n" -H "Origin: https://evil.example" "https://<service-name>.onrender.com/socket.io/?EIO=4&transport=polling"   # 403
  curl -s -o /dev/null -w "%{http_code}\n" -H "Origin: https://<service-name>.onrender.com" "https://<service-name>.onrender.com/socket.io/?EIO=4&transport=polling"   # 200
  ```

  Then open the site in Chrome/Edge: create a room, join from another device, and test a voice call with the camera toggle.

---

## 6. TURN relay with coturn (for strict networks)

STUN is enough for most home networks, but symmetric NAT, carrier-grade NAT (common on mobile data) and strict corporate firewalls need a relay. Without TURN those viewers stay stuck at "Connecting…" while the host is fine.

### 6.1 Install coturn

```bash
sudo apt-get update && sudo apt-get install -y coturn
sudo sed -i 's/^#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/' /etc/default/coturn   # Debian/Ubuntu
# Fedora/RHEL: set `TURNSERVER_ENABLED=1` in /etc/sysconfig/coturn
```

### 6.2 `/etc/turnserver.conf`

```ini
listening-port=3478
tls-listening-port=5349
# Relay ports — keep this range narrow and open exactly it in the firewall.
min-port=49160
max-port=49200
# Public IP of the server (required behind NAT / cloud private networking)
external-ip=<SERVER_PUBLIC_IP>
# Must match TURN_SECRET in the app's .env
use-auth-secret
static-auth-secret=<LONG_RANDOM_SECRET>
realm=cinema.example.com
fingerprint
no-cli
no-multicast-peers
# Basic hardening: do not relay to private / loopback / link-local ranges
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=::1
```

Generate the secret with `openssl rand -hex 32` and put the same value into the app's `.env` as `TURN_SECRET`.

If you want `turns:` on port 5349, configure coturn's certificate (`cert=`/`pkey=`), or simply use `turn:` URLs on 3478 — TURN only relays the already-encrypted DTLS-SRTP media, so plain TURN is still an encrypted relay. Firewall:

```bash
sudo ufw allow 3478/udp
sudo ufw allow 3478/tcp
sudo ufw allow 5349/tcp          # only if offers turns:
sudo ufw allow 5349/udp          # only if offers turns:
sudo ufw allow 49160:49200/udp
sudo systemctl restart coturn
```

Cloud security groups must allow the same ports; for relay ports open UDP only.

### 6.3 How the app talks to TURN

- Browsers call `GET /api/ice`. The server builds the ICE list at request time (`server/src/ice.ts`): STUN URLs plus one TURN entry whose username is `<expiry-unix-seconds>:ayham-cinema` and whose credential is `base64(HMAC-SHA1(TURN_SECRET, username))` — the coturn REST API scheme (`use-auth-secret` + `static-auth-secret`). With this scheme coturn accepts the credential until the embedded expiry. Neither the secret nor the static username/password ever reaches the browser.
- If `TURN_SECRET` is unset but `TURN_USERNAME`/`TURN_CREDENTIAL` are set, those static credentials are sent in the ICE config instead (set `lt-cred-mech` and a `user=` line in coturn for that mode).
- `TURN_URLS` accepts `turn:` and `turns:` URLs; for `turn:` URLs you can add `?transport=udp` / `?transport=tcp` to offer both.
- `TURN_TTL_SECONDS` (default 3600) controls the credential lifetime.

### 6.4 Verify TURN

```bash
curl -s https://cinema.example.com/api/health
curl -s https://cinema.example.com/api/ice | python3 -m json.tool
# Expect: iceServers[0] = STUN urls, iceServers[1] = TURN with username "…:ayham-cinema" and an HMAC credential,
#         turnEnabled: true, ttlSeconds: 3600 — and NO static-auth-secret anywhere in the output.
```

Then use a real network test: host on Wi-Fi, viewer on mobile data with Wi-Fi off. In the viewer's Diagnostics panel, the peer connection should reach `connected`; if it stays `checking`/`failed` while the host sees the viewer, TURN is unreachable (check coturn logs, firewall, `external-ip`, and that the server clock is correct). Optional: `turnutils_uclient -v -u <expiry>:ayham-cinema -w <credential> <server>` from the coturn utils package.

---

## 7. Post-deployment verification checklist

1. `curl -sI https://cinema.example.com/` shows HTTP 200/301→200 and HSTS; `http://` redirects to `https://`.
2. `curl -s https://cinema.example.com/api/health` returns `{ ok: true, service: "ayham-cinema-signaling", … }`.
3. A WebSocket handshake to `wss://cinema.example.com/socket.io/?EIO=4&transport=websocket` succeeds from the browser console (`new WebSocket(...)` reaches `open`) — proves the proxy forwards upgrades.
4. The landing page loads; created rooms join; the browser Network tab shows Socket.IO over `wss://` (not long-polling loops).
5. Two devices on different networks (home broadband + mobile data) see/hear each other's stream inside the player; `/api/ice` reports `turnEnabled: true` if you need TURN.
6. A cross-origin test fails as expected: `curl -i -H "Origin: https://evil.example" "https://cinema.example.com/socket.io/?EIO=4&transport=polling"` returns 403.
7. Restart the service and confirm it comes back cleanly (`systemctl status`, `journalctl`), and that clients show the expected closed/disconnected state rather than hanging.
8. From a second browser that has never visited the site, confirm the join link works with the room's password.

---

## 8. Desktop app distribution

- Build on Windows with `npm run dist:win` (or `npm run dist:win:dir` for `release\win-unpacked\` only). Outputs in `release\`:
  - `AYHAM-CINEMA-Setup-1.0.0.exe` — NSIS installer (per-user install, selectable folder, Start Menu + desktop shortcuts, uninstaller);
  - `AYHAM-CINEMA-Portable-1.0.0.exe` — single-file portable build;
  - `win-unpacked\AYHAM CINEMA.exe` — unpacked app.
- **Signing**: the default build is unsigned and Windows SmartScreen will warn users. To sign, configure electron-builder with your Authenticode certificate, e.g. set `CSC_LINK` (path/URL/base64 of the `.pfx`) and `CSC_KEY_PASSWORD`, or add `win.certificateFile` / `win.certificatePassword` (or `win.signtoolOptions`) in the `build.win` section of `package.json`. Verify the signature with `signtool verify /pa /v "release\AYHAM-CINEMA-Setup-1.0.0.exe"`.
- **Connecting the desktop app**: the app defaults to `http://localhost:3001`. Users open **Settings** (gear icon in the header, also reachable from the "signaling server unreachable" banner) and set `https://cinema.example.com`, then **Test connection** → "Save". The URL is stored per user in the app's `localStorage`; there is no preconfigured URL baked into the build. User instructions: install, open Settings, set the server, create/join rooms. The app is a client only — someone must run the server (section 4).
- The packaged renderer is sandboxed and cannot navigate away from `app://ayham-cinema`; the `app://` origin is always allowed by the signaling server's origin policy, so desktop clients work without adding them to `CLIENT_ORIGINS`.
- Updates are manual (ship a new installer). Auto-update is not configured.

---

## 9. Operations

- **Logs**: the server logs to stdout — startup config summary/warnings, `join`, `disconnect`, rejected handshake origins, unhandled errors (without tokens or passwords). Use `journalctl -u ayham-cinema -f` or the NSSM log files. No log files are written by the app itself.
- **Health**: `GET /api/health` returns `{ ok, service, version, rooms, uptimeSeconds, time }`; use it for uptime monitoring (it is rate-limited at 300 req/min per IP).
- **State**: rooms, resume tokens (hashed), chat history (last 80 messages) and playback state live in memory. A restart drops all rooms (`room:closed` with `SERVER_SHUTDOWN` on graceful stop); clients show the closed-room state and users create new rooms. Nothing is persisted to disk.
- **Resources**: signaling is tiny (a few MB RAM for hundreds of rooms, mostly idle). The real cost is TURN bandwidth when relaying: each relayed viewer consumes roughly the host's send bitrate (typically 0.6–3 Mbps down + up on the TURN host), so size the VPS bandwidth to `relayed_viewers × bitrate`.
- **Capacity**: default `MAX_ROOMS=500`, up to 8 participants per room (`MAX_ROOM_PARTICIPANTS`), 6 h idle TTL for empty rooms. The host's upload bandwidth is the practical limit per room (mesh); 3–8 viewers on a normal home uplink is the intended range.
- **Scaling**: the server is intentionally a single process with in-memory rooms. Running multiple instances requires sticky sessions at the proxy, a shared Socket.IO adapter (e.g. `@socket.io/redis-adapter`) and moving `RoomManager` state to a shared store — not implemented. Vertical scaling is the supported path.
- **Backups**: nothing to back up besides your `.env` (keep TURN secrets safe) and, for coturn, `/etc/turnserver.conf`.
- **Upgrades**: on the server, `git pull` (or copy), `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci`, `npm run build`, `sudo systemctl restart ayham-cinema`. Active rooms end; announce maintenance ahead of time.
- **Time sync**: keep `systemd-timesyncd`/chrony enabled. TURN REST credentials and logical playback times rely on accurate clocks.

### Hardening checklist

- [ ] TLS via Caddy/certbot with auto-renewal; HTTP → HTTPS redirect; HSTS (already sent by the app in production and by the proxy configs above).
- [ ] Port 3001 bound to `127.0.0.1` / not exposed by the firewall.
- [ ] `CLIENT_ORIGINS` lists only your real origins; test that an evil origin gets 403.
- [ ] `TRUST_PROXY=1` behind the proxy; proxy overwrites `X-Forwarded-For` with the real client IP.
- [ ] `TURN_SECRET` is a long random value, different per environment, stored only in `.env` and coturn's config (chmod 600).
- [ ] coturn: `no-cli`, `no-multicast-peers`, `denied-peer-ip` ranges, narrow relay port range, firewall open only for required ports.
- [ ] Keep Node.js and npm dependencies updated (`npm audit`, `npm outdated`); rebuild and redeploy.
- [ ] Restrict SSH to keys only; disable password login.
- [ ] Monitor `/api/health`, disk, TURN bandwidth; review logs for repeated 403 handshakes or rate-limit bursts.

---

## 10. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Socket handshake returns **403** | The page's origin is not in the allow-list and is not same-origin with the API (e.g. static frontend on another domain, or `www.` vs apex mismatch). | Add the exact origin to `CLIENT_ORIGINS` and restart, or serve the app from the same origin as the API. |
| Socket.IO keeps **polling** or reconnects every few seconds | Reverse proxy is not forwarding WebSocket upgrades (missing `Upgrade`/`Connection` headers, HTTP/1.0, buffering, too-short read timeout). | Use the nginx/Caddy config above; confirm `wss://…/socket.io/?EIO=4&transport=websocket` reaches `open`. |
| WebRTC stays **Connecting…** for a remote viewer | UDP blocked / symmetric NAT / CGNAT and no working TURN. | Configure coturn, verify `/api/ice` shows `turnEnabled: true`, open TURN firewall ports (3478, relay range), check `external-ip`, verify server clock (HMAC expiration). |
| All viewers connect locally but nobody connects over the internet | Server behind NAT without public IP/port forwards, or host's `<video>` tab is throttled (hidden tab). | Use a public VPS; keep the host tab visible and awake. |
| Rate-limit errors (`429 RATE_LIMITED`) for everyone behind a corporate NAT | `TRUST_PROXY` not set, so every client shares the proxy IP. | Set `TRUST_PROXY=1` and ensure the proxy sends the real client IP. |
| Direct URL fails with CORS error, while the same URL plays in a normal tab | The media host does not send `Access-Control-Allow-Origin` (or the redirect target lacks it). The app must read the video into the capture pipeline. | Use a media host that sends CORS headers (and CORS on redirects); or download the file and use a local file source on the host. |
| Direct URL works on local HTTP but fails on the HTTPS site | Mixed content: `http://` media on an `https://` page. | Use an `https://` media URL. |
| Installing the desktop app shows "Windows protected your PC" | The EXE is unsigned. | Choose *More info → Run anyway* for builds you trust, or sign the artifacts with your own certificate. |
| Desktop app says "Signaling server unreachable" | Default `http://localhost:3001` is not running, or Settings still points at localhost. | Start the server, or set the public `https://` URL in Settings and use **Test connection**. |
| Rooms vanish after a deploy/restart | In-memory room state (by design). | Expected; users create a new room. Announce maintenance. |
| TURN credentials rejected after a while | Server clock drift, `TURN_TTL_SECONDS` too small, or `TURN_SECRET` mismatch. | Enable NTP; make sure both sides use the same secret; keep TTL ≥ 3600. |
| Call button shows a microphone/camera error | Permission denied in the browser/OS, no device, device busy, or the page is not a secure context. | Allow microphone/camera for the site (HTTPS or localhost is required), close other apps using the device, and check OS privacy settings. A denied camera leaves the voice call running; a denied microphone does not join. |
| Render service takes ~30–60 s to answer after idle | Free plan spins down inactive services. | Expected on Free; use Starter for always-on, or open the site once before the watch party. |

---

## 11. Limitations (deployment-relevant)

- **In-room calls are a full mesh**: every call member sends audio/video directly to every other member, so upload grows with call size (fine for small private rooms of up to 8 participants). Calls need HTTPS (secure context) for mic/camera; screen sharing is deliberately not offered.
- **Mesh upload**: the host uploads one stream per viewer (adapted per viewer). Large watch parties on a home connection will see reduced quality; there is no SFU. For bigger audiences, deploy an SFU-based product instead — AYHAM CINEMA is designed for small private rooms (up to 8 by default).
- **TURN is mandatory for some networks**: without it, viewers behind symmetric NAT/CGNAT/strict firewalls cannot connect. The project does not bundle a TURN server; coturn must be installed and operated separately.
- **Single server process**: state is in memory; no horizontal scaling, no shared sessions, no HA. A restart drops rooms.
- **No persistence**: no accounts, room history, chat logs or recordings. Chat history is bounded to the last 80 messages per room and disappears with the room.
- **Live capture timeline**: viewers cannot seek or pause independently; the logical timeline follows the host's state and the synchronized clock, with typical WebRTC latency (usually well under a second on a good connection) and a short visual catch-up after host seeks.
- **Browser support**: Chrome/Edge (Chromium) only. Firefox cannot capture audio via `captureStream()`; Safari is untested/unsupported. Mobile browsers may require a tap to start playback and may suspend playback in background tabs.
- **Direct URLs**: only direct, CORS-enabled, Range-capable `http(s)` media. No HLS/DASH, DRM, YouTube/Netflix or other page URLs; codecs are limited to what the browser can decode and WebRTC can encode (H.264/VP8/VP9/AV1 + Opus).
- **Electron**: unsigned builds show SmartScreen warnings; no auto-update; the desktop app is a client and needs a reachable signaling server; each user sets the server URL in Settings. Mixed Electron + web usage works as long as the deployment's `CLIENT_ORIGINS` covers the web origin (the `app://` origin is built in).
- **Security scope**: rooms are protected by a short code and an optional password, not by user accounts. There is no host identity verification (the first creator is the host), no content moderation/recording controls beyond the host closing the room, and no protection against participants re-sharing the room code or their resume tokens. Run it for trusted groups or add authentication at the reverse proxy if you need stronger access control.
- **Windows artifacts**: built and smoke-tested on this machine; the NSIS wizard and installation were not exercised end-to-end automatically. Verify on a clean Windows VM before wide distribution, and sign the binaries for public releases.
