# Testing

This document describes how AYHAM CINEMA is verified, what was actually executed, what passed, and how to reproduce or extend the checks. All results below come from real runs on the development machine (Windows, Chrome 159 headless, Node.js 24.20.0) — nothing in this file is a projection.

---

## 1. Summary of the last full run

| Item | Value |
| --- | --- |
| Command | `npx playwright test` (after `npm run build`; `--disable-gpu` + fake-media flags in `playwright.config.ts`) |
| Date | 2026-12-26 (final verification run started 07:47:05 UTC / 10:47 local, after the last source build) |
| Duration | 1.5 min (Playwright wall time; 87.0 s summed per-test+setup in `results.json`) |
| Spec files | 5 |
| Tests | **23 passed**, 0 failed, 0 skipped, 0 flaky |
| Reports | `test-results/results.json` (JSON), `playwright-report/index.html` (HTML), `test-results/run-full.log` (raw list output) |

Per-test durations below are from `test-results/results.json` of this final run (rounded to 0.1 s).

| Spec | Tests | Result |
| --- | --- | --- |
| `tests/e2e/call.spec.ts` | 4 (new: in-room voice/video calls + mobile app shell) | ✅ all passed |
| `tests/e2e/core.spec.ts` | 9 (TEST 1–8 + EXTRA) | ✅ all passed |
| `tests/e2e/i18n-ux.spec.ts` | 3 | ✅ all passed |
| `tests/e2e/security.spec.ts` | 4 | ✅ all passed |
| `tests/e2e/url-errors.spec.ts` | 3 | ✅ all passed |

Individual tests (execution order in `test-results/results.json`):

| # | Spec | Test | Time |
| --- | --- | --- | --- |
| 1 | call | voice-first call: real audio RTP both ways, camera on/off switches to video and back, mute and leave work | 4.1 s |
| 2 | call | denied microphone/camera shows localized errors, never silently falls back, and a denied camera keeps the voice call alive | 2.5 s |
| 3 | call | server enforces call membership, validation, roster broadcasts and cleanup on disconnect | 0.1 s |
| 4 | call | mobile app shell: bottom navigation opens the Call tab and a call fits a 390px viewport without overflow | 3.7 s |
| 5 | core | TEST 1 — local MP4 is selected and captured on the host device | 0.1 s |
| 6 | core | TEST 2 — two remote clients join and host play starts synchronized playback | 3.7 s |
| 7 | core | TEST 3 — both remote clients receive real live WebRTC video and audio tracks | 3.5 s |
| 8 | core | TEST 4 — remote players visibly and audibly render real media inside AYHAM CINEMA | 4.2 s |
| 9 | core | TEST 5 — host pause pauses the logical playback of every remote player | 1.6 s |
| 10 | core | TEST 6 — host seek is applied to all remote clients and playback resumes in sync | 1.5 s |
| 11 | core | TEST 7 — a late joiner during playback receives live media at the current position, then leaves cleanly | 6.2 s |
| 12 | core | TEST 8 — viewer and host disconnect/reconnect resume the room and restore real media | 8.7 s |
| 13 | core | EXTRA — chat works, host leave closes the room for viewers, and Arabic RTL UI still works | 1.0 s |
| 14 | i18n-ux | switches to Arabic RTL, keeps the choice after reload and shows Arabic validation errors | 3.1 s |
| 15 | i18n-ux | Arabic room UI shows Arabic media-source errors and still loads a real local file in RTL | 3.0 s |
| 16 | i18n-ux | landing and joined room remain usable on a 390px mobile viewport without horizontal overflow | 2.7 s |
| 17 | security | wrong password and unknown room codes are rejected with clear errors | 4.8 s |
| 18 | security | host room URL needs a session, and a tampered resume token is rejected | 6.5 s |
| 19 | security | viewers cannot control playback or send offers; cross-origin sockets and REST are blocked | 0.2 s |
| 20 | security | static scan: no display-capture APIs, no upload endpoints, call-only getUserMedia, only captureStream() for host media | 0.06 s |
| 21 | url-errors | rejects invalid URLs, web pages, CORS-restricted media and 404s with clear errors | 3.9 s |
| 22 | url-errors | captures a CORS-enabled direct video URL and streams it live to a remote viewer | 5.3 s |
| 23 | url-errors | follows a redirect to a CORS-enabled direct video and a local file still works afterwards | 2.4 s |

Additional verification executed on 2026-12-26:

