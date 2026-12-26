import { expect, test, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import {
  SERVER_URL,
  closeQuietly,
  createRoomViaUi,
  joinRoomViaUi,
  newContext,
  readPcStats,
  type CoreRoom,
  type ViewerSession,
} from './helpers';

/* ------------------------------ socket helpers ----------------------------- */

function connectSocket(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, { transports: ['websocket'], reconnection: false, timeout: 6000 });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('socket connection timed out'));
    }, 8000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      socket.close();
      reject(error);
    });
  });
}

function emitAck<T = any>(socket: Socket, event: string, payload?: unknown, timeoutMs = 6000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack timeout for ${event}`)), timeoutMs);
    const callback = (response: T) => {
      clearTimeout(timer);
      resolve(response);
    };
    if (payload === undefined) socket.emit(event, callback);
    else socket.emit(event, payload, callback);
  });
}

function nextEvent<T = any>(socket: Socket, event: string, timeoutMs = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    let handler: ((payload: T) => void) | null = null;
    const timer = setTimeout(() => {
      if (handler) socket.off(event, handler);
      reject(new Error(`timeout waiting for ${event}`));
    }, timeoutMs);
    handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

/* -------------------------------- call probes ------------------------------ */

interface CallStatsSummary {
  audioIn: number;
  audioOut: number;
  audioPacketsIn: number;
  audioPacketsOut: number;
  videoIn: number;
  videoOut: number;
  videoFramesIn: number;
  videoFramesOut: number;
  connectedPcs: number;
}

/** Sums genuine RTP statistics from all live RTCPeerConnections on the page. */
async function callStats(page: Page): Promise<CallStatsSummary> {
  const raw = await readPcStats(page);
  const summary: CallStatsSummary = {
    audioIn: 0,
    audioOut: 0,
    audioPacketsIn: 0,
    audioPacketsOut: 0,
    videoIn: 0,
    videoOut: 0,
    videoFramesIn: 0,
    videoFramesOut: 0,
    connectedPcs: 0,
  };
  for (const pc of raw.pcs as Array<Record<string, any>>) {
    if (pc.connectionState === 'connected') summary.connectedPcs += 1;
    for (const stat of (pc.inbound as Array<Record<string, any>>) ?? []) {
      if (stat.kind === 'audio') {
        summary.audioIn += Number(stat.bytesReceived ?? 0);
        summary.audioPacketsIn += Number(stat.packetsReceived ?? 0);
      } else if (stat.kind === 'video') {
        summary.videoIn += Number(stat.bytesReceived ?? 0);
        summary.videoFramesIn += Number(stat.framesDecoded ?? 0);
      }
    }
    for (const stat of (pc.outbound as Array<Record<string, any>>) ?? []) {
      if (stat.kind === 'audio') {
        summary.audioOut += Number(stat.bytesSent ?? 0);
        summary.audioPacketsOut += Number(stat.packetsSent ?? 0);
      } else if (stat.kind === 'video') {
        summary.videoOut += Number(stat.bytesSent ?? 0);
        summary.videoFramesOut += Number(stat.framesEncoded ?? 0);
      }
    }
  }
  return summary;
}

/** Reads the real remote call <video> element (audio-only or audio+video MediaStream). */
async function readPeerVideo(page: Page) {
  return page.getByTestId('call-peer-video').first().evaluate(async (video: HTMLVideoElement) => {
    const stream = video.srcObject instanceof MediaStream ? video.srcObject : null;
    const tracks = stream
      ? stream.getTracks().map((track) => ({
          kind: track.kind,
          readyState: track.readyState,
          muted: track.muted,
          enabled: track.enabled,
        }))
      : [];
    let meanLuma = 0;
    let frameDiff = 0;
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      const w = 96;
      const h = 54;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const grab = () => {
          ctx.drawImage(video, 0, 0, w, h);
          return ctx.getImageData(0, 0, w, h).data;
        };
        const first = grab();
        await new Promise((resolve) => setTimeout(resolve, 500));
        const second = grab();
        let sum = 0;
        let delta = 0;
        const count = w * h;
        for (let i = 0; i < second.length; i += 4) {
          sum += 0.2126 * second[i] + 0.7152 * second[i + 1] + 0.0722 * second[i + 2];
          const a = 0.2126 * first[i] + 0.7152 * first[i + 1] + 0.0722 * first[i + 2];
          const b = 0.2126 * second[i] + 0.7152 * second[i + 1] + 0.0722 * second[i + 2];
          delta += Math.abs(b - a);
        }
        meanLuma = Math.round((sum / count) * 100) / 100;
        frameDiff = Math.round((delta / count) * 1000) / 1000;
      }
    }
    const media = video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number; webkitVideoDecodedByteCount?: number };
    return {
      hasStream: Boolean(stream),
      tracks,
      audioTracks: tracks.filter((track) => track.kind === 'audio').length,
      videoTracks: tracks.filter((track) => track.kind === 'video').length,
      paused: video.paused,
      muted: video.muted,
      volume: video.volume,
      readyState: video.readyState,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      currentTime: video.currentTime,
      audioDecoded: Number(media.webkitAudioDecodedByteCount ?? -1),
      videoDecoded: Number(media.webkitVideoDecodedByteCount ?? -1),
      meanLuma,
      frameDiff,
    };
  });
}

const PASSWORD = 'cinema-pass-1';

test.describe.serial('AYHAM CINEMA — in-room voice & video calls', () => {
  let host: CoreRoom;
  let viewer: ViewerSession;

  test.beforeAll(async ({ browser }) => {
    host = await createRoomViaUi(browser, { hostName: 'Ayham', title: 'Call Night', password: PASSWORD });
    await host.context.grantPermissions(['camera', 'microphone'], { origin: SERVER_URL });
    viewer = await joinRoomViaUi(browser, host.code, 'Maya', PASSWORD);
    await viewer.context.grantPermissions(['camera', 'microphone'], { origin: SERVER_URL });
  });

  test.afterAll(async () => {
    await closeQuietly(viewer?.context);
    await closeQuietly(host?.context);
  });

  test('voice-first call: real audio RTP both ways, camera on/off switches to video and back, mute and leave work', async () => {
    const hp = host.page;
    const vp = viewer.page;
    const panel = (page: Page) => page.getByTestId('call-panel');

    // Host opens the Call tab from the header shortcut.
    await hp.getByTestId('header-call').click();
    await expect(hp.getByTestId('call-join')).toBeVisible();
    await expect(panel(hp)).toHaveAttribute('data-active', 'false');

    // Viewer opens the Call tab in the sidebar.
    await vp.getByTestId('tab-call').click();
    await expect(vp.getByTestId('call-join')).toBeVisible();
    await expect(vp.getByTestId('call-roster-empty')).toBeVisible();

    // --- Host joins the voice call: microphone only, camera stays off. ---
    await hp.getByTestId('call-join').click();
    await expect(panel(hp)).toHaveAttribute('data-active', 'true', { timeout: 20_000 });
    await expect(panel(hp)).toHaveAttribute('data-camera-on', 'false');
    await expect(panel(hp)).toHaveAttribute('data-muted', 'false');
    await expect(hp.getByTestId('call-local-video')).toHaveCount(0);
    await expect(hp.getByTestId('call-self-tile')).toHaveAttribute('data-camera-on', 'false');
    await expect(hp.getByTestId('call-status')).toContainText('In call');
    await expect(hp.getByTestId('call-waiting')).toBeVisible();

    // Viewer sees the live roster before joining (metadata only, camera off).
    await expect(panel(vp)).toHaveAttribute('data-members', '1', { timeout: 15_000 });
    await expect(vp.getByTestId('call-roster-row')).toHaveCount(1);
    await expect(vp.getByTestId('call-roster-row').first()).toContainText('Ayham');
    await expect(vp.getByTestId('call-roster-row').first()).toHaveAttribute('data-camera-on', 'false');

    // --- Viewer joins the voice call. ---
    await vp.getByTestId('call-join').click();
    await expect(panel(vp)).toHaveAttribute('data-active', 'true', { timeout: 20_000 });
    await expect(panel(vp)).toHaveAttribute('data-camera-on', 'false');
    await expect(panel(hp)).toHaveAttribute('data-members', '2', { timeout: 20_000 });
    await expect(panel(vp)).toHaveAttribute('data-members', '2', { timeout: 20_000 });
    await expect(hp.getByTestId('call-peer-tile')).toHaveCount(1);
    await expect(vp.getByTestId('call-peer-tile')).toHaveCount(1);

    // Mesh peer connections establish in both directions.
    await expect(hp.getByTestId('call-peer-tile').first()).toHaveAttribute('data-state', 'connected', { timeout: 30_000 });
    await expect(vp.getByTestId('call-peer-tile').first()).toHaveAttribute('data-state', 'connected', { timeout: 30_000 });

    // Real audio RTP flows in both directions over the call peer connections.
    await expect
      .poll(async () => (await callStats(hp)).audioIn, { timeout: 30_000, message: 'host receives call audio RTP' })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(hp)).audioOut, { timeout: 30_000, message: 'host sends call audio RTP' })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(vp)).audioIn, { timeout: 30_000, message: 'viewer receives call audio RTP' })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(vp)).audioOut, { timeout: 30_000, message: 'viewer sends call audio RTP' })
      .toBeGreaterThan(0);

    // Remote audio is attached to the peer media element, unmuted and playing, with no video yet.
    await expect.poll(async () => (await readPeerVideo(hp)).paused, { timeout: 15_000 }).toBe(false);
    const voiceOnly = await readPeerVideo(hp);
    expect(voiceOnly.hasStream).toBe(true);
    expect(voiceOnly.audioTracks).toBeGreaterThanOrEqual(1);
    expect(voiceOnly.videoWidth).toBe(0);
    expect(voiceOnly.muted).toBe(false);
    expect(voiceOnly.volume).toBe(1);

    // --- Viewer turns the camera on: video flows from viewer (answerer/offerer) to host. ---
    await vp.getByTestId('call-camera').click();
    await expect(vp.getByTestId('call-camera')).toHaveAttribute('data-camera-on', 'true', { timeout: 20_000 });
    await expect(vp.getByTestId('call-self-tile')).toHaveAttribute('data-camera-on', 'true', { timeout: 20_000 });
    await expect(vp.getByTestId('call-local-video')).toBeVisible();
    await expect
      .poll(async () => vp.getByTestId('call-local-video').evaluate((video: HTMLVideoElement) => video.videoWidth), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);

    await expect(hp.getByTestId('call-peer-tile').first()).toHaveAttribute('data-camera-on', 'true', { timeout: 15_000 });
    await expect(hp.getByTestId('call-peer-video').first()).toBeVisible();
    await expect.poll(async () => (await readPeerVideo(hp)).videoWidth, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(vp)).videoOut, { timeout: 20_000, message: 'viewer sends camera RTP' })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(vp)).videoFramesOut, { timeout: 20_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(hp)).videoIn, { timeout: 20_000, message: 'host receives camera RTP' })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(hp)).videoFramesIn, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const hostSeesViewer = await readPeerVideo(hp);
    expect(hostSeesViewer.videoWidth).toBeGreaterThan(0);
    expect(hostSeesViewer.videoHeight).toBeGreaterThan(0);
    expect(hostSeesViewer.tracks.some((track) => track.kind === 'audio' && track.readyState === 'live')).toBe(true);
    // Host's own camera is still off — video only travels from the viewer.
    await expect(hp.getByTestId('call-self-tile')).toHaveAttribute('data-camera-on', 'false');
    await expect(hp.getByTestId('call-local-video')).toHaveCount(0);

    // --- Host turns the camera on too: video now flows in both directions. ---
    await hp.getByTestId('call-camera').click();
    await expect(hp.getByTestId('call-camera')).toHaveAttribute('data-camera-on', 'true', { timeout: 20_000 });
    await expect(hp.getByTestId('call-self-tile')).toHaveAttribute('data-camera-on', 'true', { timeout: 20_000 });
    await expect
      .poll(async () => hp.getByTestId('call-local-video').evaluate((video: HTMLVideoElement) => video.videoWidth), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    await expect(vp.getByTestId('call-peer-tile').first()).toHaveAttribute('data-camera-on', 'true', { timeout: 15_000 });
    await expect.poll(async () => (await readPeerVideo(vp)).videoWidth, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(vp)).videoIn, { timeout: 20_000, message: 'viewer receives host camera RTP' })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await callStats(vp)).videoFramesIn, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const viewerSeesHost = await readPeerVideo(vp);
    expect(viewerSeesHost.videoWidth).toBeGreaterThan(0);
    expect(viewerSeesHost.videoHeight).toBeGreaterThan(0);

    // --- Host turns the camera off: viewer tiles revert to voice-only, audio keeps flowing. ---
    const viewerAudioBefore = (await callStats(vp)).audioIn;
    await hp.getByTestId('call-camera').click();
    await expect(hp.getByTestId('call-camera')).toHaveAttribute('data-camera-on', 'false', { timeout: 15_000 });
    await expect(hp.getByTestId('call-self-tile')).toHaveAttribute('data-camera-on', 'false', { timeout: 15_000 });
    await expect(hp.getByTestId('call-local-video')).toHaveCount(0);
    await expect(vp.getByTestId('call-peer-tile').first()).toHaveAttribute('data-camera-on', 'false', { timeout: 15_000 });
    // The peer video element stays attached (it still plays remote audio) but the video is hidden.
    expect(await vp.getByTestId('call-peer-video').first().getAttribute('class')).toContain('opacity-0');
    await expect(vp.getByTestId('call-peer-tile').first()).toHaveAttribute('data-state', 'connected');
    await expect
      .poll(async () => (await callStats(vp)).audioIn, { timeout: 15_000, message: 'voice keeps flowing after camera off' })
      .toBeGreaterThan(viewerAudioBefore);

    // --- Mute toggles the local microphone track. ---
    await vp.getByTestId('call-mute').click();
    await expect(vp.getByTestId('call-mute')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(vp)).toHaveAttribute('data-muted', 'true');
    await expect(vp.getByTestId('call-self-tile')).toHaveAttribute('data-muted', 'true');
    await vp.getByTestId('call-mute').click();
    await expect(vp.getByTestId('call-mute')).toHaveAttribute('aria-pressed', 'false');
    await expect(panel(vp)).toHaveAttribute('data-muted', 'false');

    // --- Viewer leaves the call: host's peer tile and remote media are removed. ---
    await vp.getByTestId('call-leave').click();
    await expect(panel(vp)).toHaveAttribute('data-active', 'false', { timeout: 15_000 });
    await expect(vp.getByTestId('call-join')).toBeVisible();
    await expect(panel(hp)).toHaveAttribute('data-members', '1', { timeout: 15_000 });
    await expect(hp.getByTestId('call-peer-tile')).toHaveCount(0);
    await expect(hp.getByTestId('call-peer-video')).toHaveCount(0);
    await expect(panel(hp)).toHaveAttribute('data-active', 'true');
    await expect(hp.getByTestId('call-waiting')).toBeVisible();
    await expect(panel(hp)).toHaveAttribute('data-camera-on', 'false');

    // --- Host leaves too: call ends cleanly and the roster empties everywhere. ---
    await hp.getByTestId('call-leave').click();
    await expect(panel(hp)).toHaveAttribute('data-active', 'false', { timeout: 15_000 });
    await expect(hp.getByTestId('call-join')).toBeVisible();
    await expect(panel(vp)).toHaveAttribute('data-members', '0', { timeout: 15_000 });
    await expect(vp.getByTestId('call-roster-empty')).toBeVisible();
    await expect(vp.getByTestId('call-join')).toBeEnabled();
  });

  test('denied microphone/camera shows localized errors, never silently falls back, and a denied camera keeps the voice call alive', async ({
    browser,
  }) => {
    const context = await newContext(browser);
    // Test-only policy hook: intercept getUserMedia before the app loads to simulate a user
    // who denied permissions, and record exactly which constraints the app requested.
    await context.addInitScript(() => {
      type GumCall = { audio: unknown; video: unknown };
      const policy = { allowAudio: false, allowVideo: false, calls: [] as GumCall[] };
      (window as unknown as { __ayhamGum: typeof policy }).__ayhamGum = policy;
      const mediaDevices = navigator.mediaDevices;
      if (mediaDevices && typeof mediaDevices.getUserMedia === 'function') {
        const original = mediaDevices.getUserMedia.bind(mediaDevices);
        mediaDevices.getUserMedia = (constraints?: MediaStreamConstraints) => {
          const wantsAudio = Boolean(constraints?.audio);
          const wantsVideo = Boolean(constraints?.video);
          policy.calls.push({ audio: constraints?.audio ?? null, video: constraints?.video ?? null });
          const denied = (wantsAudio && !policy.allowAudio) || (wantsVideo && !policy.allowVideo);
          if (denied) {
            return Promise.reject(Object.assign(new Error('Permission denied by test policy'), { name: 'NotAllowedError' }));
          }
          return original(constraints);
        };
      }
    });
    const page = await context.newPage();
    const readPolicy = () =>
      page.evaluate(() => {
        const policy = (window as unknown as { __ayhamGum: { allowAudio: boolean; allowVideo: boolean; calls: Array<{ audio: unknown; video: unknown }> } }).__ayhamGum;
        return { allowAudio: policy.allowAudio, allowVideo: policy.allowVideo, calls: policy.calls };
      });

    try {
      await page.goto('/#/');
      await page.getByTestId('create-name').fill('Permission Host');
      await page.getByTestId('create-title').fill('Permission Test');
      await page.getByTestId('create-password').fill(PASSWORD);
      await page.getByTestId('create-submit').click();
      await expect(page.getByTestId('room-page')).toHaveAttribute('data-phase', 'joined', { timeout: 30_000 });

      await page.getByTestId('header-call').click();
      await expect(page.getByTestId('call-join')).toBeVisible();

      // 1) Microphone denied -> explicit English error, no call joins, no silent fallback.
      await page.getByTestId('call-join').click();
      await expect(page.getByTestId('call-error')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('call-error')).toHaveAttribute('data-error-code', 'CALL_MIC_PERMISSION_DENIED');
      await expect(page.getByTestId('call-error')).toContainText('Microphone access was blocked');
      await expect(page.getByTestId('call-error')).not.toContainText('CALL_MIC_PERMISSION_DENIED');
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-active', 'false');
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-members', '0');
      await expect(page.getByTestId('call-join')).toBeEnabled();
      const firstTry = await readPolicy();
      expect(firstTry.calls).toHaveLength(1);
      expect(firstTry.calls[0].audio).toBeTruthy();
      expect(firstTry.calls[0].video).toBe(false);

      // The same error is localized in Arabic (RTL copy, not the raw code).
      await page.getByTestId('lang-ar').click();
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.getByTestId('call-error')).toContainText('تم حظر الوصول إلى الميكروفون');
      await expect(page.getByTestId('call-error')).toHaveAttribute('data-error-code', 'CALL_MIC_PERMISSION_DENIED');
      await expect(page.getByTestId('call-join')).toContainText('انضم إلى المكالمة الصوتية');
      await page.getByTestId('lang-en').click();
      await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

      // 2) Microphone allowed -> voice call joins with audio-only constraints.
      await page.evaluate(() => {
        (window as unknown as { __ayhamGum: { allowAudio: boolean } }).__ayhamGum.allowAudio = true;
      });
      await page.getByTestId('call-join').click();
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-active', 'true', { timeout: 20_000 });
      await expect(page.getByTestId('call-error')).toHaveCount(0);
      const joinedTry = await readPolicy();
      expect(joinedTry.calls).toHaveLength(2);
      expect(joinedTry.calls[1].audio).toBeTruthy();
      expect(joinedTry.calls[1].video).toBe(false);

      // 3) Camera denied -> clear error, call stays active voice-only, no local preview appears.
      await page.getByTestId('call-camera').click();
      await expect(page.getByTestId('call-error')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('call-error')).toHaveAttribute('data-error-code', 'CALL_CAMERA_PERMISSION_DENIED');
      await expect(page.getByTestId('call-error')).toContainText('Camera access was blocked');
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-active', 'true');
      await expect(page.getByTestId('call-camera')).toHaveAttribute('data-camera-on', 'false');
      await expect(page.getByTestId('call-self-tile')).toHaveAttribute('data-camera-on', 'false');
      await expect(page.getByTestId('call-local-video')).toHaveCount(0);
      const cameraTry = await readPolicy();
      expect(cameraTry.calls).toHaveLength(3);
      expect(cameraTry.calls[2].audio).toBe(false);
      expect(cameraTry.calls[2].video).toBeTruthy();
      // The camera request never asked for audio, and the microphone request never asked for video.

      // Arabic camera error while the voice call remains active, then leave cleanly.
      await page.getByTestId('lang-ar').click();
      await expect(page.getByTestId('call-error')).toContainText('تم حظر الوصول إلى الكاميرا');
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-active', 'true');
      await page.getByTestId('call-leave').click();
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-active', 'false');
      await expect(page.getByTestId('call-join')).toBeVisible();
    } finally {
      await closeQuietly(context);
    }
  });

  test('server enforces call membership, validation, roster broadcasts and cleanup on disconnect', async ({ request }) => {
    const createdResponse = await request.post(`${SERVER_URL}/api/rooms`, {
      data: { displayName: 'RawHost', title: 'Raw Call Room', password: PASSWORD },
    });
    expect(createdResponse.status()).toBe(201);
    const created = ((await createdResponse.json()) as { data: { room: { code: string }; host: { participantId: string; resumeToken: string } } }).data;
    const hostId = created.host.participantId;

    const host = await connectSocket();
    const viewer = await connectSocket();
    try {
      const hostJoin = await emitAck(host, 'room:join', {
        roomCode: created.room.code,
        displayName: 'RawHost',
        resumeToken: created.host.resumeToken,
      });
      expect(hostJoin.ok).toBe(true);
      const viewerJoin = await emitAck(viewer, 'room:join', {
        roomCode: created.room.code,
        displayName: 'RawViewer',
        password: PASSWORD,
      });
      expect(viewerJoin.ok).toBe(true);
      const viewerId = viewerJoin.data.participant.id as string;
      expect(viewerJoin.data.room.call).toEqual([]);

      // Signaling / media before joining the call is refused for a real room member.
      const sdp = 'v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
      const earlySignal = await emitAck(viewer, 'call:signal', {
        targetId: hostId,
        kind: 'offer',
        data: { pcId: 'pc-raw-0', sdp },
      });
      expect(earlySignal.ok).toBe(false);
      expect(earlySignal.error.code).toBe('NOT_IN_CALL');
      const earlyMedia = await emitAck(viewer, 'call:media', { cameraOn: true });
      expect(earlyMedia.ok).toBe(false);
      expect(earlyMedia.error.code).toBe('NOT_IN_CALL');

      // Joining the call broadcasts the roster (metadata only) to the room.
      const viewerJoinState = nextEvent(host, 'call:state');
      const callJoinViewer = await emitAck(viewer, 'call:join', { cameraOn: false });
      expect(callJoinViewer.ok).toBe(true);
      expect(callJoinViewer.data.members).toHaveLength(1);
      expect(callJoinViewer.data.members[0]).toMatchObject({ participantId: viewerId, cameraOn: false });
      expect((await viewerJoinState).members).toHaveLength(1);

      const hostJoinState = nextEvent(viewer, 'call:state');
      const callJoinHost = await emitAck(host, 'call:join', { cameraOn: false });
      expect(callJoinHost.ok).toBe(true);
      expect(callJoinHost.data.members).toHaveLength(2);
      const bothState = await hostJoinState;
      expect(bothState.members.map((m: { participantId: string }) => m.participantId).sort()).toEqual([hostId, viewerId].sort());

      // An offer from one call member is relayed opaquely to the other member.
      const incomingOffer = nextEvent(host, 'call:signal');
      const offerAck = await emitAck(viewer, 'call:signal', {
        targetId: hostId,
        kind: 'offer',
        data: { pcId: 'pc-raw-1', sdp },
      });
      expect(offerAck.ok).toBe(true);
      expect(await incomingOffer).toEqual({ fromId: viewerId, kind: 'offer', data: { pcId: 'pc-raw-1', sdp } });

      // Validation: self-target, malformed payloads, empty offers, non-boolean media flags.
      const selfTarget = await emitAck(viewer, 'call:signal', {
        targetId: viewerId,
        kind: 'offer',
        data: { pcId: 'pc-raw-2', sdp },
      });
      expect(selfTarget.ok).toBe(false);
      expect(selfTarget.error.code).toBe('INVALID_TARGET');

      const badKind = await emitAck(viewer, 'call:signal', {
        targetId: hostId,
        kind: 'bogus',
        data: { pcId: 'pc-raw-3', sdp },
      });
      expect(badKind.ok).toBe(false);
      expect(badKind.error.code).toBe('INVALID_INPUT');

      const missingSdp = await emitAck(viewer, 'call:signal', {
        targetId: hostId,
        kind: 'offer',
        data: { pcId: 'pc-raw-4' },
      });
      expect(missingSdp.ok).toBe(false);
      expect(missingSdp.error.code).toBe('INVALID_INPUT');

      const missingCandidate = await emitAck(viewer, 'call:signal', {
        targetId: hostId,
        kind: 'ice',
        data: { pcId: 'pc-raw-5' },
      });
      expect(missingCandidate.ok).toBe(false);
      expect(missingCandidate.error.code).toBe('INVALID_INPUT');

      const badMedia = await emitAck(host, 'call:media', { cameraOn: 'yes' });
      expect(badMedia.ok).toBe(false);
      expect(badMedia.error.code).toBe('INVALID_INPUT');

      // Toggling the camera updates the roster broadcast for everyone.
      const cameraState = nextEvent(viewer, 'call:state');
      const mediaUpdate = await emitAck(host, 'call:media', { cameraOn: true });
      expect(mediaUpdate.ok).toBe(true);
      const afterCamera = await cameraState;
      expect(afterCamera.members.find((m: { participantId: string }) => m.participantId === hostId)?.cameraOn).toBe(true);

      // A dropped socket is removed from the call roster immediately and peers are told:
      // the viewer disappears while the host stays in the call with their camera state intact.
      const afterDrop = nextEvent(host, 'call:state');
      viewer.close();
      const dropped = await afterDrop;
      expect(dropped.members).toHaveLength(1);
      expect(dropped.members[0]).toMatchObject({ participantId: hostId, cameraOn: true });

      // Remaining host can leave the call and then close the room cleanly.
      const hostLeaveCall = await emitAck(host, 'call:leave', {});
      expect(hostLeaveCall.ok).toBe(true);
      const roomLeave = await emitAck(host, 'room:leave', {});
      expect(roomLeave.ok).toBe(true);
      expect(viewerJoinState).toBeTruthy();
    } finally {
      host.close();
      viewer.close();
    }
  });

  test('mobile app shell: bottom navigation opens the Call tab and a call fits a 390px viewport without overflow', async ({
    browser,
  }) => {
    const context = await newContext(browser);
    await context.grantPermissions(['camera', 'microphone'], { origin: SERVER_URL });
    const page = await context.newPage();
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/#/');
      await page.getByTestId('create-name').fill('Mobile Host');
      await page.getByTestId('create-title').fill('Mobile Calls');
      await page.getByTestId('create-password').fill(PASSWORD);
      await page.getByTestId('create-submit').click();
      await expect(page.getByTestId('room-page')).toHaveAttribute('data-phase', 'joined', { timeout: 30_000 });

      // App-style bottom navigation is visible and opens the Call section.
      await expect(page.getByTestId('room-mobile-nav')).toBeVisible();
      await expect(page.getByTestId('nav-watch')).toBeVisible();
      await expect(page.getByTestId('nav-people')).toBeVisible();
      await expect(page.getByTestId('nav-chat')).toBeVisible();
      await expect(page.getByTestId('nav-call')).toBeVisible();

      await page.getByTestId('nav-call').click();
      await expect(page.getByTestId('call-join')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('call-join').click();
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-active', 'true', { timeout: 20_000 });
      await expect(page.getByTestId('call-mute')).toBeVisible();
      await expect(page.getByTestId('call-camera')).toBeVisible();
      await expect(page.getByTestId('call-self-tile')).toBeVisible();

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.innerWidth + 1);

      // Call controls stay inside the viewport and can be scrolled clear of the bottom bar.
      await page.getByTestId('call-leave').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      for (const id of ['call-mute', 'call-camera', 'call-leave']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, id).not.toBeNull();
        expect(box!.x, id).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, id).toBeLessThanOrEqual(391);
      }
      const navBox = await page.getByTestId('room-mobile-nav').boundingBox();
      expect(navBox).not.toBeNull();
      expect(navBox!.y + navBox!.height).toBeLessThanOrEqual(844 + 1);

      await page.getByTestId('call-leave').click();
      await expect(page.getByTestId('call-panel')).toHaveAttribute('data-active', 'false', { timeout: 15_000 });
      await page.getByTestId('nav-watch').click();
      await expect(page.getByTestId('host-player')).toBeVisible();
    } finally {
      await closeQuietly(context);
    }
  });
});
