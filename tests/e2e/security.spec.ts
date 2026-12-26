import { expect, test } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  SERVER_URL,
  closeQuietly,
  createRoomViaUi,
  joinRoomViaUi,
  newContext,
  type CoreRoom,
} from './helpers';

const PASSWORD = 'cinema-pass-1';

function connectSocket(extra: Record<string, unknown> = {}): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 6000,
      ...extra,
    });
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

function emitAck<T = Record<string, any>>(socket: Socket, event: string, payload?: unknown, timeoutMs = 6000): Promise<T> {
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

function collectFiles(dir: string, extensions: Set<string> | null, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.vite') continue;
      collectFiles(full, extensions, out);
    } else if (!extensions || extensions.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

test.describe.serial('AYHAM CINEMA — security, privacy and authorization', () => {
  let host: CoreRoom;

  test.beforeAll(async ({ browser }) => {
    host = await createRoomViaUi(browser, {
      hostName: 'Ayham',
      title: 'Private Security Screening',
      password: PASSWORD,
    });
  });

  test.afterAll(async () => {
    await closeQuietly(host?.context);
  });

  test('wrong password and unknown room codes are rejected with clear errors', async ({ browser }) => {
    const context = await newContext(browser);
    const page = await context.newPage();
    try {
      // Wrong password for an existing locked room.
      await page.goto(`/#/join/${host.code}`);
      await page.getByTestId('join-name').fill('Intruder');
      await page.getByTestId('join-password').fill('definitely-wrong');
      await page.getByTestId('join-submit').click();

      const fatal = page.getByTestId('room-fatal');
      await expect(fatal).toBeVisible({ timeout: 20_000 });
      await expect(fatal).toContainText(/password is incorrect/i);
      await expect(page.getByTestId('room-page')).toHaveAttribute('data-phase', 'fatal');
      // No session or resume token may be stored after a rejected join.
      const stored = await page.evaluate((code) => sessionStorage.getItem(`ayham.session.${code}`), host.code);
      expect(stored).toBeNull();

      // Unknown room code.
      await page.goto('/#/join/QQQQQQ');
      await page.getByTestId('join-name').fill('Lost Viewer');
      await page.getByTestId('join-password').fill('whatever-123');
      await page.getByTestId('join-submit').click();
      await expect(page.getByTestId('room-fatal')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('room-fatal')).toContainText(/No room was found with this code/i);
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');

      // The real host room is unaffected by the rejected attempts.
      await expect(host.page.getByTestId('room-page')).toHaveAttribute('data-phase', 'joined');
      await expect(host.page.getByTestId('participant-row')).toHaveCount(1);
    } finally {
      await closeQuietly(context);
    }
  });

  test('host room URL needs a session, and a tampered resume token is rejected', async ({ browser }) => {
    // 1) Opening the room URL without any credential redirects to the invite/join form.
    const context = await newContext(browser);
    const page = await context.newPage();
    try {
      await page.goto(`/#/room/${host.code}`);
      await expect(page.getByTestId('join-name')).toBeVisible({ timeout: 15_000 });
      expect(page.url()).toMatch(new RegExp(`#/join/${host.code}$`, 'i'));
      await expect(page.getByTestId('join-code')).toHaveValue(host.code);
      await expect(page.getByTestId('room-page')).toHaveCount(0);
      await expect(page.getByTestId('join-room-preview')).toContainText('Private Security Screening', { timeout: 10_000 });
    } finally {
      await closeQuietly(context);
    }

    // 2) A viewer with a real session gets in; tampering with the stored token locks them out.
    const viewer = await joinRoomViaUi(browser, host.code, 'Sara', PASSWORD);
    try {
      const before = await viewer.page.evaluate((code) => sessionStorage.getItem(`ayham.session.${code}`), host.code);
      expect(before).toBeTruthy();
      const parsed = JSON.parse(before as string) as { role: string; resumeToken?: string };
      expect(parsed.role).toBe('viewer');
      expect(String(parsed.resumeToken ?? '').length).toBeGreaterThan(16);

      await viewer.page.evaluate((code) => {
        const key = `ayham.session.${code}`;
        const session = JSON.parse(sessionStorage.getItem(key) ?? '{}');
        session.resumeToken = 'forged-token-000000000000';
        sessionStorage.setItem(key, JSON.stringify(session));
      }, host.code);
      await viewer.page.reload();

      await expect(viewer.page.getByTestId('join-name')).toBeVisible({ timeout: 20_000 });
      expect(viewer.page.url()).toMatch(new RegExp(`#/join/${host.code}$`, 'i'));
      const after = await viewer.page.evaluate((code) => sessionStorage.getItem(`ayham.session.${code}`), host.code);
      expect(after).toBeNull();
    } finally {
      await closeQuietly(viewer.context);
    }
  });

  test('viewers cannot control playback or send offers; cross-origin sockets and REST are blocked', async ({
    request,
  }) => {
    // --- Cross-origin policy (HTTP handshake + REST CORS) ---
    const evilHandshake = await request.get(`${SERVER_URL}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(evilHandshake.status()).toBe(403);
    const sameOriginHandshake = await request.get(`${SERVER_URL}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: SERVER_URL },
    });
    expect(sameOriginHandshake.status()).toBe(200);

    const evilRest = await request.post(`${SERVER_URL}/api/rooms`, {
      headers: { Origin: 'https://evil.example' },
      data: { displayName: 'Evil Site' },
    });
    expect(evilRest.headers()['access-control-allow-origin']).toBeUndefined();

    // A cross-origin WebSocket connection cannot complete the Socket.IO handshake.
    await expect(connectSocket({ extraHeaders: { Origin: 'https://evil.example' } })).rejects.toThrow();

    // --- Room-level authorization with a real socket acting as a viewer ---
    const viewer = await connectSocket();
    try {
      const joined = await emitAck(viewer, 'room:join', {
        roomCode: host.code,
        displayName: 'RawViewer',
        password: PASSWORD,
      });
      expect(joined.ok).toBe(true);
      expect(joined.data.role).toBe('viewer');
      const hostId = joined.data.room.hostId as string;
      expect(hostId).toBeTruthy();

      // A viewer cannot change authoritative playback state.
      const playback = await emitAck(viewer, 'playback:update', {
        isPlaying: true,
        position: 5,
        duration: 48,
        volume: 1,
        muted: false,
        playbackRate: 1,
        buffering: false,
        sourceActive: true,
        sourceType: 'file',
        sourceName: 'hack.mp4',
      });
      expect(playback.ok).toBe(false);
      expect(playback.error.code).toBe('FORBIDDEN');

      // A viewer cannot send an SDP offer (only the host publishes the media source).
      const offer = await emitAck(viewer, 'rtc:signal', {
        targetId: hostId,
        kind: 'offer',
        data: { pcId: 'forged', sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' },
      });
      expect(offer.ok).toBe(false);
      expect(offer.error.code).toBe('FORBIDDEN');

      // Signaling to a participant outside the room is refused.
      const outside = await emitAck(viewer, 'rtc:signal', {
        targetId: 'not-a-real-participant',
        kind: 'answer',
        data: { pcId: 'forged', sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' },
      });
      expect(outside.ok).toBe(false);
      expect(outside.error.code).toBe('TARGET_NOT_FOUND');

      const leave = await emitAck(viewer, 'room:leave', {});
      expect(leave.ok).toBe(true);
    } finally {
      viewer.close();
    }

    // The host's authoritative state was never modified by the rejected viewer.
    await expect(host.page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'idle');
  });

  test('static scan: no display-capture APIs, no upload endpoints, call-only getUserMedia, only captureStream() for host media', async () => {
    const forbiddenScreenCapture =
      /\bgetDisplayMedia\b|\bdesktopCapturer\b|chrome\.desktopCapture|\btabCapture\b|\bchooseDesktopMedia\b|\bgetPickerSources\b/;
    // getUserMedia / mediaDevices are allowed in exactly one module: the in-room call media module.
    const forbiddenUserMedia = /\bgetUserMedia\b|\bmediaDevices\b/;
    const CALL_MEDIA_MODULE = path.resolve(ROOT, 'client', 'src', 'webrtc', 'CallManager.ts');
    const forbiddenUpload = /\bmultipart\/form-data\b|\bmulter\b|\bformidable\b|\bbusboy\b|\bexpress-fileupload\b/i;

    const sourceFiles = [
      ...collectFiles(path.join(ROOT, 'client', 'src'), null),
      ...collectFiles(path.join(ROOT, 'server', 'src'), null),
      ...collectFiles(path.join(ROOT, 'electron'), null),
    ];
    const distFiles = collectFiles(path.join(ROOT, 'client', 'dist'), new Set(['.js', '.html']));
    expect(sourceFiles.length).toBeGreaterThan(20);
    expect(distFiles.length).toBeGreaterThan(1);

    const captureHits: string[] = [];
    const uploadHits: string[] = [];
    for (const file of sourceFiles) {
      const text = fs.readFileSync(file, 'utf8');
      if (forbiddenScreenCapture.test(text)) captureHits.push(path.relative(ROOT, file));
      if (forbiddenUserMedia.test(text) && path.resolve(file) !== CALL_MEDIA_MODULE) {
        captureHits.push(path.relative(ROOT, file));
      }
      if (forbiddenUpload.test(text) && file.endsWith('.ts')) uploadHits.push(path.relative(ROOT, file));
    }
    for (const file of distFiles) {
      const text = fs.readFileSync(file, 'utf8');
      // The built bundle includes the call module, so only screen-capture APIs are banned there.
      if (forbiddenScreenCapture.test(text)) captureHits.push(path.relative(ROOT, file));
    }
    expect(captureHits, `forbidden capture APIs referenced in: ${captureHits.join(', ')}`).toEqual([]);
    expect(uploadHits, `file-upload handlers referenced in: ${uploadHits.join(', ')}`).toEqual([]);

    // The single getUserMedia module only requests microphone OR camera, never a display
    // source, and keeps screen capture out entirely.
    const callMedia = fs.readFileSync(CALL_MEDIA_MODULE, 'utf8');
    expect(callMedia).toContain('getUserMedia');
    expect(callMedia).toMatch(/video:\s*false/);
    expect(callMedia).toMatch(/audio:\s*false/);
    expect(callMedia).not.toMatch(/chromeMediaSource|\bmandatory\b|getDisplayMedia/);

    const mediaSource = fs.readFileSync(path.join(ROOT, 'client', 'src', 'lib', 'media.ts'), 'utf8');
    expect(mediaSource).toContain('video.captureStream');
    const hostManager = fs.readFileSync(path.join(ROOT, 'client', 'src', 'webrtc', 'HostPeerManager.ts'), 'utf8');
    expect(hostManager).toMatch(/pc\.addTrack\(/);
    expect(hostManager).toMatch(/createOffer/);
    const viewerManager = fs.readFileSync(path.join(ROOT, 'client', 'src', 'webrtc', 'ViewerPeerManager.ts'), 'utf8');
    expect(viewerManager).toMatch(/pc\.ontrack/);

    const serverIndex = fs.readFileSync(path.join(ROOT, 'server', 'src', 'index.ts'), 'utf8');
    // The only request bodies the server accepts are small JSON payloads (room metadata, chat, signaling).
    expect(serverIndex).toContain("express.json({ limit: '32kb' })");
    expect(serverIndex).not.toMatch(/\/api\/upload/i);
    // Screen capture stays banned on the server CSP, while camera/microphone are only 'self'
    // for the user-initiated in-room call.
    expect(serverIndex).toContain('displayCapture: ["\'none\'"]');
    expect(serverIndex).toContain('camera: ["\'self\'"]');
    expect(serverIndex).toContain('microphone: ["\'self\'"]');

    // Electron: display capture stays denied; only audio/video call media is grantable.
    const electronMain = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
    expect(electronMain).toContain("display-capture 'none'");
    expect(electronMain).toMatch(/setPermissionRequestHandler/);
    expect(electronMain).toContain("const CALL_MEDIA_TYPES = new Set(['audio', 'video'])");
    expect(electronMain).not.toContain('setDisplayMediaRequestHandler');
    expect(electronMain).not.toMatch(/permission === ['"]display-capture['"]/);
  });
});