| Check | Command | Result |
| --- | --- | --- |
| Electron smoke (source tree) | `& .\node_modules\.bin\electron.cmd . --smoke-test "--smoke-report=test-results\electron-smoke.json"` | exit 0, `ok: true`, origin `app://ayham-cinema`, `nodeExposed: false` |
| Electron smoke (packaged app) | `Start-Process ".\release\win-unpacked\AYHAM CINEMA.exe" -ArgumentList '--smoke-test','--smoke-report=test-results\electron-smoke-packaged.json' -Wait -PassThru` | exit 0, `ok: true`, same assertions |
| Windows packaging | `npm run dist:win` | exit 0; produced `AYHAM-CINEMA-Setup-1.0.0.exe` (122,139,762 bytes) and `AYHAM-CINEMA-Portable-1.0.0.exe` (111,069,575 bytes) |
| Render simulation | `PORT=3999 NODE_ENV=production TRUST_PROXY=1 HOST= npm start`, then `curl` checks | `/api/health` 200 with `Strict-Transport-Security` and CSP `display-capture 'none'; camera 'self'; microphone 'self'`; `/` 200 `text/html`; `/manifest.webmanifest` 200 `application/manifest+json`; Socket.IO handshake same-origin 200, `Origin: https://evil.example` 403 |
| Static grep | `rg -n "getDisplayMedia\|showOpenFilePicker\|desktopCapturer\|chrome\.desktopCapture\|tabCapture\|getPickerSources\|chooseDesktopMedia\|multipart\|multer\|formidable\|busboy" client/src server/src electron scripts` | no matches |
| Static grep (call surface) | `rg -n "getUserMedia\|mediaDevices" client/src` | only `client/src/webrtc/CallManager.ts` |

---

## 2. Test architecture

### 2.1 Playwright configuration (`playwright.config.ts`)

- `testDir: tests/e2e`, `fullyParallel: false`, `workers: 1`, `retries: 0` — deterministic single-worker execution; the `core.spec.ts` journey is a `test.describe.serial` block sharing one host and two viewers.
- Browser: installed Google Chrome via `channel: 'chrome'`, headless, viewport 1440×1000.
- `launchOptions.ignoreDefaultArgs: ['--mute-audio']` — Playwright normally mutes the browser; a muted Chromium produces silence in `captureStream()` and would make the audio assertions meaningless. `args` adds `--autoplay-policy=no-user-gesture-required`, `--no-default-browser-check`, `--disable-gpu` (keeps headless hardware video decode from stalling the host `<video>` in hybrid-GPU laptops when two viewers connect), and the deterministic synthetic media flags `--use-fake-ui-for-media-stream` + `--use-fake-device-for-media-stream` (auto-accept the call permission prompt and provide fake mic/camera; no real hardware is touched). Never add a second `--disable-features` argument: it overrides Playwright's defaults.
- `trace: 'retain-on-failure'`, `screenshot: 'only-on-failure'` → `test-results/artifacts/`.
- Reporters: `list` (stdout), `html` → `playwright-report/`, `json` → `test-results/results.json`.
- Timeouts: test 150 s, expect 25 s, action 20 s, navigation 30 s.
- Two `webServer` entries with `reuseExistingServer: false` (so ports must be free before starting):

| Server | Command | URL | Environment |
| --- | --- | --- | --- |
| App (production build) | `node server/dist/index.js` | `http://127.0.0.1:3210/api/health` | `NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=3210`, `CLIENT_ORIGINS=''`, `STUN_URLS=stun:stun.l.google.com:19302`, TURN empty |
| Media helper | `node scripts/test-helper-server.mjs` | `http://127.0.0.1:4100/health` | `HELPER_HOST=127.0.0.1`, `HELPER_PORT=4100` |

Because the production server serves the built client from `client/dist`, **`client/dist` and `server/dist` must be built before the tests run and must not be rewritten while they run**. `npm run test:e2e` builds first, then runs Playwright. Do not run `npm run dist:win` or `npm run build` concurrently with a test run.

`AYHAM_TEST_PORT` and `AYHAM_HELPER_PORT` override the ports; the base URL and the app's same-origin behavior follow the app port automatically, while tests reference the helper as `http://127.0.0.1:4100` (update the constant in `url-errors.spec.ts` if you move the helper port).

### 2.2 Test fixture (`tests/fixtures/ayham-test.mp4`)

Generated by `npm run fixtures` (`scripts/make-fixture.mjs`, FFmpeg 9.0.2):

- 48 seconds, 640×360, 30 fps `testsrc2` moving test pattern (H.264 Main, yuv420p, ~1200 kbps, GOP 60, `+faststart`), AAC stereo 128 kbps 48 kHz with a steady sine tone overlaid (`sine=frequency=440` at volume 0.35 with short fades).
- Size ≈ 7.85 MB. The 30 s default was extended to 48 s so late-join, reconnect and seek steps always have plenty of remaining runtime.
- The moving pattern + tone allow objective frame checks (luminance mean/std-dev and frame-to-frame difference) and audio checks (RMS, peak, dominant frequency ≈ 440 Hz, inbound RTP energy/packet growth).

