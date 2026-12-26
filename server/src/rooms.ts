import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Server } from 'socket.io';
import { config } from './config.js';
import {
  emptyPlayback,
  type CallMember,
  type Participant,
  type PlaybackState,
  type PublicRoomState,
  type Room,
} from './types.js';

export class AppError extends Error {
  constructor(
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function socketRoom(code: string): string {
  return `room:${code}`;
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private sweepTimer: NodeJS.Timeout;

  constructor(private readonly io: Server) {
    this.sweepTimer = setInterval(() => this.sweepExpired(), 60_000);
    this.sweepTimer.unref?.();
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  private generateCode(): string {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      for (let i = 0; i < config.roomCodeLength; i++) {
        code += ROOM_CODE_ALPHABET[randomInt(0, ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new AppError('ROOM_CODE_EXHAUSTED', 'Could not allocate a unique room code');
  }

  private hashPassword(password: string, salt: string): string {
    return scryptSync(password, salt, 64).toString('hex');
  }

  createRoom(input: { displayName: string; title: string; password: string }): {
    room: Room;
    host: Participant;
    resumeToken: string;
  } {
    if (this.rooms.size >= config.maxRooms) {
      throw new AppError('SERVER_BUSY', 'The signaling server has reached its room limit');
    }
    const code = this.generateCode();
    const now = Date.now();
    const resumeToken = newToken();
    const hostId = randomUUID();

    let passwordHash: string | null = null;
    let passwordSalt: string | null = null;
    if (input.password.length > 0) {
      passwordSalt = randomBytes(16).toString('hex');
      passwordHash = this.hashPassword(input.password, passwordSalt);
    }

    const host: Participant = {
      id: hostId,
      displayName: input.displayName,
      role: 'host',
      online: false,
      joinedAt: now,
      lastSeenAt: now,
      resumeTokenHash: hashToken(resumeToken),
      socketId: null,
      canControlPlayback: true,
      canPublishSource: true,
    };

    const room: Room = {
      code,
      title: input.title || `${input.displayName}'s cinema`,
      createdAt: now,
      lastActivityAt: now,
      hostId,
      passwordHash,
      passwordSalt,
      maxParticipants: config.maxRoomParticipants,
      participants: new Map([[hostId, host]]),
      playback: { ...emptyPlayback(), seq: 0, updatedAt: now },
      permissions: {
        playbackControl: 'host',
        sourcePublishing: 'host',
      },
      chat: [],
      callMembers: new Map(),
      removalTimers: new Map(),
      roomExpiryTimer: null,
      closed: false,
    };

    this.rooms.set(code, room);
    return { room, host, resumeToken };
  }

  verifyPassword(room: Room, password: string): boolean {
    if (!room.passwordHash || !room.passwordSalt) return true;
    const candidate = Buffer.from(this.hashPassword(password, room.passwordSalt), 'hex');
    const expected = Buffer.from(room.passwordHash, 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }

  findByResumeToken(room: Room, token: string): Participant | undefined {
    const wanted = Buffer.from(hashToken(token), 'hex');
    for (const participant of room.participants.values()) {
      const candidate = Buffer.from(participant.resumeTokenHash, 'hex');
      if (candidate.length === wanted.length && timingSafeEqual(candidate, wanted)) {
        return participant;
      }
    }
    return undefined;
  }

  createViewer(room: Room, displayName: string): { participant: Participant; resumeToken: string } {
    if (room.participants.size >= room.maxParticipants) {
      throw new AppError('ROOM_FULL', 'This room is full');
    }
    const resumeToken = newToken();
    const now = Date.now();
    const participant: Participant = {
      id: randomUUID(),
      displayName,
      role: 'viewer',
      online: false,
      joinedAt: now,
      lastSeenAt: now,
      resumeTokenHash: hashToken(resumeToken),
      socketId: null,
      canControlPlayback: false,
      canPublishSource: false,
    };
    room.participants.set(participant.id, participant);
    room.lastActivityAt = now;
    return { participant, resumeToken };
  }

  canControlPlayback(participant: Participant): boolean {
    return participant.role === 'host' || participant.canControlPlayback;
  }

  canPublishSource(participant: Participant): boolean {
    return participant.role === 'host' || participant.canPublishSource;
  }

  isHostOnline(room: Room): boolean {
    const host = room.participants.get(room.hostId);
    return Boolean(host?.online);
  }

  toPublicParticipant(participant: Participant) {
    return {
      id: participant.id,
      displayName: participant.displayName,
      role: participant.role,
      online: participant.online,
      joinedAt: participant.joinedAt,
      canControlPlayback: participant.canControlPlayback,
    };
  }

  publicState(room: Room): PublicRoomState {
    return {
      code: room.code,
      title: room.title,
      hostId: room.hostId,
      hostOnline: this.isHostOnline(room),
      locked: Boolean(room.passwordHash),
      createdAt: room.createdAt,
      maxParticipants: room.maxParticipants,
      participants: [...room.participants.values()]
        .sort((a, b) => (a.role === b.role ? a.joinedAt - b.joinedAt : a.role === 'host' ? -1 : 1))
        .map((p) => this.toPublicParticipant(p)),
      playback: room.playback,
      permissions: room.permissions,
      chat: room.chat,
      call: this.getCallMembers(room),
    };
  }

  /* ------------------------- Voice / video call roster -------------------- */

  getCallMembers(room: Room): CallMember[] {
    return [...room.callMembers.values()].sort((a, b) => a.joinedAt - b.joinedAt);
  }

  /**
   * Adds a participant to the room's call roster. Joining is idempotent: a member
   * already in the call keeps their place and only the camera flag is refreshed.
   * Returns true when the roster changed and peers should be notified.
   */
  joinCall(room: Room, participant: Participant, cameraOn: boolean): boolean {
    const existing = room.callMembers.get(participant.id);
    if (existing) {
      if (existing.cameraOn === cameraOn) return false;
      existing.cameraOn = cameraOn;
      return true;
    }
    if (room.callMembers.size >= room.maxParticipants) {
      throw new AppError('CALL_FULL', 'The call has reached the room participant limit');
    }
    room.callMembers.set(participant.id, {
      participantId: participant.id,
      displayName: participant.displayName,
      role: participant.role,
      cameraOn,
      joinedAt: Date.now(),
    });
    room.lastActivityAt = Date.now();
    return true;
  }

  /** Removes a participant from the call roster. Returns true when they were in the call. */
  leaveCall(room: Room, participantId: string): boolean {
    const removed = room.callMembers.delete(participantId);
    if (removed) room.lastActivityAt = Date.now();
    return removed;
  }

  /** Updates the camera state of a call member. Returns false when they are not in the call. */
  setCallMedia(room: Room, participantId: string, cameraOn: boolean): boolean {
    const member = room.callMembers.get(participantId);
    if (!member) return false;
    if (member.cameraOn !== cameraOn) {
      member.cameraOn = cameraOn;
      room.lastActivityAt = Date.now();
    }
    return true;
  }

  /** Broadcasts the current call roster (metadata only — never media) to the room. */
  broadcastCall(room: Room): void {
    if (room.closed) return;
    this.io.to(socketRoom(room.code)).emit('call:state', { members: this.getCallMembers(room) });
  }

  /**
   * Associates a participant with a live socket. Returns true when this is a resume
   * (the participant was offline or is replacing an older socket).
   */
  attachSocket(room: Room, participant: Participant, socketId: string): { resumed: boolean; replacedSocketId: string | null } {
    const pendingRemoval = room.removalTimers.get(participant.id);
    if (pendingRemoval) {
      clearTimeout(pendingRemoval);
      room.removalTimers.delete(participant.id);
    }
    const previous = participant.socketId;
    // A fresh participant has no grace timer and no live socket. A dropped participant
    // still has a pending removal timer, and a duplicated tab still has a live socket.
    const resumed = Boolean(pendingRemoval) || participant.online || Boolean(previous);
    participant.online = true;
    participant.socketId = socketId;
    participant.lastSeenAt = Date.now();
    room.lastActivityAt = Date.now();
    return { resumed, replacedSocketId: previous && previous !== socketId ? previous : null };
  }

  /**
   * Marks a participant offline. With explicit=true, viewers are removed immediately
   * and a host closes the room. Otherwise a grace timer allows token-based resume.
   */
  detachSocket(room: Room, participant: Participant, socketId: string, explicit: boolean): void {
    if (participant.socketId !== socketId) return; // stale socket from a replaced session
    participant.online = false;
    participant.socketId = null;
    participant.lastSeenAt = Date.now();
    room.lastActivityAt = Date.now();

    // A dropped socket cannot carry call media. Remove the participant from the call
    // roster immediately and tell the remaining members to close that peer connection.
    if (this.leaveCall(room, participant.id)) this.broadcastCall(room);

    if (room.closed) return;

    if (participant.role === 'host') {
      if (explicit) {
        this.closeRoom(room, 'HOST_LEFT');
        return;
      }
      this.io.to(socketRoom(room.code)).emit('participant:updated', { participant: this.toPublicParticipant(participant) });
      this.io.to(socketRoom(room.code)).emit('host:status', { online: false, graceMs: config.hostGraceMs });
      const timer = setTimeout(() => {
        const current = room.participants.get(room.hostId);
        if (current && !current.online) {
          this.closeRoom(room, 'HOST_TIMEOUT');
        }
      }, config.hostGraceMs);
      timer.unref?.();
      this.replaceTimer(room, participant.id, timer);
      return;
    }

    this.io.to(socketRoom(room.code)).emit('participant:updated', { participant: this.toPublicParticipant(participant) });
    if (explicit) {
      this.removeViewer(room, participant.id);
      return;
    }
    const timer = setTimeout(() => {
      const current = room.participants.get(participant.id);
      if (current && !current.online) this.removeViewer(room, participant.id);
    }, config.viewerGraceMs);
    timer.unref?.();
    this.replaceTimer(room, participant.id, timer);
  }

  private replaceTimer(room: Room, participantId: string, timer: NodeJS.Timeout): void {
    const previous = room.removalTimers.get(participantId);
    if (previous) clearTimeout(previous);
    room.removalTimers.set(participantId, timer);
  }

  removeViewer(room: Room, participantId: string): void {
    if (room.closed) return;
    const participant = room.participants.get(participantId);
    if (!participant || participant.role === 'host') return;
    room.participants.delete(participantId);
    const timer = room.removalTimers.get(participantId);
    if (timer) {
      clearTimeout(timer);
      room.removalTimers.delete(participantId);
    }
    room.lastActivityAt = Date.now();
    if (this.leaveCall(room, participantId)) this.broadcastCall(room);
    this.io.to(socketRoom(room.code)).emit('participant:left', { participantId, reason: 'LEFT' });
  }

  updatePlayback(room: Room, patch: Omit<PlaybackState, 'seq' | 'updatedAt'>): PlaybackState {
    const now = Date.now();
    room.playback = {
      ...patch,
      seq: room.playback.seq + 1,
      updatedAt: now,
    };
    room.lastActivityAt = now;
    this.io.to(socketRoom(room.code)).emit('playback:state', room.playback);
    return room.playback;
  }

  closeRoom(room: Room, reason: string): void {
    if (room.closed) return;
    room.closed = true;
    room.callMembers.clear();
    for (const timer of room.removalTimers.values()) clearTimeout(timer);
    room.removalTimers.clear();
    if (room.roomExpiryTimer) clearTimeout(room.roomExpiryTimer);
    this.rooms.delete(room.code);
    this.io.to(socketRoom(room.code)).emit('room:closed', { code: room.code, reason });
    this.io.in(socketRoom(room.code)).disconnectSockets(true);
  }

  private sweepExpired(): void {
    const now = Date.now();
    for (const room of [...this.rooms.values()]) {
      const host = room.participants.get(room.hostId);
      const anyoneOnline = [...room.participants.values()].some((p) => p.online);
      if (now - room.lastActivityAt > config.roomTtlMs && !anyoneOnline) {
        this.closeRoom(room, 'ROOM_EXPIRED');
      } else if (host && !host.online && now - host.lastSeenAt > config.hostGraceMs + 5_000) {
        this.closeRoom(room, 'HOST_TIMEOUT');
      }
    }
  }

  shutdown(): void {
    clearInterval(this.sweepTimer);
    for (const room of [...this.rooms.values()]) {
      this.closeRoom(room, 'SERVER_SHUTDOWN');
    }
  }
}
