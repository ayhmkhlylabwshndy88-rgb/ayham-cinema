# Architecture

This document explains how AYHAM CINEMA is put together: processes, modules, the signaling protocol, the synchronization model, the WebRTC mesh, the security model and the design decisions behind them. For deployment see [DEPLOYMENT.md](DEPLOYMENT.md); for testing see [TESTING.md](TESTING.md).

---

## 1. System overview

AYHAM CINEMA has three runtime pieces and two build outputs:

| Piece | Location | Role |
| --- | --- | --- |
| Web client | `client/` → `client/dist` | React SPA. Hosts capture media and publish it; viewers receive it. Served by the signaling server in production (same origin) or by Vite in development. |
| Signaling server | `server/` → `server/dist` | Express 5 + Socket.IO 4. Rooms, membership, authorization, playback state, chat, SDP/ICE relay, ICE config, rate limits. Optionally serves `client/dist`. |
| Desktop shell | `electron/main.cjs`, `electron/preload.cjs` | Electron 45 window that loads the built client from the custom `app://ayham-cinema` protocol and connects to a signaling server over HTTP(S)/WebSocket. |

Key invariant: **the signaling server never receives media**. It only sees JSON: room metadata, playback state, chat messages, SDP strings and ICE candidates. Movie bytes travel exclusively over SRTP between the host's and each viewer's browser (directly, or relayed by a TURN server if configured). There is no upload endpoint, no multipart parser, no object storage and no screen-capture API anywhere in the code base.

```
Host browser                                    Viewer browser
┌──────────────────────────────┐               ┌──────────────────────────────┐
│ pages/RoomPage (host)        │               │ pages/RoomPage (viewer)      │
│  ├─ HostStudio  <video>      │               │  ├─ ViewerStage <video>      │
│  │    └─ captureMediaStream()│               │  │    └─ srcObject=remote    │
│  ├─ HostPeerManager (N pcs)  │◄─── SRTP ────►│  └─ ViewerPeerManager (1 pc) │
│  └─ Socket.IO client         │               │  └─ Socket.IO client         │
└──────────────┬───────────────┘               └───────────────┬──────────────┘
               │ JSON over Socket.IO (WSS in production)        │
               ▼                                                ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ server/src/index.ts  Express + Socket.IO (in-memory RoomManager)            │
│   REST: /api/health · /api/ice · POST /api/rooms · GET /api/rooms/:code     │
│   WS:   room:join · playback:update · playback:sync-request ·               │
│         rtc:signal · rtc:request-offer · chat:send · room:leave · ping:time │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Processes and ports

| Process | Default address | Notes |
| --- | --- | --- |
| Signaling server + built web app | `http://0.0.0.0:3001` | `PORT`/`HOST` env. Serves `client/dist` when present. |
| Vite dev server | `http://localhost:5173` | `npm run dev` only. Proxies `/api` and `/socket.io` (ws) to `:3001`. |
| Test app server | `http://127.0.0.1:3210` | Playwright `webServer`, production mode. |
| Test media helper | `http://127.0.0.1:4100` | `scripts/test-helper-server.mjs` for URL tests. |

---

## 2. Source map

### 2.1 Client (`client/src`)

| Module | Responsibility |
| --- | --- |
| `main.tsx`, `App.tsx` | Mounts React (no `StrictMode`, so effects run once), wraps `I18nProvider` + `SettingsProvider`, picks the page from the hash route. |
| `lib/router.ts` | Tiny hash router: `#/`, `#/join/:code`, `#/room/:code`. `useRoute` re-reads the hash on subscribe so redirects fired by child effects are never lost. |
| `lib/config.ts` | Language (`ayham.lang`) and signaling URL (`ayham.signalingUrl`) persistence; URL normalization; desktop detection. |
| `lib/api.ts` | `fetch` wrapper for `/api/*` with typed error codes. |
| `lib/session.ts` | `sessionStorage` resume sessions keyed by room code (`ayham.session.<CODE>`), pending viewer join carried across the redirect from the landing page. |
| `lib/media.ts` | Media helpers: URL validation, CORS pre-flight probe, failure diagnosis, metadata wait, `captureMediaStream()` (the single `video.captureStream()` call site), file type checks, capability detection. |
| `lib/errors.ts`, `lib/format.ts`, `lib/clipboard.ts` | Error-code → localized message mapping, formatting (time, bitrate), clipboard helper. |
| `i18n/I18nContext.tsx`, `i18n/translations.ts` | English/Arabic dictionaries, `t(key, vars)`, `dir`/`lang` DOM attributes, persistence. |
| `context/SettingsContext.tsx` | Signaling URL state and settings dialog visibility. |
| `pages/LandingPage.tsx` | Cinematic landing, create/join forms, room preview (debounced `GET /api/rooms/:code`), validation errors, call-feature highlight. |
| `pages/RoomPage.tsx` | The orchestrator: room lifecycle state machine, socket wiring, clock sync, playback state handling, reconnect logic, chat, participant list, in-room call state (join/leave, mute, camera toggle, signaling relay), responsive shell (desktop sidebar tabs Watch · People · Chat · Call, mobile bottom tab bar + header call button), layout for host vs viewer. |
| `components/HostStudio.tsx` | Source panel tab, host `<video>` element, transport controls (play/pause, ±10 s, scrubber, speed, volume, mute, fullscreen), capture lifecycle, "tracks captured" indicator, host error surfacing. |
| `components/SourcePanel.tsx` | File picker and direct-URL form, loading state, structured error card with retry. |
| `components/ViewerStage.tsx` | Viewer `<video>`, remote stream attach, logical clock, autoplay handling, overlays (paused, host offline, host buffering, local buffering, tap to play, connecting), quality badge, local mute, fullscreen. |
| `components/ParticipantList.tsx` | Invite link/code with copy button, participant rows with role, online state, live bitrate. |
| `components/ChatPanel.tsx` | Chat history + composer (rate-limit aware). |
| `components/CallPanel.tsx` | In-room call tab: join card, localized permission errors, call notice, live call roster with camera state, self tile (camera preview or avatar), peer video tiles with connection state, waiting card, mute / camera / leave controls. |
| `webrtc/CallManager.ts` | Call mesh: one `RTCPeerConnection` per other call member, deterministic offerer (lower participant id), microphone-only `getUserMedia` on join, camera `getUserMedia` only on an explicit camera-on tap, `replaceTrack` camera switching without renegotiation, mute via `track.enabled`, peer stats, cleanup. |
| `components/DiagnosticsPanel.tsx` | Connection facts, ICE summary, clock offset, capability checks, host per-peer stats, viewer inbound stats, reconnect button, copy-report. |
| `components/SettingsModal.tsx` | Language switch, signaling URL edit/reset, `GET /api/health` connection test. |
| `components/QualityBadge.tsx`, `LanguageToggle.tsx`, `Modal.tsx`, `Brand.tsx`, `CinematicBackground.tsx` | Presentation and small UI primitives. |
| `webrtc/HostPeerManager.ts` | Publisher: one `RTCPeerConnection` per viewer, offers tagged with `pcId`, ICE candidate buffering, recovery timers, stats + adaptive encoding. |
| `webrtc/ViewerPeerManager.ts` | Subscriber: answerer for the host's offers, remote stream assembly, candidate queueing, inbound stats, manual/automatic offer requests. |
| `index.css` | Tailwind 4 entry, theme tokens, component classes in `@layer components`, lite-effects rules. |

