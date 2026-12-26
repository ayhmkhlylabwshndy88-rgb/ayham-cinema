import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = process.cwd();
export const FIXTURE_PATH = path.join(ROOT, 'tests', 'fixtures', 'ayham-test.mp4');
export const HELPER_URL = `http://127.0.0.1:${process.env.AYHAM_HELPER_PORT || 4100}`;
export const SERVER_URL = `http://127.0.0.1:${process.env.AYHAM_TEST_PORT || 3210}`;

export interface CoreRoom {
  context: BrowserContext;
  page: Page;
  code: string;
}

export interface ViewerSession {
  context: BrowserContext;
  page: Page;
  name: string;
}

export function ensureFixture(): void {
  if (!fs.existsSync(FIXTURE_PATH)) {
    throw new Error(`Missing fixture ${FIXTURE_PATH}. Run "npm run fixtures".`);
  }
}

export async function newContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: SERVER_URL,
    viewport: { width: 1440, height: 1000 },
    locale: 'en-US',
    permissions: [],
  });
    // Test-only instrumentation: keep references to the app's real RTCPeerConnections,
    // the real streams returned by HTMLMediaElement.captureStream(), and media events.
    // Wrapping (not calling) captureStream keeps Chromium's capture binding untouched.
    await context.addInitScript(() => {
      type CaptureStreamWindow = Window & {
        __ayhamPcs?: RTCPeerConnection[];
        __ayhamVideoEvents?: { type: string; at: number; videoTime: number; video: string }[];
        __ayhamCaptureEvents?: { kind: string; type: string; at: number; pageTime: number; trackState: string; trackMuted: boolean; decoded: number; readyState: number }[];
        __ayhamCapturedStreams?: MediaStream[];
      };
      const debugWindow = window as unknown as CaptureStreamWindow;
      debugWindow.__ayhamVideoEvents = [];
      debugWindow.__ayhamPcs = [];
      debugWindow.__ayhamCaptureEvents = [];
      debugWindow.__ayhamCapturedStreams = [];
      try {
        const proto = HTMLMediaElement.prototype as HTMLMediaElement & { captureStream?: () => MediaStream };
        const original = proto.captureStream;
        if (typeof original === 'function') {
          proto.captureStream = function (this: HTMLMediaElement) {
            const stream = original.call(this);
            try {
              const element = this;
              debugWindow.__ayhamCapturedStreams?.push(stream);
              for (const track of stream.getTracks()) {
                for (const type of ['mute', 'unmute', 'ended']) {
                  track.addEventListener(type, () => {
                    const video = element as HTMLVideoElement & { webkitAudioDecodedByteCount?: number };
                    debugWindow.__ayhamCaptureEvents?.push({
                      kind: track.kind,
                      type,
                      at: Math.round(performance.now()),
                      pageTime: Number(video.currentTime.toFixed(2)),
                      trackState: track.readyState,
                      trackMuted: track.muted,
                      decoded: Number(video.webkitAudioDecodedByteCount ?? 0),
                      readyState: video.readyState,
                    });
                  });
                }
              }
            } catch {
              // best-effort diagnostics
            }
            return stream;
          };
        }
      } catch {
        // instrumentation is best-effort
      }
    try {
      const NativePc = window.RTCPeerConnection;
      if (typeof NativePc === 'function') {
        const Wrapped = function (this: unknown, ...args: ConstructorParameters<typeof RTCPeerConnection>) {
          const pc = new NativePc(...args);
          debugWindow.__ayhamPcs?.push(pc);
          return pc;
        } as unknown as typeof RTCPeerConnection;
        Wrapped.prototype = NativePc.prototype;
        Object.setPrototypeOf(Wrapped, NativePc);
        window.RTCPeerConnection = Wrapped;
      }
    } catch {
      // instrumentation is best-effort; tests also verify media through the DOM elements
    }
    for (const type of ['play', 'playing', 'waiting', 'stalled', 'pause', 'seeking', 'seeked', 'ended', 'error', 'loadedmetadata', 'canplay', 'canplaythrough', 'suspend', 'emptied', 'timeupdate']) {
      window.addEventListener(
        type,
        (event) => {
          const target = event.target;
          if (target instanceof HTMLVideoElement) {
            debugWindow.__ayhamVideoEvents?.push({
              type,
              at: Math.round(performance.now()),
              videoTime: Number(target.currentTime.toFixed(3)),
              video: target.getAttribute('data-testid') ?? 'video',
            });
            if (debugWindow.__ayhamVideoEvents && debugWindow.__ayhamVideoEvents.length > 400) {
              debugWindow.__ayhamVideoEvents.splice(0, 150);
            }
          }
        },
        true,
      );
    }
  });
  return context;
}

