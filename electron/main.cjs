'use strict';

/**
 * AYHAM CINEMA — Windows desktop shell.
 *
 * The Electron renderer only hosts the already-built web client (client/dist).
 * It never exposes Node.js to the page, never captures the screen or desktop,
 * and only loads content from the private app://ayham-cinema origin.
 * Microphone and camera access is granted only to the app origin for the in-room
 * call feature; screen and display capture are always denied.
 */

const { app, BrowserWindow, Menu, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_SCHEME = 'app';
const APP_HOST = 'ayham-cinema';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const CLIENT_DIST = path.join(__dirname, '..', 'client', 'dist');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const ICON_PATH = path.join(__dirname, '..', 'build', 'icon.png');
const DEV_SERVER_URL = process.env.AYHAM_DEV_SERVER_URL || '';

const argv = process.argv.slice(1);
const isSmokeTest = argv.includes('--smoke-test');
const smokeReportArg = argv.find((arg) => arg.startsWith('--smoke-report='));
const smokeReportPath = smokeReportArg ? smokeReportArg.slice('--smoke-report='.length) : '';

// Low-latency remote playback must be able to start without a local click on every track.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      stream: true,
    },
  },
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob: http: https:",
  "connect-src 'self' http: https: ws: wss:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // Screen / desktop capture is never allowed. The web client never asks the browser for
  // screen or display sources, and no display media handler is installed on the session.
  "display-capture 'none'",
  // Microphone / camera are only used by the in-room call feature, and only after the
  // user presses the call / camera button. hardenSession() below grants nothing else.
  "camera 'self'",
  "microphone 'self'",
].join('; ');

const CALL_MEDIA_TYPES = new Set(['audio', 'video']);