State in `RoomPage` is deliberately held in refs alongside React state (`socketRef`, `hostStreamRef`, `remoteStreamRef`, `hostMgrRef`, `viewerMgrRef`, `playbackRef`, `latestPlaybackRef`, `sentPlaybackRef`, `clockOffsetRef`, …) so socket handlers created once always see current values without re-subscribing.

### 2.2 Server (`server/src`)

| Module | Responsibility |
| --- | --- |
| `index.ts` | Express app, Helmet/CORS/JSON setup, rate limiters, origin allow-list, REST routes, Socket.IO server with handshake origin check, all socket event handlers, static frontend serving, graceful shutdown. |
| `rooms.ts` | `RoomManager` and `AppError`: create/lookup rooms, 6-char codes, password hashing, viewer creation, resume-token lookup, socket attach/detach, grace timers, playback updates, room closing, idle sweeping, `publicState`, `toPublicParticipant`, permission checks, call roster (`joinCall` / `leaveCall` / `setCallMedia` / `broadcastCall` / `getCallMembers`) with cleanup in `detachSocket`, `removeViewer` and `closeRoom`. |
| `ice.ts` | Builds the `iceServers` array at request time from `STUN_URLS` and TURN env vars (HMAC REST credentials for `TURN_SECRET`, static credentials otherwise); never returns the secret. |
| `validation.ts` | Zod schemas for create/join/playback/rtc/chat/leave/call payloads, room code and display name. |
| `config.ts` | Environment parsing with defaults, `.env` loading from project root and `server/`, `validateConfig()` warnings. |
| `types.ts` | Shared server-side types (`Room`, `Participant`, `PlaybackState`, `ChatMessage`, …). |

### 2.3 Electron (`electron/`)

| File | Responsibility |
| --- | --- |
| `main.cjs` | Registers the privileged `app://` scheme, creates a `BrowserWindow` with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, installs a request interceptor that serves `client/dist` (or `AYHAM_DEV_SERVER_URL` in development) with a strict CSP, grants only `media` (audio/video) permissions to the trusted app origin for user-initiated calls while denying every other permission and origin, blocks window creation/navigation away from the app origin, and implements `--smoke-test`. |
| `preload.cjs` | `contextBridge.exposeInMainWorld('ayhamDesktop', { isDesktop: true, appVersion, platform })` — nothing else. |

The packaged app loads `app://ayham-cinema/index.html`; the default signaling URL is `http://localhost:3001` because `window.location` is not an `http(s)` origin. Users can override it in Settings.

---

## 3. Room lifecycle

### 3.1 Host creates a room

1. `LandingPage` validates the form locally (name 1–32 chars, password empty or ≥ 4 chars) and calls `POST /api/rooms` with `{ displayName, title?, password? }`.
2. `RoomManager.createRoom`:
   - rejects with `SERVER_BUSY` when `rooms.size >= MAX_ROOMS`;
   - generates a 6-character code from a human-friendly alphabet (`randomInt`), retrying on collision;
   - hashes the password with `scryptSync(password, randomSalt16, 64)`;
   - creates the host participant with a random 32-byte `resumeToken` (base64url) and stores only its SHA-256 hash;
   - initialises playback state: `{ isPlaying: false, position: 0, duration: 0, volume: 1, muted: false, playbackRate: 1, buffering: false, sourceActive: false, sourceType: null, sourceName: null, seq: 0, updatedAt }`.
3. Response `201`: `{ room: { code, title, locked, maxParticipants }, host: { participantId, displayName, resumeToken } }`. The host token is returned to the creator **only** in this response; it is never broadcast.
4. The client stores `{ role: 'host', participantId, resumeToken, roomCode }` in `sessionStorage` under `ayham.session.<CODE>` and opens `#/room/<CODE>`.

### 3.2 Viewers join

