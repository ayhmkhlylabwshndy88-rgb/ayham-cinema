import { expect, test, type Page } from '@playwright/test';
import {
  closeQuietly,
  createRoomViaUi,
  joinRoomViaUi,
  loadFixtureOnHost,
  readPcStats,
  readViewerMedia,
  waitForViewerStatus,
  type CoreRoom,
} from './helpers';

const HELPER = `http://127.0.0.1:${process.env.AYHAM_HELPER_PORT || 4100}`;
const PASSWORD = 'cinema-pass-1';

async function openUrlPanel(page: Page): Promise<void> {
  const urlInput = page.getByTestId('url-input');
  if (await urlInput.isVisible().catch(() => false)) return;
  const changeSource = page.getByTestId('host-change-source');
  if (await changeSource.isVisible().catch(() => false)) {
    await changeSource.click();
  }
  await page.getByTestId('source-tab-url').click();
  await expect(urlInput).toBeVisible({ timeout: 10_000 });
}

async function submitUrl(page: Page, url: string): Promise<void> {
  await openUrlPanel(page);
  await page.getByTestId('url-input').fill(url);
  await page.getByTestId('url-load').click();
}

/**
 * Asserts a clear, translated, user-facing error is shown for a rejected source,
 * that the technical detail names the real cause, and that nothing was captured.
 */
async function expectSourceError(page: Page, code: string, messagePattern: RegExp): Promise<void> {
  const box = page.getByTestId('source-error');
  await expect(box).toBeVisible({ timeout: 40_000 });
  await expect(box).toHaveAttribute('role', 'alert');
  const message = page.getByTestId('source-error-message');
  await expect(message).toContainText(messagePattern);
  // The headline message must be human text, never a raw internal code.
  await expect(message).not.toContainText(code);

  // Technical details stay available but are not required to understand the error.
  await box.locator('summary').evaluate((el) => {
    const details = el.closest('details');
    if (details) details.open = true;
  });
  await expect(page.getByTestId('source-error-detail')).toBeVisible();
  await expect(page.getByTestId('source-error-detail')).toContainText(code);

  // The host is back in a safe empty state: no tracks, no captured stream, no playback.
  await expect(page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'idle');
  await expect(page.getByTestId('host-tracks')).toHaveCount(0);
  const probe = await readPcStats(page);
  expect(probe.capturedTracks, 'a rejected source must not leave captured tracks behind').toEqual([]);
}

