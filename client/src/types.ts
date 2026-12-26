export type ParticipantRole = 'host' | 'viewer';

export interface PublicParticipant {
  id: string;
  displayName: string;
  role: ParticipantRole;
  online: boolean;
  joinedAt: number;
  canControlPlayback: boolean;
}

export type SourceType = 'none' | 'file' | 'url';

export interface PlaybackState {
  seq: number;
  updatedAt: number;
  isPlaying: boolean;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  buffering: boolean;
  sourceActive: boolean;
  sourceType: SourceType;
  sourceName: string | null;
}

export type PlaybackUpdate = Omit<PlaybackState, 'seq' | 'updatedAt'>;

export interface RoomPermissions {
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
  cameraOn: boolean;
  joinedAt: number;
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
}

export type ErrorCode = string;

export interface ApiErrorShape {
  code: ErrorCode;
  message?: string;
}

export type AckResponse<T = unknown> = { ok: true; data?: T } | { ok: false; error: ApiErrorShape };

export interface JoinAckData {
  participant: PublicParticipant;
  role: ParticipantRole;
  room: PublicRoomState;
  resumed: boolean;
  resumeToken?: string;
}

export interface CallJoinAckData {
  members: CallMember[];
}

export interface IceConfigData {
  iceServers: RTCIceServer[];
  ttlSeconds: number;
  turnEnabled: boolean;
}

export interface CreateRoomResponse {
  room: {
    code: string;
    title: string;
    locked: boolean;
    maxParticipants: number;
  };
  host: {
    participantId: string;
    displayName: string;
    resumeToken: string;
  };
}

/* ------------------------------- WebRTC types ------------------------------ */

export type Quality = 'excellent' | 'good' | 'fair' | 'poor' | 'connecting' | 'offline';

export interface HostPeerStats {
  peerId: string;
  connectionState: string;
  quality: Quality;
  bitrateKbps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  rttMs: number;
  packetLossPct: number;
  availableOutgoingKbps: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  profile: { maxBitrateKbps: number; scale: number };
  updatedAt: number;
}

export interface HostStatsSnapshot {
  totalBitrateKbps: number;
  peers: Record<string, HostPeerStats>;
  sampledAt: number;
}

export interface ViewerStatsSnapshot {
  connectionState: string;
  quality: Quality;
  bitrateKbps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  rttMs: number;
  packetLossPct: number;
  jitterMs: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  framesDropped: number;
  codec: string | null;
  updatedAt: number;
}

export type RtcSignalKind = 'offer' | 'answer' | 'ice';

export interface RtcSignalData {
  pcId: string;
  sdp?: string;
  candidate?: RTCIceCandidateInit | null;
}