1. The invite link lands on `#/join/<CODE>`; the landing page shows a preview from `GET /api/rooms/:CODE` (`title`, `locked`, `hostOnline`, `participantCount`, `maxParticipants`).
2. If the room is locked and no password entered, the form shows a localized error without navigating. Otherwise the pending join (code, name, password) is kept in memory and the app navigates to `#/room/<CODE>`.
3. `RoomPage` opens the Socket.IO connection and emits `room:join` with `{ roomCode, displayName, password?, resumeToken? }`.
4. Server-side `room:join`:
   - a `resumeToken` path looks the participant up by SHA-256 hash in that room (host or viewer); an unknown token → `INVALID_TOKEN`;
   - the fresh-join path is viewer-only. When the room is locked, the password is verified with `timingSafeEqual`; every locked-room attempt consumes a `failedJoinBucket` token (8 per minute). New viewers are created with a fresh resume token;
   - `attachSocket` clears any pending removal timer, marks the participant online and detects whether this is a resume or replaces an older socket (duplicate tab). A replaced socket receives `session:replaced` and is disconnected;
   - the ack returns `{ participant, role, room: publicState, resumed, resumeToken? }`; other members receive `participant:joined` (new) or `participant:reconnected` (resume), and a resumed host also triggers `host:status { online: true }`.
5. `RoomPage` stores the session (including `resumeToken` for viewers), sets `phase = 'joined'`, renders the host studio or viewer stage and — for the host — sends the current playback state so late joiners see the correct timeline immediately.

### 3.3 Room capacity and authorization

- `MAX_ROOM_PARTICIPANTS` (default 8, minimum 2) caps host + viewers; a full room answers `ROOM_FULL`.
- Role checks are always server-side:
  - `playback:update` requires `canControlPlayback(participant)` → `FORBIDDEN` otherwise. The check runs **before** payload parsing so unauthorized clients cannot probe validation details.
  - `rtc:signal` offers require `canPublishSource(sender)`; answers from publishers are rejected (`FORBIDDEN`). Targets must be participants of the same room (`TARGET_NOT_FOUND`), not the sender (`INVALID_TARGET`), and online (`TARGET_OFFLINE`). The server never inspects or mutates SDP beyond checking that it is a string.
  - `rtc:request-offer` is rejected for publishers; it is relayed only to the online host.
- `participant.role` is `'host' | 'viewer'`; `participant.canControlPlayback` and `participant.canPublishSource` are per-participant flags initialised by role. `RoomManager` already checks role **or** flag, so a future "promote to co-host" feature only needs to flip the flags in one place and broadcast `participant:updated`.

### 3.4 Leaving, disconnecting, reconnecting

| Trigger | Server behaviour | Client behaviour |
| --- | --- | --- |
| Viewer clicks Leave (explicit `room:leave`) or is idle-disconnected beyond `VIEWER_GRACE_MS` (30 s) | Viewer removed immediately (explicit) or when the grace timer fires; `participant:left` broadcast. Room stays open. | The leaving tab clears its session and returns to the landing page; others remove the row. |
| Viewer's socket drops (reload, network blip) | Participant marked offline (`participant:updated`), grace timer starts (`VIEWER_GRACE_MS`). Host keeps the peer slot; if the viewer returns with the same `resumeToken` the timer is cancelled and `participant:reconnected` is emitted. | Socket.IO auto-reconnects and re-emits `room:join` with the stored resume token; a `reconnecting-banner` is shown while the socket is down. |
| Host's socket drops | `participant:updated` + `host:status { online: false, graceMs }`; viewers keep their seats; after `HOST_GRACE_MS` (2 min) the room is closed with `HOST_TIMEOUT`. | Viewers show `overlay-host-offline` and pause the logical timeline. The host page auto-reconnects with its resume token; on resume it re-offers the live stream to every online viewer (`syncViewers` + `reofferAll`). |
| Host clicks Leave | `room:leave` on a host closes the room (`HOST_LEFT`): `room:closed { reason }` is emitted and all sockets are disconnected. | Viewers see the `room-closed` screen with a localized reason; the host clears the session and returns home. |
| Server restarts | All in-memory rooms are gone (`SERVER_SHUTDOWN` on graceful exit). | Clients receive `room-closed`/reconnect errors, clear invalid sessions and show a fatal screen or join form. |
| Idle sweep | Every 30 s, rooms with nobody online and no activity for `ROOM_TTL_MS` (6 h) are closed with `ROOM_EXPIRED`; orphaned offline hosts past their grace window close with `HOST_TIMEOUT`. | Same as above. |

Session storage keys: `ayham.session.<CODE>` (role, participantId, resumeToken, roomCode), `ayham.lang`, `ayham.signalingUrl`. Viewer sessions that receive `INVALID_TOKEN` are cleared and the user is sent back to `#/join/<CODE>` with the code prefilled.

---

## 4. Signaling protocol

### 4.1 REST

| Method & path | Body / params | Success | Common errors (HTTP) |
| --- | --- | --- | --- |
| `GET /api/health` | — | `{ ok, service, version, rooms, uptimeSeconds, time }` | 429 `RATE_LIMITED` |
| `GET /api/ice` | — | `{ ok, data: { iceServers, ttlSeconds, turnEnabled } }` | 429 |
| `POST /api/rooms` | `{ displayName, title?, password? }` | `201 { ok, data: { room, host } }` | 400 `INVALID_INPUT`, 503 `SERVER_BUSY`, 429 `RATE_LIMITED` |
| `GET /api/rooms/:code` | — | `{ ok, data: { code, title, locked, hostOnline, participantCount, maxParticipants } }` | 404 `ROOM_NOT_FOUND`, 400 `INVALID_INPUT`, 429 |
| anything else under `/api` | — | — | 404 `NOT_FOUND` |
| other `GET` paths | — | `client/dist/index.html` (SPA fallback) | — |

Errors use one envelope: `{ ok: false, error: { code, message? } }`. `message` is a short non-sensitive hint; the client renders localized copy from `code` (translations in `client/src/i18n/translations.ts`, fallback in `lib/errors.ts`).

### 4.2 Socket.IO events

Client → server (all with an optional ack; acks are `{ ok: true, data? } | { ok: false, error: { code, message? } }`):

