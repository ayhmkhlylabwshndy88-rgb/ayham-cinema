#!/usr/bin/env node
/**
 * Tiny HTTP server used only by the automated tests to exercise direct video URL handling:
 *   /video.mp4     -> real MP4 with permissive CORS headers (positive path)
 *   /no-cors.mp4   -> the same MP4 without any CORS header (must fail with a clear error)
 *   /watch.html    -> a normal HTML page (not a direct video; must be rejected clearly)
 *   /watch         -> extension-less HTML page with CORS (preflight catches text/html)
 *   /clapperboard.mp4 -> .mp4-looking URL that actually returns JSON (preflight is skipped for .mp4,
 *                      the media element fails, diagnosis reports the real problem)
 * Never used in production.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'ayham-test.mp4');
const PORT = Number(process.env.HELPER_PORT || 4100);
const HOST = process.env.HELPER_HOST || '127.0.0.1';

const pageHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Not a video · test page</title></head>
<body><h1>This is a web page, not a direct video file</h1><video src="/video.mp4" controls></video></body></html>`;

function corsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
}

function serveVideo(req, res, { cors }) {
  if (cors) corsHeaders(res);
  if (!fs.existsSync(FIXTURE)) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Fixture missing: run npm run fixtures');
    return;
  }
  const stat = fs.statSync(FIXTURE);
  const total = stat.size;
  const rangeHeader = req.headers.range;
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const start = match[1] === '' ? Math.max(0, total - Number(match[2] || 0)) : Number(match[1]);
    const end = match[1] !== '' && match[2] !== '' ? Math.min(Number(match[2]), total - 1) : total - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(FIXTURE, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { 'Content-Length': total });
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(FIXTURE).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    corsHeaders(res);
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Range' });
    res.end();
    return;
  }

  if (pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, fixture: fs.existsSync(FIXTURE) }));
    return;
  }
  if (pathname === '/video.mp4' || pathname === '/video-cors.mp4') {
    serveVideo(req, res, { cors: true });
    return;
  }
  if (pathname === '/no-cors.mp4') {
    serveVideo(req, res, { cors: false });
    return;
  }
  if (pathname === '/watch.html' || pathname === '/watch') {
    corsHeaders(res);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(pageHtml);
    return;
  }
  if (pathname === '/json-not-video.mp4') {
    corsHeaders(res);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'I am JSON pretending to be an mp4' }));
    return;
  }
  if (pathname === '/redirect-to-video') {
    // A CORS-enabled host sends CORS headers on the redirect response itself.
    corsHeaders(res);
    res.writeHead(302, { location: '/video.mp4' });
    res.end();
    return;
  }
  if (pathname === '/redirect-to-watch') {
    corsHeaders(res);
    res.writeHead(302, { location: '/watch' });
    res.end();
    return;
  }
  if (pathname === '/not-found.mp4') {
    // CORS-enabled server, but the file is missing: diagnosis can read the 404 status.
    corsHeaders(res);
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('missing');
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
});

server.listen(PORT, HOST, () => {
  console.log(`[helper-server] listening on http://${HOST}:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
