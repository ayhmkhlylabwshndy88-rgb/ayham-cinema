# AYHAM CINEMA

**Private watch-together rooms, streamed directly from the host's browser to friends over real WebRTC media tracks.**

AYHAM CINEMA lets one host pick a local video file (or a CORS-enabled direct video URL), then share it in a private room with a short code or invite link. The host's browser captures the real audio and video tracks from its own `<video>` element with `HTMLMediaElement.captureStream()` and sends them to every viewer through `RTCPeerConnection` — encrypted, peer-to-peer whenever the network allows it. Viewers receive the live stream inside the AYHAM CINEMA player, and the host's play, pause, seek, speed, mute and volume are synchronized for everyone. Inside the same room, participants can start a **voice call** and switch their **camera** on or off at any moment — voice first, video optional.

- **No screen sharing, tab sharing or desktop capture** — the app never calls screen-capture APIs or pickers, and display capture is denied everywhere. The only camera/microphone access is `getUserMedia` in the in-room call module (`client/src/webrtc/CallManager.ts`), requested only when a participant presses **Join call** (microphone only) or turns their camera on.
- **Voice and video calls inside the room** — a Call tab with a live call roster, join/leave, mute, a camera toggle that upgrades the call to two-way video and back without hanging up, and a mesh of peer-to-peer `RTCPeerConnection`s. Call media also flows directly between participants and never through the server.
- **No movie uploads and no central media storage** — the signaling server only relays small JSON messages (room state, chat, call roster metadata, SDP/ICE). The video file never leaves the host device except as WebRTC packets.
- **Bilingual, right-to-left ready** — full English (LTR) and Arabic (RTL) UI with Arabic validation, media-source errors and call permission errors.
- **Installable app-like UI** — web app manifest, standalone display, safe-area support and a mobile bottom tab bar (Watch · People · Chat · Call), ready to wrap as an APK or add to a home screen.
- **Windows desktop app** — Electron shell with a hardened renderer, packaged as an NSIS installer and a portable EXE.
- **Render-ready server** — `render.yaml` blueprint, `PORT`/`HOST` env handling, `TRUST_PROXY=1`, same-origin HTTPS/WSS via Socket.IO WebSockets and `/api/health`.

> [اقرأ هذا الملف بالعربية](README.ar.md)

---

## Table of contents

