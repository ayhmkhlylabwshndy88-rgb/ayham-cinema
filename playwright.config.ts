import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.AYHAM_TEST_PORT || 3210);
const HELPER_PORT = Number(process.env.AYHAM_HELPER_PORT || 4100);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 150_000,
  expect: { timeout: 25_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: false,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }], ['json', { outputFile: 'test-results/results.json' }]],
  outputDir: 'test-results/artifacts',
  use: {
    baseURL: BASE_URL,
    channel: 'chrome',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
    locale: 'en-US',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: {
      // Playwright adds --mute-audio by default. A muted browser produces no audio
      // samples for captureStream(), so the real audio-track test needs real output.
      ignoreDefaultArgs: ['--mute-audio'],
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--no-default-browser-check',
        // Deterministic headless media pipeline: without this, hardware video decode in
        // headless Chrome on hybrid-GPU laptops can stall the host's local player once two
        // viewers connect, which would fail the RTP tests for reasons unrelated to the app.
        '--disable-gpu',
        // Deterministic synthetic microphone/camera for in-room call tests. The fake UI
        // auto-accepts the getUserMedia prompt; no real hardware is touched.
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
      ],
    },
  },
  webServer: [
    {
      command: 'node server/dist/index.js',
      url: `${BASE_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(PORT),
        CLIENT_ORIGINS: '',
        STUN_URLS: 'stun:stun.l.google.com:19302',
        TURN_URLS: '',
        TURN_SECRET: '',
        TURN_USERNAME: '',
        TURN_CREDENTIAL: '',
      },
    },
    {
      command: 'node scripts/test-helper-server.mjs',
      url: `http://127.0.0.1:${HELPER_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        HELPER_HOST: '127.0.0.1',
        HELPER_PORT: String(HELPER_PORT),
      },
    },
  ],
});
