import type { ParticipantRole } from '../types';

export interface StoredSession {
  roomCode: string;
  role: ParticipantRole;
  resumeToken?: string;
  displayName?: string;
  title?: string;
  participantId?: string;
}

export interface PendingViewerJoin {
  roomCode: string;
  displayName: string;
  password: string;
}

const sessionKey = (code: string) => `ayham.session.${code.toUpperCase()}`;

/** Viewer join credentials handed from the landing page to the room page in-memory. */
let pendingViewerJoin: PendingViewerJoin | null = null;

export function setPendingViewerJoin(value: PendingViewerJoin | null): void {
  pendingViewerJoin = value;
}

export function takePendingViewerJoin(code?: string): PendingViewerJoin | null {
  if (!pendingViewerJoin) return null;
  if (code && pendingViewerJoin.roomCode !== code.toUpperCase()) return null;
  return pendingViewerJoin;
}

export function clearPendingViewerJoin(): void {
  pendingViewerJoin = null;
}

export function loadSession(roomCode: string): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(sessionKey(roomCode));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (!parsed || parsed.roomCode !== roomCode.toUpperCase()) return null;
    if (parsed.role !== 'host' && parsed.role !== 'viewer') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveSession(session: StoredSession): void {
  try {
    sessionStorage.setItem(sessionKey(session.roomCode), JSON.stringify(session));
  } catch {
    // storage may be unavailable in hardened browsers
  }
}

export function clearSession(roomCode: string): void {
  try {
    sessionStorage.removeItem(sessionKey(roomCode));
  } catch {
    // ignore
  }
}
