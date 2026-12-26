import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { Server, type Socket } from 'socket.io';
import { ZodError } from 'zod';
import { config, validateConfig } from './config.js';
import { buildIceServers, describeIce } from './ice.js';
import { AppError, RoomManager, socketRoom } from './rooms.js';
import type { Participant, Room } from './types.js';
import {
  callJoinSchema,
  callMediaSchema,
  chatSendSchema,
  createRoomSchema,
  displayNameSchema,
  firstIssue,
  joinRoomSchema,
  leaveSchema,
  playbackUpdateSchema,
  roomCodeSchema,
  rtcSignalSchema,
} from './validation.js';

const startedAt = Date.now();
const log = (...args: unknown[]) => console.log(`[${new Date().toISOString()}]`, ...args);

/* -------------------------------------------------------------------------- */
/* Origin policy                                                              */
/* -------------------------------------------------------------------------- */

const staticAllowedOrigins = new Set<string>([
  ...config.clientOrigins,
  ...config.electronOrigins,
  ...(config.isProduction ? [] : config.devOrigins),
]);

function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  // Native / same-process clients (e.g. socket.io-client in tests) send no Origin.
  if (!origin) return true;
  if (staticAllowedOrigins.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (host && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host.toLowerCase() === host.toLowerCase()) {
      return true; // same-origin deployment
    }
  } catch {
    // Malformed Origin header -> reject.
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Express app                                                                */
/* -------------------------------------------------------------------------- */

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        mediaSrc: ["'self'", 'blob:', 'http:', 'https:'],
        connectSrc: ["'self'", 'http:', 'https:', 'ws:', 'wss:'],
        workerSrc: ["'self'", 'blob:'],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        // The movie is captured from the host's player, never from the screen.
        displayCapture: ["'none'"],
        // Camera and microphone are requested by the page itself (same origin) only when
        // a participant explicitly starts a voice/video call from their room.
        camera: ["'self'"],
        microphone: ["'self'"],
        // Helmet adds upgrade-insecure-requests by default. The server commonly runs behind
        // a TLS-terminating proxy or on a LAN over plain HTTP, and that directive makes
        // Chromium rewrite plain-HTTP redirects of direct video URLs to https://, which
        // breaks valid CORS-enabled video hosts during development and on local networks.
        // Mixed content on an HTTPS deployment is already blocked/upgraded by the browser.
        upgradeInsecureRequests: null,
      },
    },
    // HSTS is only meaningful over HTTPS; browsers ignore it when served over plain HTTP.
    strictTransportSecurity: config.isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
  }),
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      return callback(null, staticAllowedOrigins.has(origin));
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    maxAge: 600,
  }),
);
app.use(express.json({ limit: '32kb' }));

const apiLimiter = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED' } }),
});

const createRoomLimiter = rateLimit({
  windowMs: config.rateLimits.createRoom.windowMs,
  limit: config.rateLimits.createRoom.limit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED' } }),
});

const lookupLimiter = rateLimit({
  windowMs: config.rateLimits.roomLookup.windowMs,
  limit: config.rateLimits.roomLookup.limit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED' } }),
});

/* -------------------------------------------------------------------------- */
/* HTTP + Socket.IO server                                                    */
/* -------------------------------------------------------------------------- */

const server = http.createServer(app);
const io = new Server(server, {
  serveClient: false,
  cors: {
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      return callback(null, staticAllowedOrigins.has(origin));
    },
    methods: ['GET', 'POST'],
  },
  allowRequest(req, callback) {
    if (isAllowedOrigin(req.headers.origin, req.headers.host)) return callback(null, true);
    log('Rejected socket handshake from origin', req.headers.origin);
    return callback('Origin not allowed', false);
  },
  pingInterval: 10_000,
  pingTimeout: 8_000,
  connectTimeout: 15_000,
  maxHttpBufferSize: 1_000_000,
  transports: ['websocket', 'polling'],
});

const rooms = new RoomManager(io);

/* -------------------------------------------------------------------------- */
/* REST API                                                                   */
/* -------------------------------------------------------------------------- */

app.get('/api/health', apiLimiter, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    service: 'ayham-cinema-signaling',
    version: '1.0.0',
    rooms: rooms.roomCount,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    time: Date.now(),
  });
});