| Event | Payload | Authorization | Ack data / errors |
| --- | --- | --- | --- |
| `room:join` | `{ roomCode, displayName?, password?, resumeToken? }` | token lookup, or viewer password check | `{ participant, role, room, resumed, resumeToken? }`; `ROOM_NOT_FOUND`, `INVALID_TOKEN`, `INVALID_PASSWORD`, `ROOM_FULL`, `ALREADY_IN_ROOM`, `RATE_LIMITED`, `INVALID_INPUT` |
| `playback:update` | `{ isPlaying, position, duration, volume, muted, playbackRate, buffering, sourceActive, sourceType, sourceName }` (Zod-validated bounds) | `canControlPlayback` | `{ seq }`; `FORBIDDEN`, `NOT_IN_ROOM`, `INVALID_INPUT` |
| `playback:sync-request` | — | member | `{ playback }` |
| `rtc:signal` | `{ targetId, kind: 'offer' \| 'answer' \| 'ice', data: { pcId, sdp?, candidate? } }` | role rules above, target membership, signal token bucket | `{ ok: true }`; `FORBIDDEN`, `TARGET_NOT_FOUND`, `TARGET_OFFLINE`, `INVALID_TARGET`, `RATE_LIMITED`, `INVALID_INPUT` |
| `rtc:request-offer` | — | non-publisher, signal bucket | `{ relayed }`; `FORBIDDEN`, `RATE_LIMITED` |
| `call:join` | `{ cameraOn? }` (default `false`) | room member, signal bucket | `{ members }` (call roster); broadcasts `call:state` when the roster changed; `NOT_IN_ROOM`, `RATE_LIMITED`, `INVALID_INPUT` |
| `call:leave` | — | room member | `{ ok: true }`; removes from the roster and broadcasts `call:state` when present; `NOT_IN_ROOM` |
| `call:media` | `{ cameraOn }` | current call member, signal bucket | `{ ok: true }`; updates the roster entry and broadcasts `call:state`; `NOT_IN_ROOM`, `NOT_IN_CALL`, `RATE_LIMITED`, `INVALID_INPUT` |
| `call:signal` | `{ targetId, kind, data }` (kind `offer` \| `answer` \| `ice`; opaque JSON) | current call member, target must also be in the call, signal bucket | relayed as `call:signal`; `NOT_IN_ROOM`, `NOT_IN_CALL`, `INVALID_TARGET`, `TARGET_NOT_IN_CALL`, `TARGET_OFFLINE`, `RATE_LIMITED`, `INVALID_INPUT` |
| `chat:send` | `{ text }` (1–500 chars) | member, chat bucket | `{ id }`; `RATE_LIMITED`, `NOT_IN_ROOM`, `INVALID_INPUT` |
| `room:leave` | `{ closeRoom? }` | member | `{ ok: true }`; host leave closes the room |
| `ping:time` | `{ t0 }` | anyone connected | `{ t0, serverTime }` |

Server → client events:

| Event | Payload | Trigger |
| --- | --- | --- |
| `participant:joined` | `{ participant }` | A new viewer joined. |
| `participant:reconnected` | `{ participant }` | A participant with a resume token came back. |
| `participant:updated` | `{ participant }` | A participant went offline (grace timer started). |
| `participant:left` | `{ participantId, reason }` | Viewer removed. |
| `host:status` | `{ online, graceMs }` | Host dropped or returned. |
| `playback:state` | full `PlaybackState` including `seq`, `updatedAt` | Host published a playback update. |
| `rtc:signal` | `{ fromId, kind, data }` | Relayed SDP/ICE. |
| `rtc:request-offer` (to host) | `{ participantId }` | A viewer asked for a fresh offer. |
| `call:state` | `{ members: [{ participantId, displayName, role, cameraOn }] }` | Call roster changed: join, leave, camera toggle, disconnect/eviction; also sent to the joining member. Metadata only — never SDP/ICE/media. |
| `call:signal` (to target) | `{ fromId, kind: 'offer' \| 'answer' \| 'ice', data }` | Relayed call SDP/ICE between two call members. Opaque to the server. |
| `chat:message` | `{ message: { id, participantId, displayName, text, sentAt } }` | Chat broadcast. |
| `room:closed` | `{ code, reason }` | `HOST_LEFT`, `HOST_TIMEOUT`, `ROOM_EXPIRED`, `SERVER_SHUTDOWN`. |
| `session:replaced` | — | Another tab resumed this participant's seat. |
| `app:error` | `{ code, message? }` | Non-ack errors on events sent without a callback. |

Socket.IO tuning: `pingInterval: 10 s`, `pingTimeout: 8 s`, `connectTimeout: 15 s`, `maxHttpBufferSize: 1 MB`, transports `['websocket', 'polling']`. WebSocket is preferred; polling is available as a fallback.

### 4.3 Origin and abuse controls

- One allow-list drives CORS, the Socket.IO CORS callback and `allowRequest`: same origin as the request `Host`, `CLIENT_ORIGINS`, `app://ayham-cinema`, and local Vite origins when `NODE_ENV !== 'production'`. Requests without an `Origin` header are allowed (non-browser clients, tests).
- Cross-origin socket handshakes are rejected before the connection is established; a request with a malformed or foreign `Origin` gets HTTP 403.
- Rate limits: API 300/min/IP; room creation 30 / 10 min; room lookup 120/min; per-socket token buckets for signaling (burst 140, refill 45/s), chat (6 / 5 s), failed locked-room joins (8 / 60 s). HTTP limiters answer `429 { ok: false, error: { code: 'RATE_LIMITED' } }`.
- Request bodies are capped at 32 KB JSON; Zod enforces string lengths and numeric bounds (display name 1–32 chars, title ≤ 80, password ≤ 128, chat ≤ 500 chars, volume 0–1, position/duration 0–172800 s, playbackRate 0.25–4, SDP ≤ 120 KB, ICE candidate ≤ 4 KB, etc.).
- The server logs join/leave/disconnect/rejected-handshake/unhandled-error lines without tokens or passwords.