### 2.3 Media helper (`scripts/test-helper-server.mjs`)

A small Node HTTP server on `127.0.0.1:4100` that serves the fixture and synthetic failure cases:

| Path | Behaviour |
| --- | --- |
| `/health` | `{ ok: true }` |
| `/video.mp4`, `/video-cors.mp4` | Fixture with `Access-Control-Allow-Origin: *`, `Accept-Ranges`, `Content-Range`, `Range` support; handles `OPTIONS` preflight. |
| `/no-cors.mp4` | Real MP4 served **without** CORS headers (browser blocks capture). |
| `/watch.html`, `/watch` | HTML page (`text/html`), with CORS headers (and CORS on `/watch` redirect targets). |
| `/json-not-video.mp4` | A `.mp4` URL that answers `200 application/json` with a JSON body (masquerading content), CORS enabled. |
| `/redirect-to-video` | 302 (with CORS headers) → `/video.mp4`. |
| `/redirect-to-watch` | 302 (with CORS headers) → `/watch`. |
| `/not-found.mp4` | 404 with CORS headers so the client can diagnose the status. |

### 2.4 Instrumentation in `tests/e2e/helpers.ts`

`newContext(browser)` creates a fresh context and installs best-effort instrumentation with `addInitScript` before any app code runs:

- Wraps `window.RTCPeerConnection` with a constructor shim that keeps every real instance in `window.__ayhamPcs` (no behaviour is changed; `readPcStats` later calls `getStats()` on those real connections).
- Wraps `HTMLMediaElement.prototype.captureStream` to record every returned stream (`window.__ayhamCapturedStreams`) and track `mute`/`unmute`/`ended` events (`window.__ayhamCaptureEvents`) with the element's time, decoded-audio byte count and ready state. It only wraps the call — it never calls `captureStream()` itself, so Chromium's capture binding on the host `<video>` is untouched.
- Records media element events (`play`, `playing`, `waiting`, `seeking`, `seeked`, `pause`, `error`, …) in `window.__ayhamVideoEvents`.

`readPcStats(page)` reads these registries and returns `pcs[]` with `connectionState`, `iceConnectionState`, inbound/outbound/candidate-pair rows and remote-inbound rows, plus `videoEventsTail`, `captureEvents` and `capturedTracks`.

Key helpers:

| Helper | Purpose |
| --- | --- |
| `createRoomViaUi(browser, {hostName, title?, password?})` | Opens the landing page, fills the Create form, returns `{ code, context, page }` once the room is joined. |
| `joinRoomViaUi(browser, code, name, password?)` | Opens `/#/join/CODE`, fills the join form, returns the joined viewer context. |
| `loadFixtureOnHost(page)` | Sets `tests/fixtures/ayham-test.mp4` on `host-file-input` and waits for the host player to become `paused` (source ready). |
| `readPcStats(page)` | Collects every registered RTCPeerConnection's `getStats()` (`inbound`/`outbound`/`pairs`/states), captured tracks and capture events. |
| `readViewerMedia(page)` | Reads the viewer `<video>`: attached MediaStream, live tracks, paused/muted/volume/readyState/videoWidth/videoHeight. |
| `sampleViewerFrame(page, samples?)` | Draws the viewer `<video>` to a canvas repeatedly and returns luminance mean/std-dev, non-black ratio and mean frame-to-frame difference. |
| `measureViewerAudio(page)` | Taps the viewer's attached remote `MediaStream` with `AudioContext.createMediaStreamSource(stream)` → `AnalyserNode` and measures RMS/peak amplitude and dominant frequency over up to 5 s (early exit once a clear tone is measured). Returns `webAudioUsed`, `webAudioError`, `ctxState`, `samples`, `peakRms`, `peakSample`, `dominantHz`, `dominantEnergy` plus element state. |
| `viewerTimeline(page)`, `hostTimeline(page)` | Read logical status/position/stream flags from test ids, and host `<video>` time/paused/duration. |
| `closeQuietly(context)` | Closes a context ignoring errors. |

Exported constants: `ROOT`, `SERVER_URL` (`http://127.0.0.1:3210`), `HELPER_URL` (`http://127.0.0.1:4100`).

---

## 3. Mandatory requirements → tests