app.get('/api/ice', apiLimiter, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, data: buildIceServers() });
});

app.post('/api/rooms', createRoomLimiter, (req, res, next) => {
  try {
    const input = createRoomSchema.parse(req.body);
    const { room, host, resumeToken } = rooms.createRoom(input);
    res.status(201).json({
      ok: true,
      data: {
        room: {
          code: room.code,
          title: room.title,
          locked: Boolean(room.passwordHash),
          maxParticipants: room.maxParticipants,
        },
        host: {
          participantId: host.id,
          displayName: host.displayName,
          resumeToken,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/rooms/:code', lookupLimiter, (req, res, next) => {
  try {
    const code = roomCodeSchema.parse(req.params.code);
    const room = rooms.get(code);
    if (!room) throw new AppError('ROOM_NOT_FOUND', 'Room not found');
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      data: {
        code: room.code,
        title: room.title,
        locked: Boolean(room.passwordHash),
        hostOnline: rooms.isHostOnline(room),
        participantCount: room.participants.size,
        maxParticipants: room.maxParticipants,
      },
    });
  } catch (error) {
    next(error);
  }
});

/* -------------------------------------------------------------------------- */
/* Static frontend (production single-origin deployment)                      */
/* -------------------------------------------------------------------------- */

const indexHtml = path.join(config.clientDist, 'index.html');
if (fs.existsSync(indexHtml)) {
  app.use(
    express.static(config.clientDist, {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
} else {
  app.get('/', (_req, res) => {
    res
      .status(503)
      .type('text/plain')
      .send('AYHAM CINEMA signaling server is running. Frontend build not found — run "npm run build" or use the Vite dev server.');
  });
}

app.use('/api', (_req, res) => {
  res.status(404).json({ ok: false, error: { code: 'NOT_FOUND' } });
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ZodError) {
    return res.status(400).json({ ok: false, error: { code: 'INVALID_INPUT', message: firstIssue(error) } });
  }
  if (error instanceof AppError) {
    const status = error.code === 'SERVER_BUSY' ? 503 : error.code === 'ROOM_NOT_FOUND' ? 404 : 400;
    return res.status(status).json({ ok: false, error: { code: error.code, message: error.message } });
  }
  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ ok: false, error: { code: 'INVALID_JSON' } });
  }
  log('Unhandled HTTP error:', error instanceof Error ? error.message : error);
  return res.status(500).json({ ok: false, error: { code: 'INTERNAL_ERROR' } });
});

/* -------------------------------------------------------------------------- */
/* Socket.IO signaling                                                        */
/* -------------------------------------------------------------------------- */

class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
  ) {
    this.tokens = capacity;
    this.last = Date.now();
  }
  consume(cost = 1): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.refillPerSecond);
    this.last = now;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}

interface SocketState {
  roomCode?: string;
  participantId?: string;
  signalBucket: TokenBucket;
  chatBucket: TokenBucket;
  failedJoinBucket: TokenBucket;
}

type Ack = (response: { ok: true; data?: unknown } | { ok: false; error: { code: string; message?: string } }) => void;

function toPublicError(error: unknown, context: string): { code: string; message?: string } {
  if (error instanceof AppError) return { code: error.code, message: error.message };
  if (error instanceof ZodError) return { code: 'INVALID_INPUT', message: firstIssue(error) };
  log(`Unhandled socket error (${context}):`, error instanceof Error ? error.message : error);
  return { code: 'INTERNAL_ERROR' };
}

function getMembership(socket: Socket): { room: Room; participant: Participant } {
  const state = socket.data as SocketState;
  if (!state.roomCode || !state.participantId) throw new AppError('NOT_IN_ROOM');
  const room = rooms.get(state.roomCode);
  if (!room || room.closed) throw new AppError('ROOM_NOT_FOUND');
  const participant = room.participants.get(state.participantId);
  if (!participant) throw new AppError('NOT_IN_ROOM');
  return { room, participant };
}

function parseAck<T>(schema: { safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: ZodError } }, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new AppError('INVALID_INPUT', firstIssue(parsed.error));
  return parsed.data;
}