---

## 5. Media capture and source handling

### 5.1 Local file

1. `HostStudio` receives the `File` from a hidden `<input type="file">`; `isLikelyVideoFile` checks `file.type.startsWith('video/')` or a known extension.
2. A `URL.createObjectURL(file)` blob URL is assigned to the host `<video>` (no network request is made).
3. On `loadedmetadata`, duration and dimensions are stored; `playback:update` announces `sourceActive: true, sourceType: 'file', sourceName`.
4. `captureMediaStream(video)` calls `video.captureStream()` (preferring `captureStream`, falling back to `mozCaptureStream` only for compatibility detection; Firefox is not supported) and verifies at least one video track exists.

`captureStream()` is called **once per source** and the resulting `MediaStream` is reused for every viewer and across reconnects. Calling it again on the same element rebinds the element's capture and can silence audio or freeze playback — the test suite explicitly avoids touching `captureStream()` on the host element.

### 5.2 Direct URL

`loadDirectUrlIntoVideo(video, rawUrl)` in `lib/media.ts`:

1. `validateDirectUrl`: trims and parses the value as an absolute URL (`INVALID_URL` when parsing fails, when a hostname is missing, or when credentials are embedded in the URL), then rejects anything other than `http:`/`https:` (`UNSUPPORTED_URL_SCHEME`).
2. `preflightDirectUrl`:
   - known page extensions (`.html`, `.htm`, `.php`, `.asp`, `.jsp`, …) fail immediately with `NOT_DIRECT_VIDEO`;
   - known direct-video extensions (`.mp4`, `.m4v`, `.webm`, `.ogv`, `.ogg`, `.mov`) skip the network probe and go straight to the video element;
   - everything else gets a ranged CORS `GET` (`Range: bytes=0-2047`, 8 s timeout, `redirect: 'follow'`). Network/CORS failure → `CORS_OR_BLOCKED_MEDIA`; 401/403 → `CORS_BLOCKED_MEDIA`; other non-OK status → `SOURCE_LOAD_FAILED`; non-video `Content-Type` → `NOT_DIRECT_VIDEO`; timeout → `LOAD_TIMEOUT`.
3. The video element loads the URL with `crossOrigin = 'anonymous'` and `preload = 'auto'`; metadata must arrive within 25 s (`LOAD_TIMEOUT`).
4. If the element errors, `diagnoseDirectUrlFailure` performs a second ranged fetch (7 s timeout, `redirect: 'follow'`) and refines the cause: 401/403 → `CORS_BLOCKED_MEDIA`; other non-OK → `SOURCE_LOAD_FAILED`; HTML/JSON/XML/text bodies → `NOT_DIRECT_VIDEO`; `video/*` or `application/octet-stream` → `UNSUPPORTED_MEDIA_FORMAT`; fetch failure → `CORS_OR_BLOCKED_MEDIA`. If the diagnostic fetch cannot run, the element's `MediaError` code decides (`UNSUPPORTED_FORMAT`/`DECODE_ERROR` → `UNSUPPORTED_MEDIA_FORMAT`, otherwise `SOURCE_LOAD_FAILED`).
5. On any failure the `<video>` is reset (`removeAttribute('src')`, `load()`), no capture stream exists for the failed source, and `SourcePanel` shows a localized error card (title, explanation, "Try another source", and a collapsible technical detail with the stable code). Failures never fall back to another capture mechanism.

Note on HTTP→HTTPS upgrades: Helmet's default `upgrade-insecure-requests` directive was deliberately disabled on the server (`server/src/index.ts`), because with it Chromium rewrote plain-HTTP redirect targets of direct video URLs to `https://`, breaking legitimate CORS-enabled media hosts during local/LAN use and tests. On HTTPS deployments mixed content is already blocked by the browser.

### 5.3 Capture lifecycle in the client

- `HostStudio` creates the stream when a source becomes ready and calls `onStream(stream)` → `RoomPage` → `hostMgrRef.current.setStream(stream)`. `setStream` negotiates (or re-negotiates) every existing viewer and resets each peer's encoding profile to the recommended bitrate for the new video height.
- Changing the source destroys the old stream (stopping tracks) and creates a new one; the player resets position/duration and publishes a fresh playback state.
- Ending playback (host leaves, room closed, fatal error) stops all tracks and destroys the managers.

---

## 6. WebRTC mesh (host ⇄ viewer)

### 6.1 Topology

- One `RTCPeerConnection` between the host and each viewer (`bundlePolicy: 'max-bundle'`). Viewers never connect to each other.
- The host is always the offerer; the viewer is always the answerer. Offers and answers are sent through the server's `rtc:signal` relay addressed by participant id.
- Every connection generation gets a random `pcId`. Offers, answers and ICE candidates carry it; both sides ignore any signal whose `pcId` does not match the active generation. The viewer additionally ignores offers from any id other than the known host id.

### 6.2 Host side (`HostPeerManager`)