test.describe.serial('AYHAM CINEMA — direct URL validation and error handling', () => {
  test('rejects invalid URLs, web pages, CORS-restricted media and 404s with clear errors', async ({ browser }) => {
    const host: CoreRoom = await createRoomViaUi(browser, {
      hostName: 'Ayham',
      title: 'URL Diagnostics',
      password: PASSWORD,
    });
    const page = host.page;
    try {
      await openUrlPanel(page);
      await expect(page.getByTestId('url-input')).toBeVisible();

      // 1) Not a URL at all — rejected locally before any network request.
      await submitUrl(page, 'this is not a url');
      await expectSourceError(page, 'INVALID_URL', /not a valid URL/i);

      // 2) Unsupported scheme — only http(s) is accepted.
      await submitUrl(page, 'ftp://example.com/movie.mp4');
      await expectSourceError(page, 'UNSUPPORTED_URL_SCHEME', /Only http:\/\/ and https:\/\//i);

      // 3) A normal web page URL ending in .html — rejected before loading.
      await submitUrl(page, `${HELPER}/watch.html`);
      await expectSourceError(page, 'NOT_DIRECT_VIDEO', /not a direct video file/i);

      // 4) An extension-less web page — detected by the CORS preflight (Content-Type: text/html).
      await submitUrl(page, `${HELPER}/watch`);
      await expectSourceError(page, 'NOT_DIRECT_VIDEO', /not a direct video file/i);

      // 5) A URL that looks like an .mp4 but returns JSON — diagnosed after the media element fails.
      await submitUrl(page, `${HELPER}/json-not-video.mp4`);
      await expectSourceError(page, 'NOT_DIRECT_VIDEO', /not a direct video file/i);

      // 6) A missing file — diagnosed as a 404 load failure.
      await submitUrl(page, `${HELPER}/not-found.mp4`);
      await expectSourceError(page, 'SOURCE_LOAD_FAILED', /could not be loaded by the video player/i);

      // 7) A real MP4 served WITHOUT CORS headers — the browser refuses to load/capture it.
      await submitUrl(page, `${HELPER}/no-cors.mp4`);
      await expectSourceError(page, 'CORS_OR_BLOCKED_MEDIA', /cross-origin access|CORS/i);

      // 8) A redirect that ends at a web page — still rejected as not a direct video.
      await submitUrl(page, `${HELPER}/redirect-to-watch`);
      await expectSourceError(page, 'NOT_DIRECT_VIDEO', /not a direct video file/i);

      // 9) The error panel can be dismissed and the user can retry with another source.
      await page.getByTestId('source-error').getByRole('button', { name: /Try another source/i }).click();
      await expect(page.getByTestId('source-error')).toHaveCount(0);
      await expect(page.getByTestId('url-input')).toBeVisible();
    } finally {
      await closeQuietly(host.context);
    }
  });

  test('captures a CORS-enabled direct video URL and streams it live to a remote viewer', async ({ browser }) => {
    const host: CoreRoom = await createRoomViaUi(browser, {
      hostName: 'Ayham',
      title: 'Direct URL Screening',
      password: PASSWORD,
    });
    let viewerContext: Awaited<ReturnType<typeof joinRoomViaUi>>['context'] | null = null;
    try {
      const page = host.page;
      await submitUrl(page, `${HELPER}/video.mp4`);
      await expect(page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused', { timeout: 45_000 });
      await expect(page.getByTestId('host-tracks')).toContainText('1 video');
      await expect(page.getByTestId('host-tracks')).toContainText('1 audio');
      const hostSrc = await page
        .getByTestId('host-video')
        .evaluate((el) => (el as HTMLVideoElement).src);
      expect(hostSrc).toBe(`${HELPER}/video.mp4`);

      const viewer = await joinRoomViaUi(browser, host.code, 'Noor', PASSWORD);
      viewerContext = viewer.context;
      await expect(viewer.page.getByTestId('viewer-player')).toHaveAttribute('data-stream', 'attached', { timeout: 60_000 });
      await waitForViewerStatus(viewer.page, 'paused');

      await page.getByTestId('host-play-toggle').click();
      await expect(page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'playing', { timeout: 15_000 });
      await waitForViewerStatus(viewer.page, 'playing', 20_000);

      // The remote player receives real decoded video frames from the URL-backed source.
      await expect
        .poll(async () => (await readViewerMedia(viewer.page)).videoWidth, { timeout: 20_000 })
        .toBeGreaterThan(0);
      const before = await readPcStats(viewer.page);
      await viewer.page.waitForTimeout(1600);
      const after = await readPcStats(viewer.page);
      const inbound = (stats: { pcs: { inbound?: unknown }[] }) =>
        stats.pcs.flatMap((pc) => (pc.inbound as Record<string, unknown>[]) ?? []);
      const videoBefore = inbound(before).find((row) => row.kind === 'video');
      const videoAfter = inbound(after).find((row) => row.kind === 'video');
      const audioAfter = inbound(after).find((row) => row.kind === 'audio');
      expect(videoBefore, 'viewer must receive a video RTP stream from the URL source').toBeTruthy();
      expect(videoAfter).toBeTruthy();
      expect(audioAfter, 'viewer must receive an audio RTP stream from the URL source').toBeTruthy();
      expect(Number(videoAfter?.framesDecoded)).toBeGreaterThan(Number(videoBefore?.framesDecoded));
      expect(Number(videoAfter?.bytesReceived)).toBeGreaterThan(Number(videoBefore?.bytesReceived));
      expect(Number(audioAfter?.packetsReceived)).toBeGreaterThan(20);
    } finally {
      await closeQuietly(viewerContext);
      await closeQuietly(host.context);
    }
  });

  test('follows a redirect to a CORS-enabled direct video and a local file still works afterwards', async ({ browser }) => {
    const host: CoreRoom = await createRoomViaUi(browser, {
      hostName: 'Ayham',
      title: 'Redirect & Recovery',
      password: PASSWORD,
    });
    try {
      const page = host.page;
      await submitUrl(page, `${HELPER}/redirect-to-video`);
      await expect(page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused', { timeout: 45_000 });
      await expect(page.getByTestId('host-tracks')).toContainText('1 video');
      await expect(page.getByTestId('host-tracks')).toContainText('1 audio');

      // Switching back from a URL source to a local file must cleanly re-capture the file.
      await page.getByTestId('host-change-source').click();
      await expect(page.getByTestId('source-tab-file')).toBeVisible({ timeout: 10_000 });
      await loadFixtureOnHost(page);
      await expect(page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused');
      const localSrc = await page.getByTestId('host-video').evaluate((el) => (el as HTMLVideoElement).src);
      expect(localSrc.startsWith('blob:')).toBe(true);
    } finally {
      await closeQuietly(host.context);
    }
  });
});