io.on('connection', (socket) => {
  socket.data = {
    signalBucket: new TokenBucket(config.rateLimits.signalBurst, config.rateLimits.signalRefillPerSecond),
    chatBucket: new TokenBucket(config.rateLimits.chat.limit, config.rateLimits.chat.limit / (config.rateLimits.chat.windowMs / 1000)),
    failedJoinBucket: new TokenBucket(config.rateLimits.failedJoin.limit, config.rateLimits.failedJoin.limit / (config.rateLimits.failedJoin.windowMs / 1000)),
  } satisfies SocketState;
  const state = socket.data as SocketState;

  const fail = (ack: unknown, error: unknown, context: string) => {
    const pub = toPublicError(error, context);
    if (typeof ack === 'function') (ack as Ack)({ ok: false, error: pub });
    else if (pub.code !== 'INVALID_INPUT') socket.emit('app:error', pub);
  };

  const consumeSignal = (ack: unknown): boolean => {
    if (state.signalBucket.consume(1)) return true;
    if (typeof ack === 'function') (ack as Ack)({ ok: false, error: { code: 'RATE_LIMITED' } });
    return false;
  };

  socket.on('ping:time', (payload, ack) => {
    const t0 = payload && typeof payload.t0 === 'number' ? payload.t0 : 0;
    if (typeof ack === 'function') ack({ t0, serverTime: Date.now() });
  });

  socket.on('room:join', (payload, ack) => {
    try {
      const input = parseAck(joinRoomSchema, payload);
      if (state.roomCode) throw new AppError('ALREADY_IN_ROOM');
      const room = rooms.get(input.roomCode);
      if (!room) throw new AppError('ROOM_NOT_FOUND');

      let participant: Participant;
      let newResumeToken: string | undefined;
      let isNew = false;

      if (input.resumeToken) {
        const found = rooms.findByResumeToken(room, input.resumeToken);
        if (!found) throw new AppError('INVALID_TOKEN');
        participant = found;
      } else {
        // Only viewers can join without a token. The host credential is issued by POST /api/rooms.
        if (room.passwordHash) {
          if (!state.failedJoinBucket.consume(1)) throw new AppError('RATE_LIMITED');
          if (!input.password || !rooms.verifyPassword(room, input.password)) {
            throw new AppError('INVALID_PASSWORD');
          }
        }
        let name: string;
        try {
          name = displayNameSchema.parse(input.displayName);
        } catch {
          throw new AppError('INVALID_NAME');
        }
        const created = rooms.createViewer(room, name);
        participant = created.participant;
        newResumeToken = created.resumeToken;
        isNew = true;
      }

      const { resumed, replacedSocketId } = rooms.attachSocket(room, participant, socket.id);
      state.roomCode = room.code;
      state.participantId = participant.id;
      socket.join(socketRoom(room.code));

      if (replacedSocketId) {
        // A replaced tab can no longer carry call media: drop the participant from the
        // call roster before the new tab receives its join ack (which includes the roster).
        if (rooms.leaveCall(room, participant.id)) rooms.broadcastCall(room);
        const old = io.sockets.sockets.get(replacedSocketId);
        if (old) {
          old.emit('session:replaced');
          old.leave(socketRoom(room.code));
          old.data = {
            signalBucket: state.signalBucket,
            chatBucket: state.chatBucket,
            failedJoinBucket: state.failedJoinBucket,
          } satisfies SocketState;
          old.disconnect(true);
        }
      }

      const publicParticipant = rooms.toPublicParticipant(participant);
      const data: Record<string, unknown> = {
        participant: publicParticipant,
        role: participant.role,
        room: rooms.publicState(room),
        resumed,
      };
      if (newResumeToken) data.resumeToken = newResumeToken;
      if (typeof ack === 'function') (ack as Ack)({ ok: true, data });

      const others = socket.to(socketRoom(room.code));
      if (isNew || !resumed) {
        others.emit('participant:joined', { participant: publicParticipant });
      } else {
        others.emit('participant:reconnected', { participant: publicParticipant });
        if (participant.role === 'host') {
          others.emit('host:status', { online: true, graceMs: 0 });
        }
      }
      log(`join room=${room.code} role=${participant.role} id=${participant.id.slice(0, 8)} new=${isNew} resumed=${resumed}`);
    } catch (error) {
      fail(ack, error, 'room:join');
    }
  });

  socket.on('playback:update', (payload, ack) => {
    try {
      const { room, participant } = getMembership(socket);
      if (!rooms.canControlPlayback(participant)) throw new AppError('FORBIDDEN');
      const patch = parseAck(playbackUpdateSchema, payload);
      const saved = rooms.updatePlayback(room, patch);
      if (typeof ack === 'function') (ack as Ack)({ ok: true, data: { seq: saved.seq } });
    } catch (error) {
      fail(ack, error, 'playback:update');
    }
  });

  socket.on('playback:sync-request', (_payload, ack) => {
    try {
      const { room } = getMembership(socket);
      if (typeof ack === 'function') (ack as Ack)({ ok: true, data: { playback: room.playback } });
    } catch (error) {
      fail(ack, error, 'playback:sync-request');
    }
  });

  socket.on('rtc:signal', (payload, ack) => {
    try {
      const { room, participant: sender } = getMembership(socket);
      if (!consumeSignal(ack)) return;
      const input = parseAck(rtcSignalSchema, payload);
      if (input.targetId === sender.id) throw new AppError('INVALID_TARGET');
      const target = room.participants.get(input.targetId);
      if (!target) throw new AppError('TARGET_NOT_FOUND');

      const senderPublishes = rooms.canPublishSource(sender);
      if (input.kind === 'offer' && !senderPublishes) throw new AppError('FORBIDDEN');
      if (input.kind === 'answer' && senderPublishes) throw new AppError('FORBIDDEN');
      if (input.kind === 'offer' || input.kind === 'answer') {
        if (typeof input.data.sdp !== 'string' || input.data.sdp.length < 10) throw new AppError('INVALID_INPUT');
      }
      if (input.kind === 'ice' && !input.data.candidate) throw new AppError('INVALID_INPUT');
      if (!target.online || !target.socketId) throw new AppError('TARGET_OFFLINE');

      io.to(target.socketId).emit('rtc:signal', { fromId: sender.id, kind: input.kind, data: input.data });
      if (typeof ack === 'function') (ack as Ack)({ ok: true });
    } catch (error) {
      fail(ack, error, 'rtc:signal');
    }
  });

  socket.on('rtc:request-offer', (_payload, ack) => {
    try {
      const { room, participant } = getMembership(socket);
      if (!consumeSignal(ack)) return;
      if (rooms.canPublishSource(participant)) throw new AppError('FORBIDDEN');
      const host = room.participants.get(room.hostId);
      let relayed = false;
      if (host?.online && host.socketId) {
        io.to(host.socketId).emit('rtc:request-offer', { participantId: participant.id });
        relayed = true;
      }
      if (typeof ack === 'function') (ack as Ack)({ ok: true, data: { relayed } });
    } catch (error) {
      fail(ack, error, 'rtc:request-offer');
    }
  });

  /* ---------------------- Voice / video call signaling -------------------- */

  socket.on('call:join', (payload, ack) => {
    try {
      const { room, participant } = getMembership(socket);
      if (!consumeSignal(ack)) return;
      const input = parseAck(callJoinSchema, payload);
      const changed = rooms.joinCall(room, participant, input.cameraOn);
      if (changed) rooms.broadcastCall(room);
      if (typeof ack === 'function') (ack as Ack)({ ok: true, data: { members: rooms.getCallMembers(room) } });
    } catch (error) {
      fail(ack, error, 'call:join');
    }
  });

  socket.on('call:leave', (_payload, ack) => {
    try {
      const { room, participant } = getMembership(socket);
      if (rooms.leaveCall(room, participant.id)) rooms.broadcastCall(room);
      if (typeof ack === 'function') (ack as Ack)({ ok: true });
    } catch (error) {
      fail(ack, error, 'call:leave');
    }
  });

  socket.on('call:media', (payload, ack) => {
    try {
      const { room, participant } = getMembership(socket);
      if (!consumeSignal(ack)) return;
      const input = parseAck(callMediaSchema, payload);
      if (!rooms.setCallMedia(room, participant.id, input.cameraOn)) throw new AppError('NOT_IN_CALL');
      rooms.broadcastCall(room);
      if (typeof ack === 'function') (ack as Ack)({ ok: true });
    } catch (error) {
      fail(ack, error, 'call:media');
    }
  });

  socket.on('call:signal', (payload, ack) => {
    try {
      const { room, participant: sender } = getMembership(socket);
      if (!consumeSignal(ack)) return;
      const input = parseAck(rtcSignalSchema, payload);
      if (!room.callMembers.has(sender.id)) throw new AppError('NOT_IN_CALL');
      if (input.targetId === sender.id) throw new AppError('INVALID_TARGET');
      const target = room.participants.get(input.targetId);
      if (!target || !room.callMembers.has(input.targetId)) throw new AppError('TARGET_NOT_IN_CALL');
      if (input.kind === 'offer' || input.kind === 'answer') {
        if (typeof input.data.sdp !== 'string' || input.data.sdp.length < 10) throw new AppError('INVALID_INPUT');
      } else if (!input.data.candidate) {
        throw new AppError('INVALID_INPUT');
      }
      if (!target.online || !target.socketId) throw new AppError('TARGET_OFFLINE');
      // Relay call negotiation opaquely between the two call members (mesh peer).
      io.to(target.socketId).emit('call:signal', { fromId: sender.id, kind: input.kind, data: input.data });
      if (typeof ack === 'function') (ack as Ack)({ ok: true });
    } catch (error) {
      fail(ack, error, 'call:signal');
    }
  });

  socket.on('chat:send', (payload, ack) => {
    try {
      const { room, participant } = getMembership(socket);
      if (!state.chatBucket.consume(1)) throw new AppError('RATE_LIMITED');
      const input = parseAck(chatSendSchema, payload);
      const message = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        participantId: participant.id,
        displayName: participant.displayName,
        text: input.text,
        sentAt: Date.now(),
      };
      room.chat.push(message);
      if (room.chat.length > config.chatHistoryLimit) room.chat.splice(0, room.chat.length - config.chatHistoryLimit);
      room.lastActivityAt = Date.now();
      io.to(socketRoom(room.code)).emit('chat:message', { message });
      if (typeof ack === 'function') (ack as Ack)({ ok: true, data: { id: message.id } });
    } catch (error) {
      fail(ack, error, 'chat:send');
    }
  });

  socket.on('room:leave', (payload, ack) => {
    try {
      const { room, participant } = getMembership(socket);
      parseAck(leaveSchema, payload);
      if (participant.role === 'host') {
        if (typeof ack === 'function') (ack as Ack)({ ok: true });
        rooms.closeRoom(room, 'HOST_LEFT');
        return;
      }
      state.roomCode = undefined;
      state.participantId = undefined;
      socket.leave(socketRoom(room.code));
      rooms.detachSocket(room, participant, socket.id, true);
      if (typeof ack === 'function') (ack as Ack)({ ok: true });
    } catch (error) {
      fail(ack, error, 'room:leave');
    }
  });

  socket.on('disconnect', (reason) => {
    const roomCode = state.roomCode;
    const participantId = state.participantId;
    if (!roomCode || !participantId) return;
    const room = rooms.get(roomCode);
    if (!room || room.closed) return;
    const participant = room.participants.get(participantId);
    if (!participant) return;
    // Only the socket that currently owns the participant may mark it offline.
    if (participant.socketId !== socket.id) return;
    rooms.detachSocket(room, participant, socket.id, false);
    log(`disconnect room=${room.code} role=${participant.role} id=${participant.id.slice(0, 8)} reason=${reason}`);
  });
});

/* -------------------------------------------------------------------------- */
/* Startup / shutdown                                                         */
/* -------------------------------------------------------------------------- */

for (const warning of validateConfig()) log('CONFIG WARNING:', warning);
const iceSummary = describeIce();
log(
  `ICE config: STUN=${iceSummary.stunCount} TURN=${iceSummary.turnEnabled ? `enabled (${iceSummary.turnHosts.join(', ')})` : 'disabled'}`,
);

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    log(`ERROR: port ${config.port} is already in use. Stop the other process or set PORT in .env.`);
  } else {
    log('HTTP server error:', error.message);
  }
  process.exitCode = 1;
});

server.listen(config.port, config.host, () => {
  log(`AYHAM CINEMA signaling server listening on http://localhost:${config.port} (env=${config.nodeEnv})`);
  log(`Frontend dist: ${fs.existsSync(indexHtml) ? 'found — serving web app on the same origin' : 'not built — use the Vite dev server'}`);
});

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal} received, shutting down...`);
  rooms.shutdown();
  io.close(() => {
    server.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 2500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
