#!/usr/bin/env node
/**
 * Generates the real H.264/AAC MP4 fixture used by the end-to-end tests.
 * The video is a moving test pattern with a 440 Hz tone, so tests can verify
 * actual decoded frames and audio energy on remote WebRTC receivers.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'tests', 'fixtures');
const OUT_FILE = path.join(OUT_DIR, 'ayham-test.mp4');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const DURATION = Number(process.env.FIXTURE_SECONDS || 48);

fs.mkdirSync(OUT_DIR, { recursive: true });

const args = [
  '-y',
  '-hide_banner',
  '-loglevel', 'error',
  '-f', 'lavfi',
  '-i', `testsrc2=size=640x360:rate=30:duration=${DURATION}`,
  '-f', 'lavfi',
  '-i', `sine=frequency=440:sample_rate=48000:duration=${DURATION}`,
  '-filter:a', 'volume=0.35,afade=t=in:st=0:d=0.2,afade=t=out:st=' + (DURATION - 0.5) + ':d=0.5',
  '-c:v', 'libx264',
  '-preset', 'veryfast',
  '-profile:v', 'main',
  '-level', '3.1',
  '-pix_fmt', 'yuv420p',
  '-b:v', '1200k',
  '-maxrate', '1600k',
  '-bufsize', '2400k',
  '-g', '60',
  '-c:a', 'aac',
  '-b:a', '128k',
  '-ar', '48000',
  '-ac', '2',
  '-movflags', '+faststart',
  '-t', String(DURATION),
  OUT_FILE,
];

console.log('[fixtures] Generating', OUT_FILE);
const result = spawnSync(FFMPEG, args, { stdio: 'inherit' });

if (result.error || result.status !== 0) {
  console.error('[fixtures] FFmpeg failed. Install FFmpeg and make sure "ffmpeg" is on PATH, or set FFMPEG_PATH.');
  if (result.error) console.error(result.error.message);
  process.exit(result.status || 1);
}

const stat = fs.statSync(OUT_FILE);
console.log(`[fixtures] Ready: ${OUT_FILE} (${(stat.size / 1024).toFixed(1)} KB, ${DURATION}s)`);