/** Creates a room through the real landing page UI (POST /api/rooms + host join). */
export async function createRoomViaUi(
  browser: Browser,
  options: { hostName?: string; title?: string; password?: string } = {},
): Promise<CoreRoom> {
  const hostName = options.hostName ?? 'Ayham';
  const title = options.title ?? 'Friday Cinema Night';
  const password = options.password ?? 'cinema-pass-1';
  const context = await newContext(browser);
  const page = await context.newPage();
  await page.goto('/#/');
  await expect(page.getByTestId('tab-create')).toBeVisible();
  await page.getByTestId('create-name').fill(hostName);
  await page.getByTestId('create-title').fill(title);
  await page.getByTestId('create-password').fill(password);
  await page.getByTestId('create-submit').click();
  await expect(page.getByTestId('room-page')).toHaveAttribute('data-phase', 'joined', { timeout: 30_000 });
  await expect(page.getByTestId('room-page')).toHaveAttribute('data-role', 'host');
  const code = await page.getByTestId('room-code').innerText();
  const normalized = code.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  expect(normalized).toHaveLength(6);
  return { context, page, code: normalized };
}

/** Loads the real generated MP4 into the host studio via the hidden file input. */
export async function loadFixtureOnHost(page: Page): Promise<void> {
  ensureFixture();
  const input = page.getByTestId('host-file-input');
  await input.waitFor({ state: 'attached', timeout: 20_000 });
  await input.setInputFiles(FIXTURE_PATH);
  await expect(page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused', { timeout: 45_000 });
  await expect(page.getByTestId('host-tracks')).toContainText('1', { timeout: 15_000 });
  const host = await page.getByTestId('host-studio').evaluate((root) => {
    const video = root.querySelector<HTMLVideoElement>('[data-testid="host-video"]');
    return {
      readyState: video?.readyState ?? 0,
      duration: video?.duration ?? 0,
      videoWidth: video?.videoWidth ?? 0,
      videoHeight: video?.videoHeight ?? 0,
      srcIsBlob: Boolean(video?.src.startsWith('blob:')),
    };
  });
  expect(host.videoWidth).toBeGreaterThan(0);
  expect(host.videoHeight).toBeGreaterThan(0);
  expect(host.duration).toBeGreaterThan(10);
}

/** Joins a room through the real invite page (#/join/CODE), including password and display name. */
export async function joinRoomViaUi(
  browser: Browser,
  code: string,
  displayName: string,
  password: string,
): Promise<ViewerSession> {
  const context = await newContext(browser);
  const page = await context.newPage();
  await page.goto(`/#/join/${code}`);
  await expect(page.getByTestId('join-name')).toBeVisible();
  await page.getByTestId('join-name').fill(displayName);
  await page.getByTestId('join-password').fill(password);
  await page.getByTestId('join-submit').click();
  await expect(page.getByTestId('room-page')).toHaveAttribute('data-phase', 'joined', { timeout: 30_000 });
  await expect(page.getByTestId('room-page')).toHaveAttribute('data-role', 'viewer');
  return { context, page, name: displayName };
}

export async function waitForViewerStatus(page: Page, status: string, timeout = 45_000): Promise<void> {
  await expect(page.getByTestId('viewer-player')).toHaveAttribute('data-playback-status', status, { timeout });
}

export async function acceptViewerGestureIfNeeded(page: Page): Promise<void> {
  const button = page.getByTestId('viewer-enable-playback');
  try {
    if (await button.isVisible({ timeout: 1500 })) {
      await button.click();
    }
  } catch {
    // no gesture overlay shown
  }
}

/** Reads the real remote <video> element and its attached MediaStream inside the viewer page. */
export async function readViewerMedia(page: Page) {
  return page.getByTestId('viewer-video').evaluate(async (video: HTMLVideoElement) => {
    const stream = video.srcObject instanceof MediaStream ? video.srcObject : null;
    const tracks = stream
      ? stream.getTracks().map((track) => ({
          kind: track.kind,
          readyState: track.readyState,
          muted: track.muted,
          enabled: track.enabled,
          label: track.label,
        }))
      : [];
    return {
      hasStream: Boolean(stream),
      tracks,
      paused: video.paused,
      ended: video.ended,
      muted: video.muted,
      volume: video.volume,
      readyState: video.readyState,
      currentTime: video.currentTime,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      videoDecoded: Number((video as HTMLVideoElement & { webkitVideoDecodedByteCount?: number }).webkitVideoDecodedByteCount ?? -1),
      audioDecoded: Number((video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount ?? -1),
    };
  });
}

/** Reads genuine RTCStatsReport data from the app's RTCPeerConnections in the page. */
export async function readPcStats(page: Page) {
  return page.evaluate(async () => {
    const debugWindow = window as unknown as { __ayhamPcs?: RTCPeerConnection[] };
    const pcs = debugWindow.__ayhamPcs ?? [];
    const results: Record<string, unknown>[] = [];
    for (const pc of pcs) {
      if (pc.connectionState === 'closed') continue;
      const report = await pc.getStats();
      const entry: Record<string, unknown> = {
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        signalingState: pc.signalingState,
      };
      const inbound: Record<string, unknown>[] = [];
      const outbound: Record<string, unknown>[] = [];
      const pairs: Record<string, unknown>[] = [];
      report.forEach((raw) => {
        const stat = raw as unknown as Record<string, unknown>;
        if (stat.type === 'inbound-rtp') {
          inbound.push({
            kind: stat.kind,
            bytesReceived: Number(stat.bytesReceived ?? 0),
            packetsReceived: Number(stat.packetsReceived ?? 0),
            packetsLost: Number(stat.packetsLost ?? 0),
            framesDecoded: Number(stat.framesDecoded ?? 0),
            framesPerSecond: Number(stat.framesPerSecond ?? 0),
            frameWidth: Number(stat.frameWidth ?? 0),
            frameHeight: Number(stat.frameHeight ?? 0),
            totalAudioEnergy: Number(stat.totalAudioEnergy ?? 0),
            audioLevel: Number(stat.audioLevel ?? 0),
            jitter: Number(stat.jitter ?? 0),
            codecId: stat.codecId,
            trackIdentifier: stat.trackIdentifier,
          });
        } else if (stat.type === 'outbound-rtp') {
          outbound.push({
            kind: stat.kind,
            bytesSent: Number(stat.bytesSent ?? 0),
            packetsSent: Number(stat.packetsSent ?? 0),
            framesEncoded: Number(stat.framesEncoded ?? 0),
            framesPerSecond: Number(stat.framesPerSecond ?? 0),
            frameWidth: Number(stat.frameWidth ?? 0),
            frameHeight: Number(stat.frameHeight ?? 0),
          });
        } else if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
          pairs.push({
            nominated: Boolean(stat.nominated),
            currentRoundTripTime: Number(stat.currentRoundTripTime ?? 0),
            availableOutgoingBitrate: Number(stat.availableOutgoingBitrate ?? 0),
          });
        }
      });
      entry.inbound = inbound;
      entry.outbound = outbound;
      entry.pairs = pairs;
      results.push(entry);
    }
    const events = (window as unknown as { __ayhamVideoEvents?: { type: string; at: number; videoTime: number; video: string }[] }).__ayhamVideoEvents ?? [];
    const captureEvents = (window as unknown as { __ayhamCaptureEvents?: unknown[] }).__ayhamCaptureEvents ?? [];
    const capturedTracks = ((window as unknown as { __ayhamCapturedStreams?: MediaStream[] }).__ayhamCapturedStreams ?? []).flatMap((stream) =>
      stream.getTracks().map((track) => ({
        kind: track.kind,
        readyState: track.readyState,
        muted: track.muted,
        enabled: track.enabled,
      })),
    );
    return { pcs: results, videoEventsTail: events.slice(-40), captureEvents: captureEvents.slice(-20), capturedTracks };
  });
}

/** Samples real decoded frames from the viewer's remote <video> and returns pixel statistics. */
export async function sampleViewerFrame(page: Page) {
  return page.getByTestId('viewer-video').evaluate(async (video: HTMLVideoElement) => {
    const w = 160;
    const h = 90;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas context unavailable');
    const grab = () => {
      ctx.drawImage(video, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h).data;
    };
    const first = grab();
    let sum = 0;
    let sumSq = 0;
    const count = w * h;
    for (let i = 0; i < first.length; i += 4) {
      const luma = 0.2126 * first[i] + 0.7152 * first[i + 1] + 0.0722 * first[i + 2];
      sum += luma;
      sumSq += luma * luma;
    }
    const mean = sum / count;
    const stdDev = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
    // Two samples 900 ms apart: real moving video must change; a frozen stream gives 0.
    await new Promise((resolve) => setTimeout(resolve, 900));
    const second = grab();
    let diff = 0;
    let nonBlack = 0;
    for (let i = 0; i < second.length; i += 4) {
      const lumaA = 0.2126 * first[i] + 0.7152 * first[i + 1] + 0.0722 * first[i + 2];
      const lumaB = 0.2126 * second[i] + 0.7152 * second[i + 1] + 0.0722 * second[i + 2];
      diff += Math.abs(lumaB - lumaA);
      if (lumaB > 18) nonBlack += 1;
    }
    return {
      meanLuma: Math.round(mean * 100) / 100,
      stdDevLuma: Math.round(stdDev * 100) / 100,
      meanFrameDiff: Math.round((diff / count) * 1000) / 1000,
      nonBlackRatio: Math.round((nonBlack / count) * 1000) / 1000,
      videoTime: video.currentTime,
    };
  });
}

/**
 * Measures the live audio carried by the exact MediaStream attached to the viewer's
 * <video> element. Chrome does not route MediaStream-backed elements into
 * createMediaElementSource(), so we tap the attached remote stream with a
 * MediaStreamAudioSourceNode -> AnalyserNode and measure:
 *  - RMS / peak amplitude of the decoded audio (the fixture carries a steady tone), and
 *  - the dominant frequency, which must be the fixture's 440 Hz tone.
 * The element's own muted/volume/paused state is checked separately.
 */
export async function measureViewerAudio(page: Page) {
  return page.getByTestId('viewer-video').evaluate(async (video: HTMLVideoElement) => {
    const stream = video.srcObject;
    const attached = stream instanceof MediaStream;
    const audioTrackCount = attached ? stream.getAudioTracks().length : 0;
    type AudioProbe = {
      ctx: AudioContext;
      analyser: AnalyserNode;
      time: Uint8Array;
      freq: Uint8Array;
    };
    let probe: AudioProbe | null = null;
    let webAudioError: string | null = null;
    try {
      if (!attached) throw new Error('viewer video has no MediaStream attached');
      if (audioTrackCount === 0) throw new Error('attached MediaStream has no audio track');
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error('Web Audio API unavailable');
      const ctx = new Ctor();
      await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      probe = {
        ctx,
        analyser,
        time: new Uint8Array(analyser.fftSize),
        freq: new Uint8Array(analyser.frequencyBinCount),
      };
    } catch (error) {
      webAudioError = error instanceof Error ? error.message : String(error);
    }

    let peakRms = 0;
    let peakSample = 0;
    let dominantHz = 0;
    let dominantEnergy = 0;
    let samples = 0;
    // Audio startup can take a moment in headless Chrome (audio device init, first RTP
    // packets, jitter buffer). Sample until the tone is clearly measured, with a generous
    // upper bound, instead of assuming the first 1.8s are always enough.
    const startedAt = performance.now();
    while (performance.now() - startedAt < 5000) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (!probe) continue;
      probe.analyser.getByteTimeDomainData(probe.time);
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < probe.time.length; i += 1) {
        const centered = (probe.time[i] - 128) / 128;
        sumSq += centered * centered;
        peak = Math.max(peak, Math.abs(centered));
      }
      const rms = Math.sqrt(sumSq / probe.time.length);
      peakRms = Math.max(peakRms, rms);
      peakSample = Math.max(peakSample, peak);

      probe.analyser.getByteFrequencyData(probe.freq);
      let bestBin = -1;
      let bestValue = 0;
      for (let i = 1; i < probe.freq.length; i += 1) {
        if (probe.freq[i] > bestValue) {
          bestValue = probe.freq[i];
          bestBin = i;
        }
      }
      if (bestBin > 0 && bestValue > dominantEnergy) {
        dominantEnergy = bestValue;
        dominantHz = (bestBin * probe.ctx.sampleRate) / probe.analyser.fftSize;
      }
      samples += 1;
      if (samples >= 4 && peakRms > 0.02 && dominantEnergy > 80) break;
    }
    const ctxState = probe ? probe.ctx.state : 'no-probe';
    const ctxTime = probe ? Math.round(probe.ctx.currentTime * 1000) / 1000 : 0;
    if (probe) {
      try {
        await probe.ctx.close();
      } catch {
        // ignore
      }
    }
    return {
      webAudioUsed: Boolean(probe),
      webAudioError,
      ctxState,
      ctxTime,
      samples,
      attached,
      audioTrackCount,
      peakRms: Math.round(peakRms * 10000) / 10000,
      peakSample: Math.round(peakSample * 1000) / 1000,
      dominantHz: Math.round(dominantHz),
      dominantEnergy,
      elementMuted: video.muted,
      elementPaused: video.paused,
      elementVolume: video.volume,
      readyState: video.readyState,
    };
  });
}

export async function viewerTimeline(page: Page) {
  return page.getByTestId('viewer-player').evaluate((el) => ({
    status: el.getAttribute('data-playback-status') ?? '',
    position: Number(el.getAttribute('data-position') ?? 'NaN'),
    stream: el.getAttribute('data-stream') ?? '',
    hostOnline: el.getAttribute('data-host-online') ?? '',
  }));
}

export async function hostTimeline(page: Page) {
  return page.getByTestId('host-player').evaluate((el) => {
    const video = el.querySelector<HTMLVideoElement>('[data-testid="host-video"]');
    return {
      status: el.getAttribute('data-playback-status') ?? '',
      position: video?.currentTime ?? Number(el.getAttribute('data-position') ?? 'NaN'),
      paused: video?.paused ?? true,
      readyState: video?.readyState ?? 0,
      duration: video?.duration ?? 0,
      volume: video?.volume ?? 1,
      muted: video?.muted ?? false,
    };
  });
}

/** Closes a context and ignores already-closed errors during teardown. */
export async function closeQuietly(context: BrowserContext | null | undefined): Promise<void> {
  if (!context) return;
  try {
    await context.close();
  } catch {
    // already closed
  }
}
