import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

// Load .env from the project root, then from server/.env (without overriding existing vars).
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

function intEnv(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < min) return fallback;
  return value;
}

function listEnv(name: string, fallback: string[] = []): string[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const nodeEnv = process.env.NODE_ENV ?? 'development';

export const config = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  host: process.env.HOST ?? '0.0.0.0',
  port: intEnv('PORT', 3001, 1),
  trustProxy: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',

  /** Extra browser origins allowed to call the API / open sockets (comma separated). */
  clientOrigins: listEnv('CLIENT_ORIGINS'),
  /** Default local dev origins are always permitted in non-production runs. */
  devOrigins: [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
  ],
  /** Electron renderer runs from this custom scheme. */
  electronOrigins: ['app://ayham-cinema'],

  roomCodeLength: 6,
  maxRooms: intEnv('MAX_ROOMS', 500, 1),
  maxRoomParticipants: intEnv('MAX_ROOM_PARTICIPANTS', 8, 2),
  roomTtlMs: intEnv('ROOM_TTL_MS', 6 * 60 * 60 * 1000, 60_000),
  viewerGraceMs: intEnv('VIEWER_GRACE_MS', 30_000, 1_000),
  hostGraceMs: intEnv('HOST_GRACE_MS', 120_000, 5_000),
  chatHistoryLimit: 80,
  chatMaxLength: 500,

  rateLimits: {
    createRoom: { windowMs: 10 * 60 * 1000, limit: 30 },
    roomLookup: { windowMs: 60 * 1000, limit: 120 },
    chat: { windowMs: 5_000, limit: 6 },
    signalBurst: 140,
    signalRefillPerSecond: 45,
    failedJoin: { windowMs: 60_000, limit: 8 },
  },

  stunUrls: listEnv('STUN_URLS', [
    'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun.cloudflare.com:3478',
  ]),
  turnUrls: listEnv('TURN_URLS'),
  /** Preferred: coturn `use-auth-secret` (TURN REST API) shared secret. Never sent to clients. */
  turnSecret: process.env.TURN_SECRET ?? '',
  /** Fallback: static TURN credentials supplied at runtime via environment variables. */
  turnUsername: process.env.TURN_USERNAME ?? '',
  turnCredential: process.env.TURN_CREDENTIAL ?? '',
  turnTtlSeconds: intEnv('TURN_TTL_SECONDS', 3600, 60),

  clientDist: process.env.CLIENT_DIST
    ? path.resolve(process.env.CLIENT_DIST)
    : path.join(ROOT_DIR, 'client', 'dist'),
  rootDir: ROOT_DIR,
};

export type AppConfig = typeof config;

export function validateConfig(): string[] {
  const warnings: string[] = [];
  if (config.turnUrls.length > 0 && !config.turnSecret && !(config.turnUsername && config.turnCredential)) {
    warnings.push('TURN_URLS is set but neither TURN_SECRET nor TURN_USERNAME/TURN_CREDENTIAL is configured; TURN will be disabled.');
  }
  if (config.turnSecret && config.turnUrls.length === 0) {
    warnings.push('TURN_SECRET is set but TURN_URLS is empty; TURN will be disabled.');
  }
  if (!config.turnUrls.length) {
    warnings.push('No TURN relay configured. Host-to-viewer WebRTC works on most home networks via STUN, but symmetric NAT / strict corporate networks may fail to connect.');
  }
  if (config.isProduction && config.clientOrigins.length === 0) {
    warnings.push('CLIENT_ORIGINS is empty in production. Only same-origin and Electron (app://ayham-cinema) requests are allowed.');
  }
  return warnings;
}