/** True only for pages served by this app's own private origin (or the Vite dev server). */
function isTrustedPageUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  if (url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`)) return true;
  if (DEV_SERVER_URL && url.startsWith(DEV_SERVER_URL)) return true;
  return false;
}

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== APP_HOST) {
        return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
      }
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === '/' || pathname === '') pathname = '/index.html';
      const relative = path.normalize(pathname).replace(/^([/\\])+/, '');
      const target = path.resolve(CLIENT_DIST, relative);
      const distRoot = path.resolve(CLIENT_DIST) + path.sep;
      if (!target.startsWith(distRoot)) {
        return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      }
      let filePath = target;
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        // SPA fallback: unknown non-asset paths (routes are hash-based) serve index.html.
        if (path.extname(relative)) {
          return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
        }
        filePath = path.join(CLIENT_DIST, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      const data = await fs.promises.readFile(filePath);
      const headers = {
        'content-type': MIME_TYPES[ext] || 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': filePath.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
      };
      if (ext === '.html') {
        headers['content-security-policy'] = APP_CSP;
        headers['x-frame-options'] = 'DENY';
      }
      return new Response(data, { status: 200, headers });
    } catch (error) {
      console.error('[AYHAM CINEMA] Protocol handler error:', error);
      return new Response('Internal error', { status: 500, headers: { 'content-type': 'text/plain' } });
    }
  });
}

function hardenSession() {
  const ses = session.defaultSession;
  // Allow ONLY microphone/camera (`media`) for the app's own trusted page — the in-room
  // voice/video call. Every other permission (display-capture, notifications, geolocation,
  // midi, clipboard-read, ...) and every other origin is denied.
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission !== 'media') return callback(false);
    if (!isTrustedPageUrl(webContents?.getURL?.() ?? '')) return callback(false);
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
    // Reject display/screen sources and empty requests; only audio and/or video tracks.
    if (types.length === 0 || !types.every((type) => CALL_MEDIA_TYPES.has(type))) return callback(false);
    return callback(true);
  });
  ses.setPermissionCheckHandler((webContents, permission, _requestingOrigin, details) => {
    if (permission !== 'media') return false;
    if (!isTrustedPageUrl(webContents?.getURL?.() ?? '')) return false;
    const mediaType = details?.mediaType;
    if (mediaType && !CALL_MEDIA_TYPES.has(mediaType)) return false;
    return true;
  });
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (event) => {
    // The app never downloads files.
    event.preventDefault();
  });
}

function isAllowedNavigation(urlString) {
  try {
    const url = new URL(urlString);
    if (DEV_SERVER_URL && urlString.startsWith(DEV_SERVER_URL)) return true;
    return url.protocol === `${APP_SCHEME}:` && url.host === APP_HOST;
  } catch {
    return false;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1000,
    minHeight: 660,
    show: false,
    backgroundColor: '#04050c',
    title: 'AYHAM CINEMA',
    autoHideMenuBar: true,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: [`--ayham-version=${app.getVersion()}`],
    },
  });

  win.once('ready-to-show', () => {
    if (!isSmokeTest) win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    // External links open in the user's default browser; nothing opens inside Electron.
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) event.preventDefault();
  });

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[AYHAM CINEMA] Renderer process gone:', details.reason);
  });

  const loadPromise = DEV_SERVER_URL
    ? win.loadURL(DEV_SERVER_URL)
    : win.loadURL(`${APP_ORIGIN}/index.html`);

  loadPromise.catch((error) => {
    console.error('[AYHAM CINEMA] Failed to load the interface:', error);
  });

  return win;
}

async function runSmokeTest(win) {
  const timeout = setTimeout(() => {
    console.error('SMOKE_RESULT ' + JSON.stringify({ ok: false, error: 'timeout' }));
    app.exit(2);
  }, 25_000);

  try {
    await new Promise((resolve) => {
      if (!win.webContents.isLoading()) return resolve(undefined);
      win.webContents.once('did-finish-load', () => resolve(undefined));
      setTimeout(resolve, 12_000);
    });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const info = await win.webContents.executeJavaScript(`(() => {
      const root = document.getElementById('root');
      const title = document.title;
      const text = root ? (root.innerText || '').slice(0, 600) : '';
      return {
        title,
        href: location.href,
        origin: location.origin,
        hasRoot: Boolean(root),
        hasCreateForm: Boolean(document.querySelector('[data-testid="create-name"]')),
        hasCreateButton: Boolean(document.querySelector('[data-testid="create-submit"]')),
        brandVisible: (root ? root.innerText : '').includes('AYHAM'),
        desktop: window.ayhamDesktop ? { isDesktop: window.ayhamDesktop.isDesktop, appVersion: window.ayhamDesktop.appVersion, platform: window.ayhamDesktop.platform } : null,
        nodeExposed: typeof window.require !== 'undefined' || typeof window.process !== 'undefined',
        textPreview: text.replace(/\\s+/g, ' ').slice(0, 220),
      };
    })()`);
    clearTimeout(timeout);
    const result = { ok: Boolean(info && info.hasRoot && info.hasCreateForm && info.desktop && info.desktop.isDesktop && !info.nodeExposed), ...info, version: app.getVersion() };
    console.log('SMOKE_RESULT ' + JSON.stringify(result));
    if (smokeReportPath) fs.writeFileSync(smokeReportPath, JSON.stringify(result, null, 2), 'utf8');
    app.exit(result.ok ? 0 : 1);
  } catch (error) {
    clearTimeout(timeout);
    const result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    console.log('SMOKE_RESULT ' + JSON.stringify(result));
    if (smokeReportPath) fs.writeFileSync(smokeReportPath, JSON.stringify(result, null, 2), 'utf8');
    app.exit(1);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const existing = BrowserWindow.getAllWindows()[0];
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    registerAppProtocol();
    hardenSession();

    if (!DEV_SERVER_URL && !fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
      console.error('[AYHAM CINEMA] client/dist is missing. Run "npm run build" first.');
    }

    const win = createWindow();
    if (isSmokeTest) {
      void runSmokeTest(win);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