- `addViewer` / `removeViewer` / `syncViewers` / `reofferViewer` / `reofferAll` manage the peer map. `reofferAll` is used when the host reconnects and re-syncs with the room.
- `negotiate(viewerId)`: closes any previous peer, creates a new `RTCPeerConnection` with ICE servers from `/api/ice`, adds **all** tracks of the captured `MediaStream` via `pc.addTrack(track, stream)`, sets `degradationPreference = 'balanced'` for video when supported, wires ICE candidate emission, offers, and applies the encoding profile before and after `setLocalDescription`.
- Incoming answers: the first valid answer per generation is applied and any queued remote candidates are flushed; failures schedule a recovery renegotiation (800 ms). Incoming ICE candidates are added immediately if the remote description exists, otherwise queued per peer.
- Recovery: `failed` → renegotiate after 1.2 s; `disconnected` → renegotiate after 4.5 s if still disconnected. SDP/ICE work runs through `negotiate` again with a new `pcId`.
- Stats every 2 s (`sampleStats`): per viewer it reads `outbound-rtp` video/audio bytes and frame dimensions, `remote-inbound-rtp` loss/RTT, and the nominated `candidate-pair` RTT and `availableOutgoingBitrate`. Bitrates are derived from byte deltas. A quality label (`excellent` / `good` / `fair` / `poor` / `connecting` / `offline`) is computed from loss, RTT and available bitrate. Snapshots feed `RoomPage` → participant rows and diagnostics.
- Adaptive encoding (`adapt`):
  - initial video cap by captured height: ≥1080p → 4500 kbps, ≥720p → 3000, ≥480p → 1600, ≥360p → 900, otherwise 650; audio capped at 128 kbps;
  - **congested** when `availableOutgoing < 0.9 × current cap`, loss ≥ 6 %, or RTT ≥ 500 ms; at most once every 4.5 s: lower the cap by 20 % (and toward 0.85 × available), floor 350 kbps, increase `scaleResolutionDownBy` by ×1.2 up to 2.5;
  - **recovery** requires a comfortable link (available > 1.9 × cap or unknown, loss ≤ 2 %, RTT < 250 ms) for 3 consecutive samples and ≥ 6 s since the last change: raise the cap by ×1.18 (+100 kbps minimum) up to the initial cap and step the scale back down by ÷1.12 toward 1;
  - live adaptation only touches the video sender (`applyEncodingProfile(entry, false)`); re-applying audio parameters mid-stream could interrupt audio RTP, so audio is configured only at negotiation time.

### 6.3 Viewer side (`ViewerPeerManager`)