1. [How it works](#how-it-works)
2. [Features](#features)
3. [Tech stack](#tech-stack)
4. [Project structure](#project-structure)
5. [Requirements](#requirements)
6. [Quick start](#quick-start)
7. [Development mode](#development-mode)
8. [Windows desktop app (Electron)](#windows-desktop-app-electron)
9. [Using the app](#using-the-app)
10. [Deploy on Render](#deploy-on-render)
11. [Configuration](#configuration)
12. [Tests](#tests)
13. [Security highlights](#security-highlights)
14. [Limitations](#limitations)
15. [Documentation](#documentation)

---

## How it works

```
 Host device (browser or Electron)                         Viewers (browsers)
 ┌───────────────────────────────────────────┐            ┌─────────────────────────┐
 │ <video> local file (blob:) or direct URL  │            │ ViewerStage             │
 │        │  MediaStream (real tracks)       │            │  <video srcObject=…>    │
 │        ▼                                  │            │  logical timeline       │
 │ video.captureStream()                     │            │  + overlay + quality    │
 │        │                                  │            └───────────▲─────────────┘
 │ RTCPeerConnection #1 ── WebRTC (SRTP) ────┼── video+audio ────────┤
 │ RTCPeerConnection #2 ── WebRTC (SRTP) ────┼── video+audio ────────┘
 └──────────────┬────────────────────────────┘
                │ Socket.IO (signaling only: room state, playback state, SDP/ICE, chat)
                ▼
 ┌───────────────────────────────────────────┐
 │ Node.js signaling server                  │
 │ REST /api/rooms, /api/ice, /api/health    │
 │ Socket.IO rooms + authorization + limits  │
 │ static client (optional, same origin)     │
 └───────────────────────────────────────────┘
```

1. The host creates a room (`POST /api/rooms`). The server returns a 6-character code and a secret resume token (only its SHA-256 hash is stored).
2. The host selects a local file (read into a `blob:` URL — nothing is uploaded) or a direct video URL (CORS required).
3. Each viewer joins with the code or link; the server checks the room password (if any), the participant cap and rate limits.
4. The host's `HostPeerManager` captures the real tracks with `video.captureStream()` and opens one `RTCPeerConnection` per viewer. SDP offers/answers and ICE candidates are relayed as opaque payloads by Socket.IO. Each offer carries a `pcId` so reconnects never confuse stale and fresh connections.
5. Viewers attach the arriving remote tracks to their `<video>` element. Because a captured live stream is a *live* feed (seeking a remote `video.currentTime` would do nothing), the viewer UI draws a **logical timeline** from the host's authoritative playback state plus a round-trip-compensated server clock. Pause, seek, speed and mute update the host's source, which changes the frames viewers receive; viewers never try to seek the live stream.
6. Play, pause, seek, speed, mute and volume are host-authoritative: the host sends them over Socket.IO and the server rebroadcasts the new playback state to everyone. Because viewers watch a live capture, seeking and resuming change the frames the host's `<video>` renders, which flow through the same WebRTC tracks; viewers update their logical timeline immediately and re-sync on any missed event. When the host reconnects or a viewer's tracks are missing, the viewer requests a fresh offer (`rtc:request-offer`) and the host renegotiates that peer connection. If the host had dropped, a successful resume re-offers every viewer its live stream.
7. **In-room calls** are independent of the movie stream. Pressing **Join call** requests microphone-only `getUserMedia`, registers with `call:join` and receives the call roster (`call:state` broadcasts metadata only — who joined and whether their camera is on). The browser opens one `RTCPeerConnection` per other call member (`CallManager`); the participant with the lower id makes the offer, and `call:signal` relays SDP/ICE opaquely through the same server. Turning the camera on requests `getUserMedia({ video: true })` and swaps in a video track with `replaceTrack`; turning it off swaps back to `null` and releases the camera while the voice call keeps running.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full protocol, state machine and design notes.

## Features

**Rooms & access**

- Private rooms with a 6-character code and a shareable invite link (`/#/join/CODE`).
- Optional room password (minimum 4 characters; stored as a salted `scrypt` hash, verified with a constant-time comparison).
- Resume tokens for every participant (32 random bytes, stored hashed) so reloads and network drops keep the same seat; tampered tokens are rejected and the stale session is cleared.
- Host role and per-participant role/status (host, viewer, online/offline, reconnect). The permission model (`canControlPlayback`, `canPublishSource`) is evaluated on the server and is ready for future co-host or co-source grants.
- Participant list with live bitrate per viewer, capacity limit (default 8), and clear presence states.
- Host leaving closes the room for everyone with a clear message; a host that drops by accident has a grace window (default 2 minutes) to reconnect and resume the same room, while viewers see an explicit "host disconnected" state.

**Media**

- Local video files (`mp4`, `m4v`, `webm`, `mov`, `ogv`, `ogg` — whatever the browser can decode) via `blob:` URL; the file is never uploaded.
- Direct video URLs (`http://` / `https://`) with pre-flight validation, redirect following and precise diagnoses: invalid URL, unsupported scheme, web page instead of a file, 401/403, 404, JSON/text/HTML masquerading as `.mp4`, CORS-restricted media, unsupported format. Every failure produces a localized, actionable message and never silently falls back to screen capture.
- Real tracks only: the host calls `video.captureStream()` once per source and adds the resulting audio/video tracks to every peer connection. There are no fake streams, generated canvas feeds or mock playback.
- Host studio with play/pause, ±10 s skip, timeline scrubber, playback speed, volume, mute, fullscreen and a live "tracks captured" indicator.
- Viewer stage with live logical timeline, buffering indicator, quality badge, "tap to play" fallback for strict autoplay policies, a local mute toggle and fullscreen (volume and mute are host-authoritative).
- **Adaptive mesh sending**: the host samples WebRTC outbound stats every 2 seconds per viewer and steps each viewer's video encoding profile (`maxBitrate`, `scaleResolutionDownBy`) up or down based on packet loss, round-trip time and available outgoing bitrate — without touching the audio sender. Profiles recover automatically when the network improves.
- Comprehensive diagnostics panel (host and viewer): signaling/ICE summary, clock offset, round-trip time, jitter, packet loss, codec, resolution, frames per second, bitrate, per-peer profile, and a one-click "reconnect media" action. A copyable diagnostics report helps debug remote setups.

**Calls (voice & video)**

- **Voice-first calling**: **Join call** asks only for the microphone and joins a peer-to-peer voice call in the room. No camera is requested until someone presses the camera button.
- **Camera switch**: one tap requests the camera, adds a video track to every existing call peer connection with `replaceTrack` (no renegotiation storm, no hang-up) and shows a local preview plus live peer video tiles. Tapping again removes the video track, stops the camera and returns everyone on that side to voice-only. The roster chip shows who is on camera and who is voice-only in real time.
- **Call controls**: native-style mute / camera / leave controls, a self tile that switches between camera preview and an avatar, peer tiles with connection state, and a waiting card while nobody else has joined.
- **Mesh calling**: each call member holds one `RTCPeerConnection` per other member (lower participant id offers), audio and video travel directly (DTLS-SRTP) and are never recorded or relayed by the server. Call state cleans up automatically when a participant leaves the room, closes the socket, is replaced by a newer tab, or when the room closes.
- **Honest errors**: a blocked microphone, a blocked camera, a missing device, an insecure (non-HTTPS, non-localhost) page or a full call each produce a localized English/Arabic message. A denied camera keeps the voice call alive; a denied microphone never joins the call. Failed requests never silently fall back to anything else.

**Experience**

- Premium dark cinematic UI: deep navy/black glass surfaces, violet and blue glows, animated aurora background, Framer Motion transitions, Lucide icons.
- Full English and Arabic localization with instant language switching, automatic `dir="rtl"` layout mirroring, Arabic validation and error messages, and Arabic-friendly typography (Cairo).
- App-like shell: web app manifest (`display: standalone`), theme color, iOS/Android home-screen meta tags, safe-area insets, and a mobile bottom tab bar (Watch · People · Chat · Call) below desktop width — on desktop the same sections live in the room sidebar, and a header call button jumps straight to the Call tab.
- Responsive layout tested down to a 390 px mobile viewport with no horizontal overflow.
- A low-effects ("lite") mode is automatically enabled while a room is joined so decorative CSS never starves the host's video pipeline during capture.
- Live chat inside the room (rate-limited; the last 80 messages are kept in memory for late joiners).
- Settings dialog (language, signaling server address for the desktop app, connection test) and keyboard-accessible controls.

**Desktop**

- Electron 45 app with a sandboxed, context-isolated renderer, no Node.js exposed to the page, and a strict CSP that forbids display capture (`display-capture 'none'`). Microphone and camera (`media`) are granted only to the app's own `app://ayham-cinema` page for the user-initiated call feature; every other permission and every other origin is denied.
- Production build served from the custom `app://ayham-cinema` scheme; default signaling server `http://localhost:3001`, changeable in Settings (stored in `localStorage`).
- Windows x64 NSIS installer and portable EXE produced by `electron-builder`.
- Camera/microphone permission prompts on Windows are handled by Electron: on macOS/Linux builds you would additionally need to allow the media permission type for the app origin and declare OS usage strings.

## Tech stack

| Layer | Technology |
| --- | --- |
| Web client | React 19, TypeScript 7, Vite 8, Tailwind CSS 4, Framer Motion 15, Lucide React 1.96, Socket.IO client 4.8, WebRTC (`RTCPeerConnection`), Web Audio (diagnostics only) |
| Fonts | Manrope Variable (Latin), Cairo Variable (Arabic) via Fontsource |
| Signaling server | Node.js (tested on 24.20), Express 5, Socket.IO 4.8, Zod 4, Helmet 9, express-rate-limit 8, cors, dotenv |
| Desktop | Electron 45, electron-builder 26 (NSIS + portable) |
| Tests | Playwright 1.66 driving installed Chrome (`channel: 'chrome'`), real H.264/AAC MP4 fixture made with FFmpeg |
| Tooling | npm workspaces (`client`, `server`), concurrently, tsx, cross-env, wait-on |

## Project structure

```
AYHAM-CINEMA/
├── client/                         # React web client (Vite, TypeScript)
│   ├── public/                     # favicons, app icon, manifest.webmanifest, icon-192.png
│   ├── src/
│   │   ├── components/
│   │   │   ├── Brand.tsx           # logo mark + wordmark
│   │   │   ├── CallPanel.tsx       # in-room voice/video call tab: roster, tiles, controls
│   │   │   ├── ChatPanel.tsx       # in-room chat
│   │   │   ├── CinematicBackground.tsx
│   │   │   ├── DiagnosticsPanel.tsx# connection/peer stats + reconnect + copy report
│   │   │   ├── HostStudio.tsx      # host source, player, transport controls
│   │   │   ├── LanguageToggle.tsx  # EN / AR switch
│   │   │   ├── Modal.tsx
│   │   │   ├── ParticipantList.tsx # invite link, copy, participant rows
│   │   │   ├── QualityBadge.tsx
│   │   │   ├── SettingsModal.tsx   # language, signaling server, connection test
│   │   │   ├── SourcePanel.tsx     # file picker + direct URL form + errors
│   │   │   └── ViewerStage.tsx     # viewer player, overlays, logical timeline
│   │   ├── context/SettingsContext.tsx
│   │   ├── i18n/                   # I18nContext, translations (en + ar)
│   │   ├── lib/
│   │   │   ├── api.ts              # REST client (rooms, ice, health)
│   │   │   ├── clipboard.ts
│   │   │   ├── config.ts           # language + signaling URL storage
│   │   │   ├── errors.ts           # error code → localized message
│   │   │   ├── format.ts
│   │   │   ├── media.ts            # URL validation/preflight, captureStream wrapper
│   │   │   ├── router.ts           # tiny hash router (#/, #/join/CODE, #/room/CODE)
│   │   │   └── session.ts          # sessionStorage resume sessions
│   │   ├── pages/
│   │   │   ├── LandingPage.tsx     # create/join forms, cinematic hero, call highlight
│   │   │   └── RoomPage.tsx        # room lifecycle, sockets, host/viewer layouts, call wiring, app shell (sidebar + mobile tab bar)
│   │   ├── webrtc/
│   │   │   ├── CallManager.ts      # in-room call mesh: getUserMedia (mic/camera), replaceTrack toggle, call peers
│   │   │   ├── HostPeerManager.ts  # capture → per-viewer RTCPeerConnection, adaptive stats
│   │   │   └── ViewerPeerManager.ts# answerer, inbound stats, reconnect
│   │   ├── App.tsx, main.tsx, index.css, types.ts
│   ├── index.html
│   ├── vite.config.ts              # dev proxy /api + /socket.io → :3001
│   └── tsconfig.json
├── server/                         # Node.js signaling server
│   ├── src/
│   │   ├── index.ts                # Express + Socket.IO, origin policy, rate limits, static serving
│   │   ├── rooms.ts                # RoomManager: rooms, tokens, passwords, playback, grace timers
│   │   ├── ice.ts                  # STUN/TURN config, ephemeral coturn REST credentials
│   │   ├── validation.ts           # Zod schemas
│   │   ├── config.ts               # env configuration + warnings
│   │   └── types.ts
│   └── tsconfig.json
├── electron/
│   ├── main.cjs                    # BrowserWindow, app:// protocol, CSP, permissions, smoke test
│   └── preload.cjs                 # contextBridge: minimal desktop metadata only
├── build/                          # icon.ico, icon.png (electron-builder resources)
├── scripts/
│   ├── generate-icons.py           # renders the app icons (Pillow)
│   ├── make-fixture.mjs            # builds tests/fixtures/ayham-test.mp4 with FFmpeg
│   └── test-helper-server.mjs      # local media host for URL tests (port 4100)
├── tests/
│   ├── e2e/                        # Playwright specs + helpers
│   │   ├── call.spec.ts            # in-room voice/video calls, permission errors, server call checks, mobile app shell
│   │   ├── core.spec.ts            # mandatory synchronized playback journey (TEST 1–8 + EXTRA)
│   │   ├── url-errors.spec.ts      # direct URL errors, CORS, redirect, positive URL flow
│   │   ├── security.spec.ts        # auth, tokens, origin policy, static no-capture scan
│   │   ├── i18n-ux.spec.ts         # Arabic RTL, Arabic errors, mobile layout
│   │   └── helpers.ts
│   └── fixtures/ayham-test.mp4     # 48 s, 640×360 H.264/AAC with 440 Hz tone (FFmpeg)
├── docs/
│   ├── ARCHITECTURE.md             # internals, protocol, design decisions
│   ├── TESTING.md                  # test strategy, actual results, manual checklist
│   └── DEPLOYMENT.md               # internet deployment, TURN, HTTPS, operations, limitations
├── release/                        # built Windows artifacts (after `npm run dist:win`)
│   ├── AYHAM-CINEMA-Setup-1.0.0.exe
│   ├── AYHAM-CINEMA-Portable-1.0.0.exe
│   └── win-unpacked/AYHAM CINEMA.exe
├── playwright.config.ts
├── render.yaml                     # Render.com Blueprint (web service + env vars)
├── package.json                    # npm workspaces + scripts + electron-builder config
├── .env.example
└── README.md · README.ar.md
```

Generated folders (`client/dist`, `server/dist`, `node_modules`, `release`, `test-results`, `playwright-report`) are excluded from version control by `.gitignore`.

## Requirements

- **Node.js 20+** (developed and verified with Node.js 24.20.0, npm 11.19.0) and npm.
- **Google Chrome or Microsoft Edge** (current version) for WebRTC + `captureStream()`; Firefox is not supported because its `captureStream()` is audio-only.
- **FFmpeg** on `PATH` only if you want to regenerate the test fixture (`npm run fixtures`); the pre-built fixture is already in `tests/fixtures/`.
- **Python 3 + Pillow** only if you want to regenerate icons (`npm run icons`).
- Windows 10/11 x64 for the desktop build.

## Quick start

Run from the project root (`D:\AYHAM-CINEMA`):

```powershell
npm install          # installs workspace dependencies (root, client, server)
npm run build        # type-checks + builds client/dist and server/dist
npm start            # starts the server on http://localhost:3001 and serves the built app
```

Open **http://localhost:3001** in Chrome or Edge. The same server hosts the web app and the signaling API, so the browser uses same-origin signaling automatically.

Useful scripts:

| Command | What it does |
| --- | --- |
| `npm run build` | Builds the client (`tsc` + Vite) and the server (`tsc`). |
| `npm start` | Starts the production server (`server/dist/index.js`, port 3001 by default). |
| `npm run dev` | Runs the signaling server (tsx watch, :3001) and Vite dev server (:5173) together. |
| `npm run dev:server` / `npm run dev:client` | Runs only one side. |
| `npm run fixtures` | Regenerates `tests/fixtures/ayham-test.mp4` (needs FFmpeg). |
| `npm run icons` | Regenerates the app icons (needs Python + Pillow). |
| `npm run electron:start` | Builds the client and opens the Electron desktop app from source. |
| `npm run electron:dev` | Runs server + Vite + Electron in development mode. |
| `npm run dist:win` | Builds and packages the Windows installer and portable EXE into `release/`. |
| `npm run dist:win:dir` | Packages only the unpacked app (`release/win-unpacked/`). |
| `npm run test:e2e` | Builds everything, then runs the Playwright end-to-end suite. |
| `npm run test:e2e:only` | Runs Playwright against the already-built `client/dist` and `server/dist`. |

## Development mode

```powershell
npm run dev
```

- Vite serves the UI at **http://localhost:5173** (HMR). It proxies `/api` and `/socket.io` (including WebSockets) to the signaling server on `http://localhost:3001`.
- The server prints configuration warnings at startup (for example when no TURN relay is configured).
- Open http://localhost:5173 in Chrome to test the web client. Use `http://localhost:5173` in both host and viewer tabs.
- Do not run `npm run build` / `npm run dist:win` while Playwright tests are running: the tests serve `client/dist` and rebuilds rewrite that folder mid-run.

## Windows desktop app (Electron)

```powershell
npm run electron:start     # build client, launch Electron from source (needs the server on :3001 or another URL in Settings)
npm run electron:dev       # server + Vite + Electron together
npm run dist:win           # Windows installer + portable EXE
```

Packaged artifacts (built by `npm run dist:win`, x64, unsigned):

| Artifact | Path | Notes |
| --- | --- | --- |
| NSIS installer | `release\AYHAM-CINEMA-Setup-1.0.0.exe` | Per-user install, choose install folder, creates Start Menu and desktop shortcuts. |
| Portable EXE | `release\AYHAM-CINEMA-Portable-1.0.0.exe` | Single self-contained executable, no installation. |
| Unpacked app | `release\win-unpacked\AYHAM CINEMA.exe` | Same files as inside the installer; useful for quick runs. |

Desktop behavior:

- The renderer runs from `app://ayham-cinema` with `contextIsolation`, `sandbox`, and no `nodeIntegration`. The preload exposes only `window.ayhamDesktop` (`isDesktop`, `appVersion`, `platform`).
- By default the app connects to the signaling server at `http://localhost:3001`. Open **Settings** (gear icon) to point it at any other `http(s)://` server — for example `https://cinema.example.com` — and use **Test connection** to verify it. The server address is stored in `localStorage`.
- The renderer is granted **only** the `media` permission (audio/video) and **only** for its own `app://ayham-cinema` origin, for the user-initiated in-room call feature. Screen/display capture, notifications, geolocation and every other permission — and every other origin — are denied. The CSP includes `display-capture 'none'; camera 'self'; microphone 'self'`.
- It connects to the default signaling server `http://localhost:3001`, or whatever `https://` URL you set in **Settings** (stored in `localStorage`).
- The packaged renderer is sandboxed and cannot navigate away from `app://ayham-cinema`; the `app://` origin is always allowed by the signaling server's origin policy, so desktop clients need no `CLIENT_ORIGINS` entry.
- To host a room you still need a signaling server reachable by every participant. For an internet deployment, either run the server yourself or use a hosted instance (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)) and set its URL in Settings.

Smoke-test the shell without showing a window:

```powershell
& .\node_modules\.bin\electron.cmd . --smoke-test "--smoke-report=test-results\electron-smoke.json"
& ".\release\win-unpacked\AYHAM CINEMA.exe" --smoke-test "--smoke-report=test-results\electron-smoke-packaged.json"
```

The smoke test loads the bundled UI offline, verifies the origin is `app://ayham-cinema`, the landing page renders, `window.ayhamDesktop` metadata is present and Node.js APIs are not exposed, then exits.

> The installer and portable EXE are **not code-signed** (no certificate was configured). Windows SmartScreen may show a "Windows protected your PC" prompt; choose *More info → Run anyway* for builds you produced yourself. For public distribution, sign the artifacts with your own Authenticode certificate.

## Using the app

### Host a watch party

1. Open the app, choose **Create room**, enter your name, an optional room title and an optional password (4+ characters). You receive a room code and an invite link.
2. In the Host Studio choose a source:
   - **Local file** — pick an MP4/WebM/MOV the browser can decode. The file stays on your device; the app reads it as a local `blob:` URL.
   - **Direct video URL** — paste a direct media file URL (for example `https://cdn.example.com/movie.mp4`). The host must send CORS headers (`Access-Control-Allow-Origin`) and should support HTTP Range requests. The app validates the URL before loading it and explains exactly what went wrong if it fails.
3. Press **Play**. Viewers cannot receive frames before you do — the preview is yours alone.
4. Share the invite link or code. Each viewer sees the stream appear inside the AYHAM CINEMA player; everything you do (play, pause, seek, speed, mute, volume) is applied to the source and reflected for every viewer immediately.
5. Use the participants panel to see who is connected and their live bitrate, the diagnostics tab to inspect media health, and the chat tab to talk.

### Join as a viewer

1. Open the invite link, or enter the code on the landing page's **Join** tab, type a name and the password if required.
2. The browser negotiates a direct WebRTC connection to the host. If the browser blocks autoplay with sound, press **Play stream** once.
3. If the host temporarily disconnects, the player shows a clear "host disconnected" overlay and resumes automatically when the host is back. If the room was closed by the host, an explanatory screen is shown with a way back to the landing page.

### Talk in a call

1. Open the **Call** tab (desktop sidebar, header call button, or **Call** in the mobile bottom bar) and press **Join call**. The browser asks for the microphone only; no camera is requested yet.
2. Once other members join, the call roster lists everyone with a *voice* or *camera* chip. Press the camera button to turn your camera on — the browser asks for camera permission, your preview appears in your tile, and the other call members see your video. Press it again to switch back to voice-only and release the camera.
3. Use mute to silence your microphone without leaving; **Leave** ends the call and releases the microphone and camera. Closing the room, losing the socket or being replaced by a newer tab also ends the call automatically.
4. Calls need a secure context: `https://` (or `http://localhost`). If the microphone or camera is blocked, a localized message explains why; a blocked camera keeps the voice call running, a blocked microphone does not join. Nothing falls back silently.

### Direct URL requirements (summary)

- Only `http://` and `https://` URLs are accepted; web pages (`.html`, YouTube/Vimeo/Netflix pages, etc.), HLS/DASH manifests and DRM-protected streams are not supported.
- The media host must allow cross-origin reads (`Access-Control-Allow-Origin`) because the stream is captured through a `crossOrigin="anonymous"` video element. Redirect targets must also be CORS-enabled.
- The media host should support `Range` requests so seeking works well.
- Plain `http://` URLs work when the app itself is opened over `http://` (local/LAN). When the app is served over HTTPS, browsers block mixed-content `http://` media, so use `https://` URLs.

## Deploy on Render

The repository includes a `render.yaml` Blueprint that runs the whole app as one Render **Web Service** with automatic HTTPS/WSS:

1. Push the repository to GitHub/GitLab.
2. In Render choose **New + → Blueprint → pick the repo → Apply** (or create a Web Service manually with the commands below).
3. Blueprint settings:

   | Setting | Value |
   | --- | --- |
   | Build Command | `npm ci --include=dev && npm run build` |
   | Start Command | `npm start` |
   | Health Check Path | `/api/health` |
   | Runtime / Node | `node` / `24.x` |
   | `NODE_ENV` | `production` |
   | `TRUST_PROXY` | `1` |
   | `ELECTRON_SKIP_BINARY_DOWNLOAD` | `1` |
   | `CLIENT_ORIGINS` | not needed (same-origin is always allowed) |
   | `PORT` | provided automatically by Render |

4. Open `https://<service-name>.onrender.com`. The UI, REST API and Socket.IO share that HTTPS origin (Render supports WebSockets), so microphones/cameras work for calls (secure context) and the desktop app can use the same URL in Settings.

Render notes:

- **Free plan**: services spin down after ~15 minutes without traffic and cold-start on the next request. Rooms, chat and call rosters are in memory, so any spin-down, deploy or restart drops active rooms. Use the Starter plan for an always-on server.
- **One instance only**: do not scale the service to multiple instances (in-memory rooms + Socket.IO).
- **TURN stays external**: Render does not host TURN servers. STUN works on most home networks; for symmetric NAT/strict networks add `TURN_URLS` and `TURN_SECRET` in the Render dashboard pointing at your own coturn VPS or a managed TURN provider. The startup warning about a missing TURN relay is expected and harmless.
- **Custom domain**: add it in Render → Settings → Custom Domains; TLS is automatic and `CLIENT_ORIGINS` needs no change because the app is same-origin.

Full details and verification commands are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) (Option C).

## Configuration

Copy `.env.example` to `.env` in the project root (or set environment variables). Important settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Set to `production` on a public server. |
| `HOST` / `PORT` | `0.0.0.0` / `3001` | Listening address and port of the signaling server. |
| `TRUST_PROXY` | `0` | Set to `1` behind nginx/Caddy so rate limiting sees the real client IP. |
| `CLIENT_ORIGINS` | empty | Comma-separated web origins allowed to use the API and open sockets (e.g. `https://cinema.example.com`). Same-origin is always allowed. |
| `MAX_ROOMS` | `500` | Maximum concurrent rooms. |
| `MAX_ROOM_PARTICIPANTS` | `8` | Room capacity (host + viewers). |
| `HOST_GRACE_MS` | `120000` | How long a dropped host may reconnect before the room closes. |
| `VIEWER_GRACE_MS` | `30000` | How long a dropped viewer keeps their seat. |
| `ROOM_TTL_MS` | `21600000` | Idle rooms with nobody online are swept after 6 hours. |
| `STUN_URLS` | Google + Cloudflare STUN | Comma-separated STUN URLs handed to clients at runtime. |
| `TURN_URLS` | empty | Comma-separated TURN URLs (e.g. `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp`). |
| `TURN_SECRET` | empty | coturn `static-auth-secret`; short-lived HMAC credentials are generated server-side per request. **Never sent to the browser.** |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | empty | Fallback static TURN credentials (used only when `TURN_SECRET` is unset). |
| `TURN_TTL_SECONDS` | `3600` | Lifetime of generated TURN REST credentials. |
| `CLIENT_DIST` | `client/dist` | Override the built frontend folder served by the server. |
| `VITE_SIGNALING_URL` | empty (build-time, optional) | Fixes the browser client's signaling URL. Leave empty for same-origin deployments. |

Invalid values fall back to defaults; startup logs list configuration warnings (missing TURN, missing `CLIENT_ORIGINS` in production). TURN credentials are resolved at runtime from `GET /api/ice` and are never embedded in the frontend bundle.

## Tests

The suite uses Playwright (with the installed Chrome channel, headless) against the production build. Two servers start automatically: the app on `http://127.0.0.1:3210` and a local media helper on `http://127.0.0.1:4100`.

```powershell
npm run test:e2e          # build client + server, then run all Playwright specs
npm run test:e2e:only     # run Playwright against existing builds
npx playwright test tests/e2e/core.spec.ts         # one spec
npx playwright test --headed tests/e2e/core.spec.ts
npx playwright show-report                         # open the HTML report
```

Last full run (2026-12-26, Windows, Chrome 159 headless, 48 s real MP4 fixture; `--disable-gpu` + synthetic media flags in `playwright.config.ts`):

| Spec | Tests | Result |
| --- | --- | --- |
| `tests/e2e/call.spec.ts` | 4 | ✅ 4 passed |
| `tests/e2e/core.spec.ts` | 9 | ✅ 9 passed |
| `tests/e2e/i18n-ux.spec.ts` | 3 | ✅ 3 passed |
| `tests/e2e/security.spec.ts` | 4 | ✅ 4 passed |
| `tests/e2e/url-errors.spec.ts` | 3 | ✅ 3 passed |
| **Total** | **23** | **✅ 23 passed, 0 failed, 0 skipped, 0 flaky** (≈ 1.5 min) |

The new `call.spec.ts` covers: a voice-first call between host and viewer with real audio RTP flowing both ways, the camera toggle switching to two-way video RTP and back to voice-only without dropping the call (checking remote `<video>` videoWidth/Height and RTP frames), mute, leave and roster cleanup; denied microphone/camera showing localized English/Arabic errors with no silent fallback (denied camera keeps the voice call alive); raw-socket server enforcement of call membership, validation, opaque signal relay, roster broadcasts and disconnect cleanup; and the 390 px mobile bottom tab bar opening the Call tab without overflow.

The mandatory scenarios map to tests as follows:

| Mandatory scenario | Covering test(s) |
| --- | --- |
| Local MP4 selected on host | `core.spec.ts` TEST 1 |
| Host play | TEST 2 |
| Two remote clients receive real video + audio tracks | TEST 3 |
| Remote clients see and hear media inside AYHAM CINEMA | TEST 4 (canvas frame analysis on the viewer element, Web Audio analyser tap on the attached remote `MediaStream` measuring the fixture's 440 Hz tone, plus growing inbound RTP audio energy/packets) |
| Host pause pauses all remote players | TEST 5 |
| Host seek synchronizes all remote players | TEST 6 |
| Late join during playback | TEST 7 |
| Disconnect / reconnect | TEST 8 |
| Unsupported / CORS-restricted URL shows clear error | `url-errors.spec.ts` test 1 (invalid URL, FTP, web pages, JSON-as-MP4, 404, no-CORS MP4, redirect to a web page); positive flows in tests 2–3 |
| No screen-capture APIs | `security.spec.ts` static scan test (source + built bundle + Electron shell) and CSP checks |

Additional coverage: room passwords and unknown rooms, tampered resume tokens, viewer authorization (cannot send playback updates or SDP offers), cross-origin socket/REST rejection, chat, host leave/room closed, Arabic RTL validation and media errors, and 390 px responsive layout.

Full details, evidence and caveats are in [docs/TESTING.md](docs/TESTING.md). Reports are written to `playwright-report/` (HTML) and `test-results/results.json` (machine-readable).

## Security highlights

- **Capture surface**: only `HTMLMediaElement.captureStream()` for the host's movie in `client/src/lib/media.ts`, plus `getUserMedia` in `client/src/webrtc/CallManager.ts` (microphone on call join, camera only on an explicit camera-on tap). The static scan test fails if any screen/display-capture API (`getDisplayMedia`, `desktopCapturer`, `tabCapture`, …) appears anywhere in client/server/Electron source or the built bundle, or if `getUserMedia`/`mediaDevices` appears outside `CallManager.ts`.
- **Calls**: call membership is enforced server-side for every call event (`call:media` and `call:signal` require being in the room's call, the signal target must be too), with Zod validation, SDP/ICE size bounds and the per-socket signaling rate limit. The roster is metadata only and members are removed on leave, disconnect, socket replacement and room close.
- **No uploads**: the server accepts only JSON bodies up to 32 KB; there are no multipart handlers, upload routes or file storage. Movie bytes never reach the server.
- **Tokens**: 32-byte random resume tokens and 6-character room codes; only SHA-256 hashes of resume tokens are stored in memory. Host credentials are issued only by `POST /api/rooms`; viewers cannot claim the host role.
- **Passwords**: optional room passwords are hashed with `scrypt` (16-byte salt) and checked with `timingSafeEqual`. Wrong-password attempts are limited to 8 per minute per socket and answered with generic error codes.
- **Authorization**: `playback:update` and `rtc:signal` offers require a server-side role check (`canControlPlayback` / `canPublishSource`); answers may not come from publishers; signaling targets must be room members. Signal payloads are Zod-validated and relayed opaquely.
- **Rate limiting**: HTTP API 300 req/min/IP, room creation 30 per 10 min/IP, room lookups 120/min/IP, chat 6 per 5 s per socket, socket signaling token bucket (burst 140, refill 45/s), failed joins 8 per minute per socket.
- **Origin policy**: HTTP CORS and the Socket.IO handshake share one allow-list — same-origin, `CLIENT_ORIGINS`, `app://ayham-cinema` (Electron) and local Vite dev origins outside production. Cross-origin handshakes are rejected with 403.
- **Headers**: Helmet sets a strict CSP (`default-src 'self'`, `script-src 'self'`, `display-capture 'none'`, `camera 'self'`, `microphone 'self'`, `frame-ancestors 'none'`), `X-Content-Type-Options`, `Referrer-Policy`, COOP/CORP, and HSTS in production. `x-powered-by` is disabled.
- **Errors**: internal errors are logged server-side; clients receive stable codes with localized, human-readable messages and never see stack traces or secrets.
- **TURN secrets** live only in server environment variables; browsers receive short-lived HMAC credentials from `/api/ice`.
- **Electron**: sandboxed renderer, context isolation, no Node integration, strict CSP including `display-capture 'none'`, permission handlers granting only `media` (audio/video) to the trusted app origin for calls and denying everything else, and navigation restricted to the app origin.

## Limitations

- **Live-stream timeline**: viewers receive a live WebRTC capture of the host's player. Their player shows a synchronized *logical* timeline (position computed from the host's state and a synced clock) rather than a seekable local copy. Seeking is performed by the host; viewers cannot seek independently. On a good connection WebRTC live latency is typically well under a second; after a seek, while the host's decoder jumps to a new position, there can be a brief visual catch-up for viewers.
- **Mesh upload cost**: the host uploads one stream per viewer. With adaptive bitrate the default profile scales down, but many viewers on a slow uplink will reduce quality for everyone. There is no SFU in this project.
- **In-room calls are a full mesh**: every call member sends audio/video to every other member, so upload grows with call size (intended for small private rooms, up to 8 participants). Calls require a secure context (`https://` or `localhost`) for microphone/camera access; screen sharing is intentionally not offered.
- **NAT traversal**: STUN covers most home networks. Symmetric NAT, carrier-grade NAT and strict corporate firewalls require a configured TURN relay (see `docs/DEPLOYMENT.md`). No TURN server is included.
- **Browser support**: Chrome/Edge (Chromium 110+ recommended) only. Firefox's `captureStream()` does not capture audio. Safari is not supported. Mobile Chromium browsers may restrict autoplay or background audio; a "tap to play" gate is provided.
- **Direct URLs**: must be direct, CORS-enabled media files supporting Range requests; HLS/DASH, DRM, YouTube/Netflix-style pages and servers without CORS headers are rejected with explanatory errors. HTTPS-served apps cannot play `http://` media (mixed content).
- **Codec support**: whatever Chrome can decode and WebRTC can encode (typically H.264, VP8, VP9, AV1 video and Opus audio). Unusual containers/codecs (e.g. HEVC, AC-3, some MKV files) may fail to load; remux to MP4 (H.264/AAC) if needed.
- **Single-process state**: rooms, tokens, chat history and playback state are in memory. Restarting the server drops active rooms; running multiple server instances requires sticky sessions and a shared Socket.IO adapter (not included).
- **No accounts or moderation tools**: rooms are ephemeral and anonymous; there is no persistent user database, chat history storage, recording, or host transfer. The host is always the creator of the room.
- **Windows artifacts are unsigned**: SmartScreen warnings are expected until you sign them with your own certificate. The Electron auto-updater is not configured.
- **Electron desktop needs a server**: the packaged app is a client; it does not embed the signaling server. Run the server separately or point Settings at a deployed instance.

Deployment guidance and TURN setup are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — internals, signaling protocol, sync model, WebRTC mesh, security model.
- [docs/TESTING.md](docs/TESTING.md) — how the tests work, what actually passed, evidence, and a manual checklist.
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — public internet deployment: reverse proxy, HTTPS/WSS, coturn TURN, systemd/Windows service, desktop distribution, operations.
- [README.ar.md](README.ar.md) — النظرة العامة بالعربية.

## License

MIT — see `package.json`. The bundled fixture video is generated locally for testing only.