| Mandatory scenario | Test | How it is verified |
| --- | --- | --- |
| 1. Local MP4 selected on host | `core.spec.ts` TEST 1 | Fixture chosen through the real file input; host `<video>.src` is a `blob:` URL (no network request for the movie, no bytes sent to server); tracks reported as 1 video + 1 audio; capture stream recorded by instrumentation; `host-tracks` shows "1 video · 1 audio captured". |
| 2. Host play | TEST 2 | Two viewers join by UI; host presses play; host player becomes `playing`; both viewers reach `playing`; their logical positions are within tolerance of the host position and advance together; capture still uses one capture stream. |
| 3. Two remote clients receive real video and audio tracks | TEST 3 | For both viewers: `readPcStats` shows an inbound-rtp video stream with frames decoded/bytes increasing and an inbound-rtp audio stream with packets received increasing; `readViewerMedia` shows a live attached MediaStream with live video and audio tracks. |
| 4. Remote clients see and hear the media inside AYHAM CINEMA | TEST 4 | For both viewers: canvas statistics of the viewer `<video>` (mean luma > 8, std-dev > 8, non-black ratio > 0.5, frame diff > 0.0015); Web Audio analyser on the attached remote stream measures RMS > 0.005, peak > 0.01, dominant frequency between 380 and 500 Hz with dominant energy > 40; inbound RTP `totalAudioEnergy` > 0.0002 and both `packetsReceived` and `totalAudioEnergy` keep growing. |
| 5. Host pause pauses all remote players | TEST 5 | Host clicks pause; host `<video>.paused` true and status `paused`; both viewers go to `paused` / `effective-playing=false`, `overlay-paused` visible, logical positions frozen across two reads (delta ≈ 0), `viewer-enable-playback` absent (no fake "tap to play" state). |
| 6. Host seek synchronizes all remote players | TEST 6 | Host scrubs the progress slider (`setRangeValue` on `host-progress`) to ~12 s; host seeks; viewers' logical positions jump to the new target within tolerance; on resume all statuses are `playing` and positions track the host. |
| 7. Late join during playback | TEST 7 | While the host is playing past the seek point, a third viewer ("Layla") joins with the room password and receives a live stream (`data-stream="attached"`, `playing`); the logical position is inside the current window (between 11.5 s and 25 s, within 2 s of the host's actual position); the attached stream has live video and audio tracks, `videoWidth > 0`, non-black moving frames; the host and viewers see 4 participant rows including Layla; the viewer page has no host controls (`host-play-toggle`, `host-progress`, `host-file-input` absent); leaving via the confirmation modal returns Layla to the landing page and drops the room back to 3 participants. |
| 8. Disconnect / reconnect | TEST 8 | **Viewer reconnect:** viewer A opens Diagnostics and clicks `diag-reconnect` (forces a socket reconnect); the reconnecting banner and `reconnecting` signaling status appear, then hide and return to `live`; the stream re-attaches, playback returns to `playing` within 2.5 s of the host, and inbound video/audio RTP counters (frames decoded, bytes, packets, audio energy) grow again; the host's participant list still shows the viewer exactly once. **Host reconnect:** the host does the same; viewers switch to `data-host-online=false` with `overlay-host-offline` and status `host-offline`; when the host is back, both viewers return to `playing` with fresh growing RTP, logical positions within 2.5 s, and the room shows 3 participant rows (no duplicates). |
| 9. Unsupported / CORS-restricted URL gives a clear error | `url-errors.spec.ts` test 1 | `this is not a url` → `INVALID_URL`; `ftp://…` → `UNSUPPORTED_URL_SCHEME`; `/watch.html`, `/watch`, `/json-not-video.mp4`, `/redirect-to-watch` → `NOT_DIRECT_VIDEO`; `/not-found.mp4` → `SOURCE_LOAD_FAILED`; `/no-cors.mp4` → `CORS_OR_BLOCKED_MEDIA`. For each: the alert card (`source-error`) is visible with a localized, readable message, the raw code appears only inside the collapsible technical detail, host playback stays `idle`, zero tracks are captured, and after "Try another source" the URL form is usable again. |
| 10. No screen capture | `security.spec.ts` test 4 (+ CSP assertions) | Static scan of `client/src`, `server/src`, `electron`, and built `client/dist` `.js`/`.html` forbids `getDisplayMedia`, `desktopCapturer`, `chrome.desktopCapture`, `tabCapture`, `chooseDesktopMedia`, `getPickerSources` everywhere; allows `getUserMedia`/`mediaDevices` only in `client/src/webrtc/CallManager.ts`. Asserts `captureStream` exists in `media.ts`, host uses `pc.addTrack`, viewer uses `pc.ontrack`, `CallManager` requests audio-only on join and camera-only on the camera toggle with `replaceTrack` (no screen sources), server has no `/api/upload` and uses a 32 KB JSON limit, server CSP has `display-capture 'none'`, `camera 'self'`, `microphone 'self'`, Electron CSP has the same and installs permission handlers allowing only `media` audio/video for the trusted app origin. |
| 11. Voice + video calling with a camera toggle | `call.spec.ts` test 1 | Host and viewer join from the Call UI; voice-only (`data-camera-on="false"`, no camera requested, no local preview); audio RTP flows both ways (`readPcStats` audio in/out bytes > 0 on both); the remote audio element is attached, unmuted, playing, with zero video width; viewer then turns the camera on → host's peer tile switches to `data-camera-on="true"`, remote `<video>` reports live `videoWidth/Height > 0`, video RTP out (frames) on the sender and video RTP in on the receiver; host turns camera on too → video in both directions; host turns camera off → viewer's tile reverts to voice-only and audio RTP keeps growing; mute toggles `aria-pressed`/`data-muted`; viewer leaves → host's tiles/videos removed and waiting card shown; host leaves → call inactive on both and roster empty. |
| 12. Permission errors are explicit, never silent | `call.spec.ts` test 2 | An in-page policy hook denies `getUserMedia` with `NotAllowedError`: denied microphone → localized error shown, call stays inactive, no silent fallback; camera denied with an active voice call → localized error shown, call stays active voice-only (`data-camera-on="false"`, no local video) and the requested constraints recorded show audio-only on join and video-only on camera tap in both English and Arabic. |

Additional tests:

- **`url-errors.spec.ts` test 2** — positive direct-URL path: a CORS-enabled direct MP4 URL from the helper loads on the host (`video.src === URL`), is `paused` with 1 video + 1 audio track; a viewer joins; both play; viewer `videoWidth > 0`; inbound RTP video frames/bytes and audio packets grow.
- **`url-errors.spec.ts` test 3** — `/redirect-to-video` follows to the CORS-enabled MP4 and loads; switching to a local file via the source panel then loads as a `blob:` source.
- **`security.spec.ts` test 1** — wrong password on a locked room → `room-fatal` shows "password is incorrect", `data-phase="fatal"`, no session stored; unknown room code → "No room was found…"; host room remains unaffected and English.
- **`security.spec.ts` test 2** — `/#/room/CODE` with no credential redirects to `/#/join/CODE` with `join-code` prefilled and shows the room preview; a viewer session contains a long `resumeToken`; overwriting that token and reloading lands on the join page and the session is cleared.
- **`security.spec.ts` test 3** — HTTP `GET /socket.io/…` with evil origin → 403, same origin → 200; `POST /api/rooms` with evil origin has no `access-control-allow-origin`; a WebSocket handshake with evil origin fails with `connect_error`; a raw Socket.IO viewer can join but `playback:update` → `FORBIDDEN`, `rtc:signal` offer → `FORBIDDEN`, signaling an unknown target → `TARGET_NOT_FOUND`, leave succeeds; host remains `idle`.
- **`security.spec.ts` test 4** — static scan described above.
- **`i18n-ux.spec.ts` tests 1–3** — Arabic toggle sets `lang=ar`/`dir=rtl` with Arabic copy, empty-name and short-password Arabic validation errors, persistence across reload, switching back to English; Arabic room + invalid URL shows Arabic error without the raw code + local file still loads in RTL; 390×844 landing and joined room have no horizontal overflow (`scrollWidth <= innerWidth + 1`) and the create button stays on screen.
- **`call.spec.ts` test 3** — raw `socket.io-client` check against the real server: truthy room members who are not in the call get `NOT_IN_CALL` for `call:signal`/`call:media`; `call:join` returns and broadcasts the roster (metadata only, `cameraOn` flag); an offer is relayed opaquely with `{ fromId, kind, data }`; self-target → `INVALID_TARGET`; bogus kind, missing SDP, missing candidate and non-boolean `cameraOn` → `INVALID_INPUT`; `call:media { cameraOn: true }` updates the roster; a dropped socket is removed from the roster immediately and the remaining host keeps their camera state; `call:leave` succeeds and the room can close cleanly.
- **`call.spec.ts` test 4** — 390×844 mobile viewport: the bottom app tab bar (`room-mobile-nav`) is visible with Watch/People/Chat/Call items (`nav-watch`, `nav-people`, `nav-chat`, `nav-call`); tapping `nav-call` opens the Call tab, joining as host works, no horizontal overflow (`scrollWidth <= innerWidth + 1`), the mute/camera/leave controls stay inside the 390 px width and the bottom bar stays inside the 844 px height; leaving and tapping `nav-watch` returns to the host player.
- **`core.spec.ts` EXTRA** — chat round-trip between host and viewer (message visible to both); host leaves → viewers see `room-closed` with a localized "host closed" reason; Arabic toggle in the room flips `dir=rtl` and the copy.

---

## 4. How the hard parts are actually verified

### 4.1 Real remote media, not loopback UI state

- The viewer `<video>` is a live WebRTC receiver. Frames are sampled by drawing `video` onto a canvas (`sampleViewerFrame`), so a black, frozen or missing picture fails.
- Audio is verified three ways: the element state (not muted, volume > 0, playing), Web Audio on the **exact MediaStream attached to the viewer element** (RMS/peak energy and 440 Hz dominant frequency), and `getStats()` inbound RTP counters (`packetsReceived`, `totalAudioEnergy` strictly growing). An empty track or fake stream fails at least two of these.
- `readPcStats` is collected from the **viewer's** RTCPeerConnections, not the host's, confirming media actually traversed the peer connection.

### 4.2 Logical timeline vs. live stream

Remote `video.currentTime` is meaningless for a live capture, so tests never compare it with the host's position. They compare `viewer-player[data-position]` (the logical timeline computed by the app from playback state + clock offset) against the host's actual `video.currentTime` within explicit tolerances, and read the same value twice to prove it is frozen during pause.

### 4.3 Stability lessons baked into the suite

| Symptom observed during development | Root cause | Fix now in the repo |
| --- | --- | --- |
| Host picture froze / audio stopped after a second `captureStream()` call in a test probe | Calling `captureStream()` again on the same `<video>` re-binds its capture | Tests never call `captureStream()`/`track.stop()` on the host element; instrumentation only records calls. |
| Host video froze (readyState 4→2, `waiting`) after two viewers were connected before host play, with RTP audio counters frozen | Headless Chrome on a hybrid-GPU laptop: hardware video decode stalled the host's local `<video>` (the capture source). Reproduced on the pre-change bundle too, so not an app regression; solo and single-viewer runs were unaffected | Playwright launches with `--disable-gpu`; host + 2 viewers then plays continuously. Do not remove the flag when running the full suite on hybrid-GPU machines. |
| Host frames stalled when a viewer joined | Heavy decorative CSS (animated aurora + backdrop blur) saturated the compositor and starved the host `<video>` | `RoomPage` sets `data-fx="lite"` while joined; lite CSS freezes animations, removes backdrop filters and hides `.app-bg`. Debug run: host frames 26 → 288 over 9.4 s, 5 dropped, no stall. |
| Viewer audio probe intermittently measured silence | Audio startup can lag in headless Chrome (device init / first RTP packets) | `measureViewerAudio` now samples up to 5 s with an early exit once the tone is clearly measured (≥ 4 samples and RMS > 0.02); it passed consistently afterwards. |
| Plain-HTTP URL tests failed on redirects with `ERR_SSL_PROTOCOL_ERROR` | Helmet's default `upgrade-insecure-requests` made Chromium rewrite HTTP redirect targets to HTTPS inside the local test page | Server CSP no longer sends `upgrade-insecure-requests` (mixed content on HTTPS is still blocked by the browser). |
| Mobile room overflowed by 133 px | Component classes (`.chip`, `.btn`) were unlayered and overrode Tailwind utilities such as `hidden md:inline-flex` | Component classes moved into `@layer components`; utilities can now override them, the header fits 390 px. |
| `/#/room/CODE` stayed on "Preparing your room" instead of redirecting to join | A redirect fired by a child effect before `useRoute` had subscribed to `hashchange` was lost | `useRoute` re-reads the hash when it subscribes. |

### 4.4 What the tests deliberately do not claim

- They run on a single Windows machine with headless Chrome; real-world NAT traversal (including TURN relay) is not exercised because no TURN server is configured in the test environment.
- Call tests use Chromium's synthetic audio/camera devices (`--use-fake-device-for-media-stream`), so they prove the RTP, signaling, UI, permission-error and roster flows — not a physical microphone/camera or the OS permission dialog. The Electron smoke test proves the shell loads and exposes no Node APIs, not the interactive permission prompt.
- Network loss/jitter is not emulated; only the adaptive code path is exercised in its normal state (the unit-level thresholds are not individually asserted).
- Audio is verified by signal analysis and RTP counters, not by a human listening to speakers.
- The Windows installer UI (NSIS wizard) and the portable EXE launch flow beyond the smoke test are not automated.

---

## 5. Reproducing the checks

Prerequisites: Node.js 20+ (24.20 tested), npm, Google Chrome installed (Playwright launches the installed channel, so no browser download is required), free TCP ports 3210 and 4100. FFmpeg is only needed to regenerate the fixture.

```powershell
# one-shot: build client + server, then run all 23 tests
npm run test:e2e

# if the build is current
npm run test:e2e:only

# individual specs
npx playwright test tests/e2e/call.spec.ts
npx playwright test tests/e2e/core.spec.ts
npx playwright test tests/e2e/url-errors.spec.ts
npx playwright test tests/e2e/security.spec.ts
npx playwright test tests/e2e/i18n-ux.spec.ts

# watch it run (needs an interactive desktop)
npx playwright test --headed tests/e2e/core.spec.ts

# inspect the last report
npx playwright show-report
```

Useful environment variables: `AYHAM_TEST_PORT` (app port, default 3210), `AYHAM_HELPER_PORT` (helper port, default 4100; update `HELPER` in `url-errors.spec.ts` if changed). `FIXTURE_SECONDS=48` reproduces the current fixture.

Troubleshooting:

- **Port already in use** — the config uses `reuseExistingServer: false`; stop anything listening on 3210/4100 first (`Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 3210,4100`).
- **Tests fail with stale UI** — run `npm run build` first; `test:e2e:only` does not rebuild.
- **`core.spec.ts` fails at TEST 4 with an audio timeout** — the probe now waits up to 5 s per viewer; if the machine is extremely loaded, check `test-results/artifacts/.../test-failed-*.png` and the `audio` JSON printed in the assertion message.
- **`call.spec.ts` fails with a permission error from the browser itself** — the launch args must include `--use-fake-ui-for-media-stream` and `--use-fake-device-for-media-stream` (already in `playwright.config.ts`).
- **Host video stalls in `core.spec.ts` TEST 2/3 only when two viewers are connected** — headless hardware video decode on hybrid-GPU laptops; `--disable-gpu` is set in `playwright.config.ts` for this reason. Keep it.
- **Flaky networking** — a full run normally takes about 1.5 minutes; timeouts are generous (150 s per test).
- Failure artifacts (screenshots, error context, trace zips) land in `test-results/artifacts/`; open a trace with `npx playwright show-trace <path\to\trace.zip>`.

---

## 6. Electron smoke test

`electron/main.cjs` accepts `--smoke-test` and `--smoke-report=<path>`. It loads the app offline, waits for `did-finish-load`, then evaluates in the renderer: `location.href`, `location.origin`, presence of `#root` and the create form/button, brand visibility, `window.ayhamDesktop` metadata, and that `require` / `process` are not exposed. It writes the JSON report and exits with code 0 on success.

```powershell
# source tree (needs client/dist — run npm run build or npm run electron:start first)
& .\node_modules\.bin\electron.cmd . --smoke-test "--smoke-report=test-results\electron-smoke.json"

# packaged unpacked build
Start-Process -FilePath ".\release\win-unpacked\AYHAM CINEMA.exe" `
  -ArgumentList '--smoke-test','--smoke-report=test-results\electron-smoke-packaged.json' -Wait -PassThru

# or directly (PowerShell returns immediately for GUI executables; the report is still written)
& ".\release\win-unpacked\AYHAM CINEMA.exe" --smoke-test "--smoke-report=test-results\electron-smoke-packaged.json"
```

Expected report (both runs on 2026-12-26, exit code 0):

```json
{
  "ok": true,
  "href": "app://ayham-cinema/index.html",
  "origin": "app://ayham-cinema",
  "hasRoot": true,
  "hasCreateForm": true,
  "hasCreateButton": true,
  "brandVisible": true,
  "desktop": { "isDesktop": true, "appVersion": "1.0.0", "platform": "win32" },
  "nodeExposed": false,
  "version": "1.0.0"
}
```

The `textPreview` field shows the landing page's "signaling server unreachable" banner — expected, because no server is running on `localhost:3001` during the smoke test.

---

## 7. Static checks (manual reproduction)

```powershell
# Screen/display capture, pickers, desktop capture or upload libraries anywhere in app code: expect NO matches
rg -n "getDisplayMedia|showOpenFilePicker|desktopCapturer|chrome\.desktopCapture|getPickerSources|chooseDesktopMedia|tabCapture|multipart|multer|formidable|busboy" client/src server/src electron scripts

# getUserMedia / mediaDevices appear ONLY in the call module (plus test mocks)
rg -n "getUserMedia|mediaDevices" client/src server/src electron scripts

# The only capture call sites are captureStream() in client/src/lib/media.ts and the call module
rg -n "captureStream" client/src server/src electron

# Media plumbing
rg -n "addTrack|addTransceiver|replaceTrack" client/src/webrtc
rg -n "ontrack" client/src/webrtc/ViewerPeerManager.ts client/src/webrtc/CallManager.ts
```

At the time of writing the first command returns no matches and the second returns only `client/src/webrtc/CallManager.ts`. `captureStream` appears in `client/src/lib/media.ts` (the single movie-capture call site), in guard messages in `HostStudio.tsx`, in the capability list in `DiagnosticsPanel.tsx`, and in translation strings; `HostPeerManager.ts` uses `pc.addTrack(track, stream)` and `ViewerPeerManager.ts` uses `pc.ontrack` with `stream.addTrack(event.track)`. `CallManager.ts` uses `getUserMedia`, `pc.addTrack` for audio, `pc.addTransceiver('video', { direction: 'sendrecv' })` and `sender.replaceTrack(...)` for the camera switch. The same guarantees are enforced programmatically by `security.spec.ts` test 4, which also scans the minified bundle in `client/dist` and `electron/main.cjs`.

Additional security checks worth repeating by hand after changes:

```powershell
# Cross-origin socket handshake should be rejected (403), same-origin accepted (200)
curl.exe -i -H "Origin: https://evil.example" "http://127.0.0.1:3001/socket.io/?EIO=4&transport=polling"
curl.exe -i -H "Origin: http://127.0.0.1:3001" "http://127.0.0.1:3001/socket.io/?EIO=4&transport=polling"

# API CORS should not echo an untrusted origin
curl.exe -i -X POST -H "Origin: https://evil.example" -H "Content-Type: application/json" -d "{\"displayName\":\"x\"}" http://127.0.0.1:3001/api/rooms
```

---

## 8. Manual end-to-end checklist (two devices)

These steps cover what automated tests cannot on one machine:

1. On the host machine run `npm run build && npm start`, open `http://localhost:3001` in Chrome, create a room with a password, load a local MP4, press Play.
2. On a second device on the same LAN open `http://<host-LAN-IP>:3001` (make sure Windows Firewall allows TCP 3001, and add that LAN origin to `CLIENT_ORIGINS` if it differs from the `Host` you open — same-origin access via the LAN IP works without extra config). Join with the code and password.
3. Confirm on the second device that picture and sound are visible/audible inside the page, that pressing Pause on the host freezes the remote player, that scrubbing jumps the remote player to the same scene, and that the volume/mute controls affect the remote audio.
4. Reload the viewer tab — it should resume the same participant seat without re-entering the password and regain media.
5. Turn off Wi-Fi on the viewer for ~10 s and turn it back on — the "reconnecting" state should recover to live playback; the participant row returns to online.
6. Drop the host's network briefly — viewers should show "The host disconnected", then resume automatically when the host reconnects within the grace period (2 minutes by default).
7. Click Leave on the host and confirm the viewer sees the room-closed screen with the host-closed reason.
8. Repeat with the Windows desktop app: install `AYHAM-CINEMA-Setup-1.0.0.exe` (accept the SmartScreen prompt for the unsigned build), run it, point Settings at `http://<host-LAN-IP>:3001` (or your HTTPS deployment), create a room from the desktop app and join from a browser.
9. For an internet test, deploy the server behind HTTPS/WSS with TURN configured (see [DEPLOYMENT.md](DEPLOYMENT.md)), then repeat steps 1–7 across two different networks (for example home broadband and a mobile hotspot — the hotspot side usually needs TURN).
10. **Call test (two devices with mic/camera):** open the Call tab on both devices, press Join call on each (allow the microphone prompt), confirm the other appears in the roster with a "voice" chip, and confirm both can hear each other. On one device press the camera button, allow the camera prompt, confirm the local preview and the remote peer tile show live video and the roster chip switches to "camera"; press it again and confirm video stops while voice continues. Test mute (other side hears silence), Leave (other side sees the participant drop from the roster) and closing the room during a call (call ends with a notice). Repeat once with the camera permission blocked to confirm the localized error appears while the voice call stays alive, and once with the microphone blocked to confirm the join is refused with a message. On an HTTPS Render deployment the browser prompts should appear normally because the page is a secure context.

---

## 9. Test file ownership

| File | Type | Notes |
| --- | --- | --- |
| `tests/e2e/core.spec.ts` | serial journey, 9 tests | Single host + two viewers, plus late joiner. Do not insert unrelated tests inside the serial block. It leaves the last viewer language set to Arabic in EXTRA; other specs create fresh contexts, so they are unaffected. |
| `tests/e2e/url-errors.spec.ts` | serial, 3 tests | Depends on the helper server (`HELPER` constant = `http://127.0.0.1:4100`). |
| `tests/e2e/security.spec.ts` | serial, 4 tests | Uses `socket.io-client` (already a client dependency) for raw-socket authorization checks and Node `fs` for the static scan. Reads `client/dist`, so run it only after a build. |
| `tests/e2e/call.spec.ts` | serial, 4 tests | In-room voice/video call E2E with real RTP stats, permission-denial scenarios (in-page `getUserMedia` policy mock), raw-socket server enforcement of `call:*`, and the 390 px mobile tab bar → Call tab flow. |
| `tests/e2e/i18n-ux.spec.ts` | serial, 3 tests | Arabic RTL, Arabic errors, 390 px layout. |
| `tests/e2e/helpers.ts` | shared helpers | Instrumentation, UI drivers, media probes. |
