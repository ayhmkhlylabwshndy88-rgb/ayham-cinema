import { expect, test, type Page } from '@playwright/test';
import {
  closeQuietly,
  createRoomViaUi,
  hostTimeline,
  joinRoomViaUi,
  loadFixtureOnHost,
  measureViewerAudio,
  readPcStats,
  readViewerMedia,
  sampleViewerFrame,
  viewerTimeline,
  waitForViewerStatus,
  type CoreRoom,
  type ViewerSession,
} from './helpers';

const PASSWORD = 'cinema-pass-1';

async function setRangeValue(page: Page, testId: string, value: number): Promise<void> {
  const input = page.getByTestId(testId);
  await input.evaluate((el, next) => {
    const range = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(range, String(next));
    range.dispatchEvent(new Event('input', { bubbles: true }));
    range.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test.describe.serial('AYHAM CINEMA — mandatory synchronized playback journey', () => {
  let host: CoreRoom;
  let viewerA: ViewerSession;
  let viewerB: ViewerSession;

  test.beforeAll(async ({ browser }) => {
    host = await createRoomViaUi(browser, {
      hostName: 'Ayham',
      title: 'Mandatory Test Screening',
      password: PASSWORD,
    });
  });

  test.afterAll(async () => {
    await closeQuietly(viewerA?.context);
    await closeQuietly(viewerB?.context);
    await closeQuietly(host?.context);
  });

  test('TEST 1 — local MP4 is selected and captured on the host device', async () => {
    const networkWrites: string[] = [];
    host.page.on('request', (request) => {
      if (request.method() !== 'GET' && !request.url().startsWith('blob:')) {
        networkWrites.push(`${request.method()} ${request.url()}`);
      }
    });

    await loadFixtureOnHost(host.page);

    await expect(host.page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused');
    await expect(host.page.getByTestId('host-tracks')).toContainText('1 video');
    await expect(host.page.getByTestId('host-tracks')).toContainText('1 audio');
    await expect
      .poll(
        async () =>
          host.page.getByTestId('host-video').evaluate((el) => (el as HTMLVideoElement).readyState),
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(2);
    const hostState = await host.page.getByTestId('host-studio').evaluate((root) => {
      const video = root.querySelector<HTMLVideoElement>('[data-testid="host-video"]');
      return {
        src: video?.src ?? '',
        readyState: video?.readyState ?? 0,
        width: video?.videoWidth ?? 0,
        height: video?.videoHeight ?? 0,
        duration: video?.duration ?? 0,
        paused: video?.paused ?? true,
        hasCaptureStream: Boolean(video && typeof (video as HTMLVideoElement & { captureStream?: unknown }).captureStream === 'function'),
      };
    });
    expect(hostState.src.startsWith('blob:')).toBe(true);
    expect(hostState.width).toBe(640);
    expect(hostState.height).toBe(360);
    expect(hostState.duration).toBeGreaterThan(20);
    expect(hostState.readyState).toBeGreaterThanOrEqual(2);
    expect(hostState.paused).toBe(true);
    expect(hostState.hasCaptureStream).toBe(true);

    // Selecting a local file must not upload anything to the server.
    expect(networkWrites).toEqual([]);

    // The live capture stream already exists in the app (the UI reported 1 video + 1 audio
    // track). Do not call video.captureStream() again here: Chromium re-binds the element's
    // internal capture when invoked a second time, which can silence the app's own audio track.
    expect(hostState.hasCaptureStream).toBe(true);
  });

  test('TEST 2 — two remote clients join and host play starts synchronized playback', async ({ browser }) => {
    viewerA = await joinRoomViaUi(browser, host.code, 'Maya', PASSWORD);
    viewerB = await joinRoomViaUi(browser, host.code, 'Omar', PASSWORD);

    await expect(host.page.getByTestId('participants-count')).toContainText('3');
    await expect(host.page.getByTestId('participant-row')).toHaveCount(3);

    // Tracks must already be flowing from the host's captured source while paused.
    await expect(viewerA.page.getByTestId('viewer-player')).toHaveAttribute('data-stream', 'attached', { timeout: 60_000 });
    await expect(viewerB.page.getByTestId('viewer-player')).toHaveAttribute('data-stream', 'attached', { timeout: 60_000 });
    await waitForViewerStatus(viewerA.page, 'paused');
    await waitForViewerStatus(viewerB.page, 'paused');

    await host.page.getByTestId('host-play-toggle').click();

    await expect(host.page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'playing', { timeout: 15_000 });
    const hostT0 = await hostTimeline(host.page);
    expect(hostT0.paused).toBe(false);
    await waitForViewerStatus(viewerA.page, 'playing');
    await waitForViewerStatus(viewerB.page, 'playing');

    const a0 = await viewerTimeline(viewerA.page);
    const b0 = await viewerTimeline(viewerB.page);
    await viewerA.page.waitForTimeout(1400);
    const hostT1 = await hostTimeline(host.page);
    const a1 = await viewerTimeline(viewerA.page);
    const b1 = await viewerTimeline(viewerB.page);

    expect(hostT1.position - hostT0.position).toBeGreaterThan(0.6);
    expect(a1.position - a0.position).toBeGreaterThan(0.6);
    expect(b1.position - b0.position).toBeGreaterThan(0.6);
    expect(Math.abs(a1.position - b1.position)).toBeLessThan(1.2);
    expect(Math.abs(a1.position - hostT1.position)).toBeLessThan(1.2);
    expect(Math.abs(b1.position - hostT1.position)).toBeLessThan(1.2);
  });

  test('TEST 3 — both remote clients receive real live WebRTC video and audio tracks', async () => {
    for (const viewer of [viewerA, viewerB]) {
      const first = await readViewerMedia(viewer.page);
      const statsFirst = await readPcStats(viewer.page);
      expect(first.hasStream).toBe(true);
      expect(first.tracks.filter((track) => track.kind === 'video' && track.readyState === 'live').length).toBeGreaterThanOrEqual(1);
      expect(first.tracks.filter((track) => track.kind === 'audio' && track.readyState === 'live').length).toBeGreaterThanOrEqual(1);
      expect(first.videoWidth).toBeGreaterThan(0);
      expect(first.videoHeight).toBeGreaterThan(0);
      expect(first.readyState).toBeGreaterThanOrEqual(2);
      expect(first.paused).toBe(false);
      expect(first.ended).toBe(false);
      expect(first.muted).toBe(false);
      expect(first.volume).toBeGreaterThan(0);

      await viewer.page.waitForTimeout(1700);
      const second = await readViewerMedia(viewer.page);
      const statsSecond = await readPcStats(viewer.page);
      const inboundFirst = statsFirst.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
      const inboundSecond = statsSecond.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
      const videoFirst = inboundFirst.find((row) => row.kind === 'video');
      const videoSecond = inboundSecond.find((row) => row.kind === 'video');
      const audioFirst = inboundFirst.find((row) => row.kind === 'audio');
      const audioSecond = inboundSecond.find((row) => row.kind === 'audio');
      expect(statsFirst.pcs.some((pc) => pc.connectionState === 'connected')).toBe(true);
      expect(videoFirst, 'viewer must have an inbound WebRTC video stream').toBeTruthy();
      expect(audioFirst, 'viewer must have an inbound WebRTC audio stream').toBeTruthy();
      expect(Number(videoSecond?.bytesReceived)).toBeGreaterThan(Number(videoFirst?.bytesReceived));
      expect(Number(videoSecond?.packetsReceived)).toBeGreaterThan(Number(videoFirst?.packetsReceived));
      expect(Number(videoSecond?.framesDecoded)).toBeGreaterThan(Number(videoFirst?.framesDecoded));
      expect(Number(audioSecond?.bytesReceived)).toBeGreaterThan(Number(audioFirst?.bytesReceived));
      expect(Number(audioSecond?.packetsReceived)).toBeGreaterThan(Number(audioFirst?.packetsReceived));
      expect(Number(audioSecond?.totalAudioEnergy)).toBeGreaterThan(Number(audioFirst?.totalAudioEnergy));
      expect(Number(audioSecond?.totalAudioEnergy)).toBeGreaterThan(0);
      expect(second.currentTime).toBeGreaterThan(first.currentTime);
      expect(second.tracks.some((track) => track.kind === 'video' && track.readyState === 'live')).toBe(true);
      expect(second.tracks.some((track) => track.kind === 'audio' && track.readyState === 'live')).toBe(true);
    }
  });

  test('TEST 4 — remote players visibly and audibly render real media inside AYHAM CINEMA', async () => {
    for (const viewer of [viewerA, viewerB]) {
      const frame = await sampleViewerFrame(viewer.page);
      expect(frame.meanLuma, JSON.stringify(frame)).toBeGreaterThan(8);
      expect(frame.stdDevLuma, JSON.stringify(frame)).toBeGreaterThan(8);
      expect(frame.nonBlackRatio, JSON.stringify(frame)).toBeGreaterThan(0.5);
      expect(frame.meanFrameDiff, JSON.stringify(frame)).toBeGreaterThan(0.0015);

      // The remote element is a live WebRTC MediaStream, so the audio path is verified on
      // the exact stream attached to the element (MediaStreamAudioSourceNode -> AnalyserNode)
      // plus the receiver's real inbound-rtp audio counters. The fixture carries a 440 Hz tone.
      const audio = await measureViewerAudio(viewer.page);
      expect(audio.attached, 'viewer video must have a live MediaStream attached').toBe(true);
      expect(audio.audioTrackCount).toBeGreaterThanOrEqual(1);
      expect(audio.elementMuted).toBe(false);
      expect(audio.elementPaused).toBe(false);
      expect(audio.elementVolume).toBeGreaterThan(0);
      expect(audio.webAudioUsed, `WebAudio probe failed: ${audio.webAudioError ?? 'unknown'}`).toBe(true);
      expect(audio.peakRms, JSON.stringify(audio)).toBeGreaterThan(0.005);
      expect(audio.peakSample, JSON.stringify(audio)).toBeGreaterThan(0.01);
      expect(audio.dominantEnergy).toBeGreaterThan(40);
      expect(audio.dominantHz, JSON.stringify(audio)).toBeGreaterThan(380);
      expect(audio.dominantHz, JSON.stringify(audio)).toBeLessThan(500);

      const statsA = await readPcStats(viewer.page);
      await viewer.page.waitForTimeout(900);
      const statsB = await readPcStats(viewer.page);
      const inboundRows = (stats: { pcs: { inbound?: unknown }[] }) =>
        stats.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
      const audioA = inboundRows(statsA).find((row) => row.kind === 'audio');
      const audioB = inboundRows(statsB).find((row) => row.kind === 'audio');
      expect(audioA, 'viewer must have an inbound audio RTP stream').toBeTruthy();
      expect(audioB, 'viewer must keep receiving inbound audio RTP').toBeTruthy();
      // audioLevel is an instantaneous sample and may legitimately read 0 at the poll
      // instant; cumulative totalAudioEnergy is the stable proof of decoded signal energy.
      expect(Number(audioA?.totalAudioEnergy)).toBeGreaterThan(0.0002);
      expect(Number(audioA?.packetsReceived)).toBeGreaterThan(20);
      expect(Number(audioB?.packetsReceived)).toBeGreaterThan(Number(audioA?.packetsReceived));
      expect(Number(audioB?.totalAudioEnergy)).toBeGreaterThan(Number(audioA?.totalAudioEnergy));
    }
  });

  test('TEST 5 — host pause pauses the logical playback of every remote player', async () => {
    await host.page.getByTestId('host-play-toggle').click();
    await expect(host.page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused', { timeout: 10_000 });
    const hostPaused = await hostTimeline(host.page);
    expect(hostPaused.paused).toBe(true);

    for (const viewer of [viewerA, viewerB]) {
      await waitForViewerStatus(viewer.page, 'paused', 15_000);
      await expect(viewer.page.getByTestId('overlay-paused')).toBeVisible();
      await expect(viewer.page.getByTestId('viewer-player')).toHaveAttribute('data-effective-playing', 'false');
      await expect(viewer.page.getByTestId('viewer-enable-playback')).toHaveCount(0);
    }

    // The live MediaStream is intentionally kept attached so the last frame stays visible.
    const a0 = await viewerTimeline(viewerA.page);
    const b0 = await viewerTimeline(viewerB.page);
    await viewerA.page.waitForTimeout(1400);
    const a1 = await viewerTimeline(viewerA.page);
    const b1 = await viewerTimeline(viewerB.page);

    expect(a0.stream).toBe('attached');
    expect(b0.stream).toBe('attached');
    expect(Math.abs(a1.position - a0.position)).toBeLessThan(0.08);
    expect(Math.abs(b1.position - b0.position)).toBeLessThan(0.08);
    expect(Math.abs(a1.position - hostPaused.position)).toBeLessThan(1.0);
    expect(Math.abs(b1.position - hostPaused.position)).toBeLessThan(1.0);
    expect((await readViewerMedia(viewerA.page)).hasStream).toBe(true);
    expect((await readViewerMedia(viewerB.page)).hasStream).toBe(true);
  });

  test('TEST 6 — host seek is applied to all remote clients and playback resumes in sync', async () => {
    await setRangeValue(host.page, 'host-progress', 12);
    await expect.poll(async () => (await hostTimeline(host.page)).position, { timeout: 10_000 }).toBeGreaterThan(11.5);
    await expect.poll(async () => (await hostTimeline(host.page)).position).toBeLessThan(12.6);
    await expect(host.page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused');

    for (const viewer of [viewerA, viewerB]) {
      await expect.poll(async () => (await viewerTimeline(viewer.page)).position, { timeout: 10_000 }).toBeGreaterThan(11.45);
      await expect.poll(async () => (await viewerTimeline(viewer.page)).position).toBeLessThan(12.6);
      await waitForViewerStatus(viewer.page, 'paused');
    }

    // Resume from the new position and verify all three advance together.
    await host.page.getByTestId('host-play-toggle').click();
    await expect(host.page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'playing', { timeout: 10_000 });
    await waitForViewerStatus(viewerA.page, 'playing', 15_000);
    await waitForViewerStatus(viewerB.page, 'playing', 15_000);

    const hostT0 = await hostTimeline(host.page);
    const a0 = await viewerTimeline(viewerA.page);
    const b0 = await viewerTimeline(viewerB.page);
    expect(hostT0.position).toBeGreaterThan(11.7);
    expect(a0.position).toBeGreaterThan(11.5);
    expect(b0.position).toBeGreaterThan(11.5);

    await host.page.waitForTimeout(1200);
    const a1 = await viewerTimeline(viewerA.page);
    const b1 = await viewerTimeline(viewerB.page);
    expect(a1.position).toBeGreaterThan(a0.position + 0.5);
    expect(b1.position).toBeGreaterThan(b0.position + 0.5);
    expect(Math.abs(a1.position - b1.position)).toBeLessThan(1.2);
    expect(Math.abs(a1.position - b1.position)).toBeLessThan(1.5);
  });

  test('TEST 7 — a late joiner during playback receives live media at the current position, then leaves cleanly', async ({ browser }) => {
    const hostBefore = await hostTimeline(host.page);
    expect(hostBefore.paused).toBe(false);

    const late: ViewerSession = await joinRoomViaUi(browser, host.code, 'Layla', PASSWORD);
    try {
      await expect(late.page.getByTestId('viewer-player')).toHaveAttribute('data-stream', 'attached', { timeout: 60_000 });
      await waitForViewerStatus(late.page, 'playing', 20_000);
      const lateState = await viewerTimeline(late.page);
      const hostNow = await hostTimeline(host.page);
      expect(lateState.position).toBeGreaterThan(11.5);
      expect(lateState.position).toBeLessThan(25);
      expect(Math.abs(lateState.position - hostNow.position)).toBeLessThan(2.0);

      // The first frames of a freshly negotiated live stream can take a moment to decode.
      await expect.poll(async () => (await readViewerMedia(late.page)).videoWidth, { timeout: 15_000 }).toBeGreaterThan(0);
      const media = await readViewerMedia(late.page);
      expect(media.hasStream).toBe(true);
      expect(media.tracks.some((track) => track.kind === 'video' && track.readyState === 'live')).toBe(true);
      expect(media.tracks.some((track) => track.kind === 'audio' && track.readyState === 'live')).toBe(true);
      expect(media.paused).toBe(false);
      expect(media.videoWidth).toBeGreaterThan(0);
      const frame = await sampleViewerFrame(late.page);
      expect(frame.nonBlackRatio, JSON.stringify(frame)).toBeGreaterThan(0.5);
      expect(frame.meanFrameDiff, JSON.stringify(frame)).toBeGreaterThan(0.0015);

      // Participant list shows the late joiner on the host and both existing viewers.
      await expect(host.page.getByTestId('participants-count')).toContainText('4');
      await expect(host.page.getByTestId('participant-row')).toHaveCount(4);
      await expect(host.page.getByTestId('participant-row').filter({ hasText: 'Layla' })).toHaveCount(1);

      // A viewer cannot control playback: there are no playback or source controls in its room.
      await expect(late.page.getByTestId('host-play-toggle')).toHaveCount(0);
      await expect(late.page.getByTestId('host-progress')).toHaveCount(0);
      await expect(late.page.getByTestId('host-file-input')).toHaveCount(0);

      // Clean leave flow.
      await late.page.getByTestId('leave-room').click();
      await expect(late.page.getByTestId('leave-modal')).toBeVisible();
      await late.page.getByTestId('leave-confirm').click();
      await expect(late.page.getByTestId('tab-create')).toBeVisible({ timeout: 15_000 });
      await expect(host.page.getByTestId('participants-count')).toContainText('3', { timeout: 10_000 });
      await expect(host.page.getByTestId('participant-row')).toHaveCount(3);
    } finally {
      await closeQuietly(late.context);
    }
  });

  test('TEST 8 — viewer and host disconnect/reconnect resume the room and restore real media', async () => {
    // --- Viewer reconnect ---
    const aBefore = await readViewerMedia(viewerA.page);
    expect(aBefore.hasStream).toBe(true);
    await viewerA.page.getByTestId('tab-diagnostics').click();
    await expect(viewerA.page.getByTestId('diagnostics-panel')).toBeVisible();
    await viewerA.page.getByTestId('diag-reconnect').click();
    await expect(viewerA.page.getByTestId('reconnecting-banner')).toBeVisible({ timeout: 5_000 });
    await expect(viewerA.page.getByTestId('signaling-status')).toHaveAttribute('data-status', 'reconnecting', { timeout: 5_000 });
    await expect(viewerA.page.getByTestId('reconnecting-banner')).toBeHidden({ timeout: 25_000 });
    await expect(viewerA.page.getByTestId('signaling-status')).toHaveAttribute('data-status', 'live', { timeout: 10_000 });
    await expect(viewerA.page.getByTestId('viewer-player')).toHaveAttribute('data-stream', 'attached', { timeout: 45_000 });
    await waitForViewerStatus(viewerA.page, 'playing', 30_000);

    const hostNow = await hostTimeline(host.page);
    const aReconnected = await viewerTimeline(viewerA.page);
    expect(Math.abs(aReconnected.position - hostNow.position)).toBeLessThan(2.5);
    expect(hostNow.paused).toBe(false);

    // Media must really flow again after the reconnect, not just keep an old frozen frame.
    const aMedia0 = await readViewerMedia(viewerA.page);
    const aStats0 = await readPcStats(viewerA.page);
    await viewerA.page.waitForTimeout(1800);
    const aMedia1 = await readViewerMedia(viewerA.page);
    const aStats1 = await readPcStats(viewerA.page);
    expect(aMedia1.hasStream).toBe(true);
    expect(aMedia1.tracks.some((track) => track.kind === 'video' && track.readyState === 'live')).toBe(true);
    expect(aMedia1.tracks.some((track) => track.kind === 'audio' && track.readyState === 'live')).toBe(true);
    const aIn0 = aStats0.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
    const aIn1 = aStats1.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
    const aVideo0 = aIn0.find((row) => row.kind === 'video');
    const aVideo1 = aIn1.find((row) => row.kind === 'video');
    const aAudio0 = aIn0.find((row) => row.kind === 'audio');
    const aAudio1 = aIn1.find((row) => row.kind === 'audio');
    expect(aVideo1, 'reconnected viewer must receive video RTP again').toBeTruthy();
    expect(aAudio1, 'reconnected viewer must receive audio RTP again').toBeTruthy();
    expect(Number(aVideo1?.framesDecoded)).toBeGreaterThan(Number(aVideo0?.framesDecoded));
    expect(Number(aVideo1?.bytesReceived)).toBeGreaterThan(Number(aVideo0?.bytesReceived));
    expect(Number(aAudio1?.bytesReceived)).toBeGreaterThan(Number(aAudio0?.bytesReceived));
    expect(Number(aAudio1?.packetsReceived)).toBeGreaterThan(Number(aAudio0?.packetsReceived));
    expect(Number(aAudio1?.totalAudioEnergy)).toBeGreaterThan(Number(aAudio0?.totalAudioEnergy));

    // Host's participant list still shows the resumed viewer exactly once.
    await expect(host.page.getByTestId('participant-row').filter({ hasText: 'Maya' })).toHaveCount(1);
    await expect(host.page.getByTestId('participants-count')).toContainText('3');

    // --- Host reconnect ---
    await host.page.getByTestId('tab-diagnostics').click();
    await expect(host.page.getByTestId('diagnostics-panel')).toBeVisible();
    await host.page.getByTestId('diag-reconnect').click();
    await expect(host.page.getByTestId('reconnecting-banner')).toBeVisible({ timeout: 5_000 });

    // Viewers get a clear host-offline state while the host is away.
    await expect(viewerA.page.getByTestId('viewer-player')).toHaveAttribute('data-host-online', 'false', { timeout: 8_000 });
    await expect(viewerA.page.getByTestId('overlay-host-offline')).toBeVisible({ timeout: 8_000 });
    await waitForViewerStatus(viewerA.page, 'host-offline', 8_000);

    // Host comes back: the room, participants and media recover automatically.
    await expect(host.page.getByTestId('reconnecting-banner')).toBeHidden({ timeout: 25_000 });
    await expect(host.page.getByTestId('signaling-status')).toHaveAttribute('data-status', 'live', { timeout: 10_000 });
    for (const viewer of [viewerA, viewerB]) {
      await expect(viewer.page.getByTestId('viewer-player')).toHaveAttribute('data-host-online', 'true', { timeout: 20_000 });
      await expect(viewer.page.getByTestId('overlay-host-offline')).toBeHidden({ timeout: 10_000 });
      await expect(viewer.page.getByTestId('viewer-player')).toHaveAttribute('data-stream', 'attached', { timeout: 45_000 });
      await waitForViewerStatus(viewer.page, 'playing', 45_000);
    }

    const hostAfter = await hostTimeline(host.page);
    expect(hostAfter.paused).toBe(false);
    const bMedia0 = await readViewerMedia(viewerB.page);
    const bStats0 = await readPcStats(viewerB.page);
    await viewerB.page.waitForTimeout(1800);
    const bMedia1 = await readViewerMedia(viewerB.page);
    const bStats1 = await readPcStats(viewerB.page);
    expect(bMedia1.hasStream).toBe(true);
    expect(bMedia1.videoWidth).toBeGreaterThan(0);
    const bIn0 = bStats0.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
    const bIn1 = bStats1.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
    const bVideo0 = bIn0.find((row) => row.kind === 'video');
    const bVideo1 = bIn1.find((row) => row.kind === 'video');
    const bAudio0 = bIn0.find((row) => row.kind === 'audio');
    const bAudio1 = bIn1.find((row) => row.kind === 'audio');
    expect(bVideo1, 'viewer B must receive video RTP again after the host reconnect').toBeTruthy();
    expect(bAudio1, 'viewer B must receive audio RTP again after the host reconnect').toBeTruthy();
    expect(Number(bVideo1?.framesDecoded)).toBeGreaterThan(Number(bVideo0?.framesDecoded));
    expect(Number(bAudio1?.bytesReceived)).toBeGreaterThan(Number(bAudio0?.bytesReceived));
    expect(Number(bAudio1?.totalAudioEnergy)).toBeGreaterThan(Number(bAudio0?.totalAudioEnergy));
    const bAfter = await viewerTimeline(viewerB.page);
    const hostFinal = await hostTimeline(host.page);
    expect(Math.abs(bAfter.position - hostFinal.position)).toBeLessThan(2.5);
    expect(Math.abs((await viewerTimeline(viewerA.page)).position - hostFinal.position)).toBeLessThan(2.5);

    // Participant list is intact, no duplicates after reconnect (the diagnostics tab was open).
    await host.page.getByTestId('tab-participants').click();
    await expect(host.page.getByTestId('participant-row')).toHaveCount(3);
    await viewerA.page.getByTestId('tab-participants').click();
    await expect(viewerA.page.getByTestId('participant-row')).toHaveCount(3);
  });

  test('EXTRA — chat works, host leave closes the room for viewers, and Arabic RTL UI still works', async () => {
    // Chat round-trip inside the same private room.
    await host.page.getByTestId('tab-chat').click();
    await expect(host.page.getByTestId('chat-input')).toBeVisible();
    await host.page.getByTestId('chat-input').fill('Welcome to AYHAM CINEMA');
    await host.page.getByTestId('chat-send').click();
    await viewerA.page.getByTestId('tab-chat').click();
    await expect(viewerA.page.getByTestId('chat-message').filter({ hasText: 'Welcome to AYHAM CINEMA' })).toBeVisible({ timeout: 10_000 });
    await viewerA.page.getByTestId('chat-input').fill('Thanks! Picture and sound are great.');
    await viewerA.page.getByTestId('chat-send').click();
    await expect(host.page.getByTestId('chat-message').filter({ hasText: 'Thanks! Picture and sound are great.' })).toBeVisible({ timeout: 10_000 });

    // Arabic RTL on the live room UI.
    await viewerA.page.getByTestId('tab-participants').click();
    const htmlDirBefore = await viewerA.page.locator('html').getAttribute('dir');
    const toggleTo = htmlDirBefore === 'rtl' ? viewerA.page.getByTestId('lang-en') : viewerA.page.getByTestId('lang-ar');
    await toggleTo.click();
    await expect(viewerA.page.locator('html')).toHaveAttribute('dir', htmlDirBefore === 'rtl' ? 'ltr' : 'rtl');
    await expect(viewerA.page.locator('html')).toHaveAttribute('lang', htmlDirBefore === 'rtl' ? 'en' : 'ar');

    // Host leaves explicitly: viewers see a clear closed-room screen.
    await host.page.getByTestId('leave-room').click();
    await expect(host.page.getByTestId('leave-modal')).toBeVisible();
    await host.page.getByTestId('leave-confirm').click();
    await expect(host.page.getByTestId('tab-create')).toBeVisible({ timeout: 15_000 });

    for (const viewer of [viewerA, viewerB]) {
      await expect(viewer.page.getByTestId('room-closed')).toBeVisible({ timeout: 20_000 });
      await expect(viewer.page.getByTestId('room-closed-reason')).toBeVisible();
      await expect(viewer.page.getByTestId('room-closed-reason')).not.toBeEmpty();
      await expect(viewer.page.getByTestId('closed-home')).toBeVisible();
    }
    // English viewer (Omar) sees the explicit host-closed reason.
    await expect(viewerB.page.getByTestId('room-closed-reason')).toContainText(/host closed/i);
  });
});
