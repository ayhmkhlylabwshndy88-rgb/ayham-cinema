export type ParticipantRole = 'host' | 'viewer';

export interface Participant {
  id: string;
  displayName: string;
  role: ParticipantRole;
  online: boolean;
  joinedAt: number;
  lastSeenAt: number;
  /** Hash of the secret resume token. The plain token is only sent to its owner once. */
  resumeTokenHash: string;
  socketId: string | null;
  /** Reserved for a future "allow another participant to control playback / become source" setting. */
  canControlPlayback: boolean;
  canPublishSource: boolean;
}

export type PlaybackUpdate = {
  isPlaying: boolean;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  buffering: boolean;
  sourceActive: boolean;
  sourceType: 'none' | 'file' | 'url';
  sourceName: string | null;
};

export interface PlaybackState extends PlaybackUpdate {
  seq: number;
  updatedAt: number;
}

export interface RoomPermissions {
  /** Initially host-only. Server-side authorization already understands extra controllers. */
  playbackControl: 'host' | 'host-and-controllers';
  sourcePublishing: 'host' | 'host-and-controllers';
}

export interface ChatMessage {
  id: string;
  participantId: string;
  displayName: string;
  text: string;
  sentAt: number;
}

/** A participant currently in the room's peer-to-peer voice/video call. */
export interface CallMember {
  participantId: string;
  displayName: string;
  role: ParticipantRole;
  /** True while the member's camera track is being shared with the call. */
  cameraOn: boolean;
  joinedAt: number;
}

export interface Room {
  code: string;
  title: string;
  createdAt: number;
  lastActivityAt: number;
  hostId: string;
  passwordHash: string | null;
  passwordSalt: string | null;
  maxParticipants: number;
  participants: Map<string, Participant>;
  playback: PlaybackState;
  permissions: RoomPermissions;
  chat: ChatMessage[];
  /** Peer-to-peer call roster. Media never touches the server; only signaling is relayed. */
  callMembers: Map<string, CallMember>;
  /** Timers for participants who dropped and may resume with their token. */
  removalTimers: Map<string, NodeJS.Timeout>;
  roomExpiryTimer: NodeJS.Timeout | null;
  closed: boolean;
  /** Hash of the optional invite token? Not needed: room code is the invite identifier. */
}

export interface PublicParticipant {
  id: string;
  displayName: string;
  role: ParticipantRole;
  online: boolean;
  joinedAt: number;
  canControlPlayback: boolean;
}

export interface PublicRoomState {
  code: string;
  title: string;
  hostId: string;
  hostOnline: boolean;
  locked: boolean;
  createdAt: number;
  maxParticipants: number;
  participants: PublicParticipant[];
  playback: PlaybackState;
  permissions: RoomPermissions;
  chat: ChatMessage[];
  call: CallMember[];
  turnAvailable?: boolean;
}

export function emptyPlayback(): PlaybackUpdate {
  return {
    isPlaying: false,
    position: 0,
    duration: 0,
    volume: 1,
    muted: false,
    playbackRate: 1,
    buffering: false,
    sourceActive: false,
    sourceType: 'none',
    sourceName: null,
  };
}