- Receives the host's offer through `handleSignal`. A duplicate offer for the active `pcId` is ignored. A new offer closes the old peer (unless it is the same generation), creates a fresh `RTCPeerConnection`, sets the remote description, wires `pc.ontrack` to add each incoming track into a persistent local `MediaStream`, creates an answer and sends it back through `rtc:signal`.
- ICE candidates arriving before the remote description are queued per `pcId` (up to 80 per generation, at most 6 generations) and flushed afterwards.
- `requestOffer()` emits `rtc:request-offer`, used on join, when no stream has arrived within 5 s of joining a live room, and by the diagnostics "Reconnect" button.
- Receiver latency hints: `jitterBufferTarget = 0` and `playoutDelayHint = 0` are set where supported to keep the live stream as close to real time as possible.
- Stats every 2 s: inbound video/audio bitrate, codec, RTT, jitter, packets lost, frames dropped, frame size/fps, connection state and quality classification; exposed to `ViewerStage` (quality badge) and diagnostics.
- On `offer`/`answer`/peer failure the viewer displays "Media connection interrupted. Reconnecting." and requests a new offer automatically (and the host's own recovery timers also renegotiate).

### 6.4 Late join and reconnect flow

1. A viewer joining a room where playback is active receives the current `room.playback` in the join ack and renders the logical timeline at the right position immediately.
2. The host receives `participant:joined` (or `participant:reconnected`) and calls `reofferViewer(participant.id)`: a new peer is created, the current captured tracks are attached, and an offer is sent. Media starts at the host's current playback position because the captured stream is live.
3. If tracks have not arrived within 5 s, the viewer sends `rtc:request-offer`; the host re-offers that viewer. If the offer or answer is lost, the host's recovery timer renegotiates again.
4. When the viewer reloads a live room, first it must negotiate fresh tracks, then it resumes playback — a "connecting" overlay is shown until `ontrack` delivers the video track.

### 6.5 In-room calls (`CallManager`, separate mesh)

Calls are completely independent of the movie stream: the host's captured `<video>` tracks and the call media never mix. Any room member (host or viewer) can join the call; call state is held by the server in `room.callMembers` and cleaned up when the participant leaves the room, their socket drops or is replaced, or the room closes.

- **Signaling contract**: `call:join { cameraOn? }` → ack `{ members }` + `call:state` broadcast; `call:leave`; `call:media { cameraOn }` (camera state only, used by the roster chip); `call:signal { targetId, kind, data }` relayed to the target as `call:signal { fromId, kind, data }`. All payloads are Zod-validated; `call:join`, `call:media` and `call:signal` consume the per-socket signal bucket; the server never inspects SDP/ICE beyond shape checks. `call:state.members` is metadata only (`participantId`, `displayName`, `role`, `cameraOn`).
- **Topology**: full mesh — every pair of call members shares one `RTCPeerConnection` (`bundlePolicy: 'max-bundle'`, ICE servers from `/api/ice`). The participant with the **lower participant id** is always the offerer for the pair; the higher id waits for the offer, so simultaneous joins never glare. Every generation carries a random `pcId`; stale answers/ICE are ignored, ICE arriving before the remote description is queued, and the offerer restarts a `failed` pair after 900 ms or a still-`disconnected` pair after 4.5 s.
- **Voice-first media**: joining requests `getUserMedia({ audio: {...}, video: false })` (echo cancellation, noise suppression, auto gain) through `acquireVoiceStream()`. Each peer connection adds the audio track and a `sendrecv` video transceiver whose sender starts with `replaceTrack(null)` — so video can be switched on later **without renegotiating SDP**.
- **Camera switch**: the camera button calls `acquireCameraStream()` → `getUserMedia({ audio: false, video: { width: 640, height: 360, frameRate: 24–30 } })`, then `setCameraTrack(track)` calls `sender.replaceTrack(track)` on every peer (and is remembered for peers created later). Turning it off calls `setCameraTrack(null)`, stops the camera tracks and releases the device while the voice call keeps running. `RoomPage` announces the new state with `call:media { cameraOn }`.
- **Mute / leave**: mute toggles `audioTrack.enabled` locally; leave calls `call:leave`, destroys every peer connection and stops the microphone (and camera) tracks.
- **Cleanup**: `call:state` with self missing, `session:replaced`, socket disconnect, room closed, fatal error and leaving the room all end the local call (with a visible notice where appropriate). On the server, `detachSocket` / `removeViewer` / `closeRoom` remove the participant from the call roster and broadcast the new `call:state`; the replaced-socket branch of `room:join` does the same for the previous socket.
- **Errors**: `call:join` failures show a localized message. Microphone errors (`CALL_MIC_PERMISSION_DENIED`, `CALL_MIC_NOT_FOUND`, `CALL_MIC_BUSY`, `CALL_MIC_FAILED`) abort the join; camera errors (`CALL_CAMERA_*`) keep the voice call alive and show the error in the call panel. An insecure context (`CALL_INSECURE_CONTEXT`) or missing media support (`CALL_UNSUPPORTED`, tested without touching forbidden APIs at load time) are reported explicitly. Nothing ever falls back silently.

---

## 7. Synchronization model

### 7.1 Two clocks

- **Host playback state** (authoritative): `{ isPlaying, position, duration, volume, muted, playbackRate, buffering, sourceActive, sourceType, sourceName, seq, updatedAt }`. `updatedAt` is the server timestamp (ms) when the state was accepted; `position` is the host `<video>.currentTime` at that moment. The host publishes on every meaningful event of its `<video>` element — play, playing, pause, waiting/stalled, seeked, ended, volume change, rate change, source load/unload — de-duplicated against the last payload (`sentPlaybackRef`). Every accepted update increments `seq`.
- **Server clock offset**: every 20 s (and on join) the client sends three `ping:time` probes, computes `offset = serverTime − (t0 + t1) / 2` for each successful probe, and keeps the sample with the smallest RTT. `clockOffsetMs` is used to convert the local clock to server time: `serverNow ≈ Date.now() + clockOffsetMs`.

A viewer computes the logical position as:

```
if state is playing and not buffering:
    logical = state.position + ((serverNow - state.updatedAt) / 1000) * playbackRate
else:
    logical = state.position
clamp to [0, duration]
```

The displayed `data-position` on the viewer player and the progress bar are driven by this logical value, refreshed on a timer. Because viewers play a *live* stream, `video.currentTime` on the viewer element is unrelated to movie time and is never used for sync (and never set).

### 7.2 Pause, seek, resume

- **Pause**: the host pauses its `<video>`; the captured video track emits frozen frames, audio goes silent, and the host publishes `isPlaying: false, position: currentTime`. Viewers freeze on the last frame, set their status to `paused`, show `overlay-paused` and the logical timeline stops at `position`.
- **Seek**: while paused or playing, the host sets `video.currentTime`; after `seeked` it publishes `position` (and `isPlaying`), the captured stream reflects the new frames, and viewers' logical timeline jumps to the new position. `seq` increments so stale broadcasts cannot overwrite newer state.
- **Resume**: `isPlaying: true` with the new `position`; viewers compute the logical position from that anchor and the server clock.
- **Buffering**: while the host's element is waiting for data it reports `buffering: true`; viewers show the host-buffering overlay and hold the logical position. Local viewer buffering (`waiting`/`playing` events on the remote `<video>`) is tracked separately and shown as "Buffering live stream".
- **Volume/mute**: host volume and mute are part of the state; viewer elements apply `volume` and `muted = state.muted || localMuted`. Local mute affects only that viewer.
- **Playback speed**: part of the state; the logical position integrates with `playbackRate`, and the host's element plays at that rate (the capture carries the sped-up audio/video).

### 7.3 Host disconnect

`host:status { online: false, graceMs }` makes viewers switch to the "host disconnected" overlay (stream paused, timeline held). If the host resumes before the grace period, viewers receive `host:status { online: true }`, the host re-offers, and on `ontrack` the viewers resume the logical timeline automatically. If the grace period expires the server emits `room:closed` and viewers see the closed-room screen.

---

## 8. Client rendering and UX details

- **Routing**: hash-based so static hosting needs no rewrite rules. Opening `#/room/CODE` without a stored session or a pending join redirects to `#/join/CODE` with the code prefilled. A stored viewer session is validated by the server when the room opens: a rejected token clears the session and returns to `/#/join/CODE`.
- **Viewer autoplay**: on stream attach the stage calls `video.play()`. If the browser rejects (autoplay policy), `viewer-enable-playback` ("Play stream") is shown; one click (a user gesture) starts playback. Muted playback is never substituted silently.
- **Host autoplay**: pressing Play is always a user gesture, so the host element plays with sound; errors are surfaced through localized messages.
- **Lite effects mode**: while a room is joined, `RoomPage` sets `document.documentElement.dataset.fx = 'lite'`. CSS rules under `html[data-fx="lite"]` freeze the animated aurora background, remove `backdrop-filter` blur, hide the decorative `.app-bg` layer and apply a static gradient. This keeps the compositor free so the host's `<video>` never stalls when viewers connect (the host `<video>` is the capture source; a stalled capture starves every peer connection).
- **Styling layers**: Tailwind 4 utilities; component classes (`.glass`, `.btn`, `.chip`, `.input`, `.player-shell`, …) live in `@layer components` so per-element utilities (`hidden`, `px-2.5`, `md:inline-flex`, …) can override them. The lite-mode rules are intentionally unlayered so they always win.
- **Bilingual layout**: `html[lang]`/`html[dir]` are set from the saved language; spacing uses logical properties (`ms-*`, `me-*`, `start-*`, `end-*`) where mirroring matters. The Arabic dictionary is typed against the English key set via `Record<TranslationKey, string>` so missing keys fail type-checking.
- **Accessibility**: semantic buttons, `aria-label`s from translations, `role="alert"` on error cards, focus-visible outlines, reduced-motion media query.
- **App-like shell**: `client/public/manifest.webmanifest` (standalone display, theme color, 192/512 icons), Apple/mobile web-app meta tags in `index.html`, `.safe-top` / `.safe-bottom` safe-area padding. Below desktop width the room uses a fixed bottom tab bar (`app-tabbar`, testids `nav-watch` · `nav-people` · `nav-chat` · `nav-call`) and the header call button jumps to the Call tab; desktop keeps the four-tab sidebar (Watch · People · Chat · Call).

---

## 9. Electron shell details

- `protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])` before `app.whenReady()`.
- `protocol.handle('app', ...)` maps `app://ayham-cinema/<path>` to files under `client/dist` (SPA fallback to `index.html` for unknown non-asset paths, with `.webmanifest` served as `application/manifest+json`) with a `Content-Security-Policy` header that forbids display capture (`display-capture 'none'`), allows `camera 'self'` / `microphone 'self'` only for the app origin's call feature, and only allows self-hosted scripts plus `connect-src http(s)/ws(s)` for the signaling server and `media-src blob: http: https:` for host media playback.
- `session.defaultSession.setPermissionRequestHandler` and `setPermissionCheckHandler` grant **only** the `media` permission, only for the trusted app origin (`app://ayham-cinema` or the dev server URL), and only for `audio` / `video` media types; every other permission (`display-capture`, notifications, geolocation, …) and every other origin is denied. `will-navigate` blocks navigation away from `app://ayham-cinema`; `setWindowOpenHandler` denies new windows; webviews are disabled.
- `--smoke-test` waits for `did-finish-load`, evaluates a small script in the renderer (origin, root element, create form, create button, brand, `window.ayhamDesktop`, absence of `require`/`process`), writes the JSON report to `--smoke-report=<path>` and exits 0 or 1. It requires no server: the UI shows its localized "signaling server unreachable" state on the landing page.

---

## 10. Security model summary

| Asset | Protection |
| --- | --- |
| Room access | 6-char code (32^6 ≈ 1.07 × 10^9 combinations), optional scrypt password (4+ chars), locked-room attempts rate-limited per socket, per-IP creation/lookup limits. |
| Session / host identity | 32-byte random resume tokens, stored as SHA-256 only; host token issued solely by `POST /api/rooms`; token replacement invalidates the old socket; tampered tokens → `INVALID_TOKEN` → session cleared. |
| Media | Never uploaded. WebRTC uses DTLS-SRTP (browsers enforce encryption); SDP/ICE travel over the signaling channel (WSS in production). TURN relays ciphertext. |
| Authorization | Server-side role/permission checks before parsing payloads; publishers cannot answer, viewers cannot offer or update playback; signaling targets must be in-room members. |
| Abuse | Per-socket token buckets for signaling, chat and failed joins; HTTP rate limiters; 32 KB JSON body limit; Zod validation on every payload; Socket.IO max buffer 1 MB. |
| Cross-origin abuse | Handshake origin allow-list; CORS allow-list; no credentials/cookies used for room auth (Bearer-like resume token in the join payload). |
| Capture abuse | Only `video.captureStream()` (host movie source) and `getUserMedia` in `client/src/webrtc/CallManager.ts` (mic on call join, camera only on explicit camera-on, both user-initiated) exist in source and bundle; no screen/display capture API anywhere (tested). CSP `display-capture 'none'`, `camera 'self'`, `microphone 'self'`; Electron grants only `media` audio/video to the app origin for calls and denies everything else. |
| Information leaks | Generic error codes to clients, internal details only in server logs; no tokens/secrets logged; TURN secret only server-side; diagnostics report contains no resume tokens. |
| Transport | HTTPS/WSS terminates at a reverse proxy in production (see DEPLOYMENT.md); HSTS enabled in production mode; CSP, nosniff, frame-ancestors none, referrer no-referrer. |
| Supply chain | Pinned dependency versions in `package-lock.json`; no dynamic code execution; CSP `script-src 'self'` with no inline scripts. |

Not in scope: end-to-end identity of the host, protection against a malicious host sharing a stream, content DRM, account management, audit trails, or protecting room codes from being shared by participants.

---

## 11. Design decisions and trade-offs

- **Mesh instead of SFU**: zero media infrastructure and true browser-to-browser transport for small private rooms; cost is host upload bandwidth proportional to viewers. Adaptive per-viewer encoding profiles were chosen as the simplest effective mitigation.
- **Live capture instead of file sync**: viewers never receive the file, satisfying "media stays on the host device". The trade-off is that viewers cannot seek locally; the logical timeline and host-controlled seeking reproduce the expected watch-party behavior.
- **One capture stream, many peers**: capture APIs are known to be fragile when called repeatedly; reusing the stream avoids re-binding issues and keeps the host CPU cost flat in the number of viewers.
- **Server never inspects SDP**: keeps the server simple and avoids coupling to browser SDP dialects; security rests on role checks and opaque relay, with size/shape checks only.
- **In-memory state**: ephemeral rooms need no database and leave no media or chat traces on disk. The trade-off is losing rooms on restart and single-instance deployment.
- **Custom hash router + no SSR**: the app is a private desktop-style tool; hash routing avoids server rewrite rules and works identically from `file://`-like Electron origins and static hosts.
- **Calls as a separate mesh, not part of the host's publisher**: calling must work for every participant (including viewers and rooms where nobody is sharing a movie), so `CallManager` owns its own peer connections and signaling (`call:*`), while the host's `HostPeerManager` stays untouched. Pre-adding audio and a `sendrecv` video transceiver lets the camera switch with `replaceTrack` alone — no renegotiation storm and no dropped call. Trade-off: full-mesh upload grows quadratically with call size, acceptable for small private rooms (≤ 8 participants).
- **Tests drive real Chrome with a real MP4**: the mandatory acceptance criteria are about real tracks and real audio/video, so the suite uses the installed Chrome (not a mocked peer connection), real `captureStream()`, canvas frame analysis and a Web Audio analyser on the remote stream, with real inbound RTP stats as corroboration.
