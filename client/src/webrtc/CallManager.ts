import type { RtcSignalData, RtcSignalKind } from '../types';

export type CallMediaKind = 'microphone' | 'camera';
export type CallPeerRole = 'offerer' | 'answerer';

export class CallMediaError extends Error {
  constructor(
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'CallMediaError';
  }
}

/**
 * Maps getUserMedia failures to localized, user-facing error codes. The voice call
 * never falls back silently: a denied microphone stops the join with a clear message,
 * while a denied camera keeps the existing voice call alive without video.
 */
export function resolveCallMediaError(error: unknown, kind: CallMediaKind): string {
  if (
    error &&
    typeof error === 'object' &&
    typeof (error as { code?: unknown }).code === 'string' &&
    (error as { code: string }).code.startsWith('CALL_')
  ) {
    return (error as { code: string }).code;
  }
  const name = error && typeof error === 'object' ? String((error as { name?: unknown }).name ?? '') : '';
  const prefix = kind === 'microphone' ? 'CALL_MIC' : 'CALL_CAMERA';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return `${prefix}_PERMISSION_DENIED`;
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return `${prefix}_NOT_FOUND`;
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return `${prefix}_BUSY`;
  if (name === 'SecurityError') return 'CALL_INSECURE_CONTEXT';
  return `${prefix}_FAILED`;
}

export function isCallMediaAvailable(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
}

/** Requests only the microphone. This is the single place call audio is acquired. */
export async function acquireVoiceStream(): Promise<MediaStream> {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    throw new CallMediaError('CALL_INSECURE_CONTEXT');
  }
  if (!isCallMediaAvailable()) throw new CallMediaError('CALL_UNSUPPORTED');
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  } catch (error) {
    throw new CallMediaError(resolveCallMediaError(error, 'microphone'));
  }
}

/** Requests only the camera, after the user explicitly turns video on. */
export async function acquireCameraStream(): Promise<MediaStream> {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    throw new CallMediaError('CALL_INSECURE_CONTEXT');
  }
  if (!isCallMediaAvailable()) throw new CallMediaError('CALL_UNSUPPORTED');
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 } },
    });
  } catch (error) {
    throw new CallMediaError(resolveCallMediaError(error, 'camera'));
  }
}

export interface CallManagerOptions {
  /** This participant's id; the lower id in a pair is always the offerer (glare-free). */
  selfId: string;
  getIceServers: () => RTCIceServer[];
  sendSignal: (targetId: string, kind: RtcSignalKind, data: RtcSignalData) => void;
  onRemoteStream: (peerId: string, stream: MediaStream | null) => void;
  onPeerState?: (peerId: string, state: string) => void;
}

interface CallPeer {
  peerId: string;
  pcId: string;
  pc: RTCPeerConnection;
  role: CallPeerRole;
  pendingCandidates: RTCIceCandidateInit[];
  senders: { audio: RTCRtpSender | null; video: RTCRtpSender | null };
  remoteStream: MediaStream;
  remotePublished: boolean;
  closed: boolean;
  recoveryTimer: number | null;
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Mesh voice/video calling for one room participant.
 *
 * Every pair of call members shares one RTCPeerConnection. Each connection starts
 * with a sendrecv audio transceiver and a sendrecv video transceiver; the camera is
 * switched on/off with replaceTrack(), so toggling video never renegotiates SDP.
 * Audio starts voice-only by default. The server only relays these signaling
 * messages and the call roster — media flows directly between peers.
 */
export class CallManager {
  private readonly peers = new Map<string, CallPeer>();
  private readonly members = new Set<string>();
  private localStream: MediaStream | null = null;
  private cameraTrack: MediaStreamTrack | null = null;
  private destroyed = false;

  constructor(private readonly options: CallManagerOptions) {}

  get selfId(): string {
    return this.options.selfId;
  }

  setLocalStream(stream: MediaStream | null): void {
    this.localStream = stream;
  }

  /**
   * Applies the camera track to every peer (null turns video off). New peers read
   * the latest value when they are created, so early toggles are never lost.
   */
  async setCameraTrack(track: MediaStreamTrack | null): Promise<void> {
    this.cameraTrack = track;
    const swaps: Promise<void>[] = [];
    for (const peer of this.peers.values()) {
      const sender = peer.senders.video;
      if (sender && !peer.closed) {
        swaps.push(sender.replaceTrack(track).catch(() => undefined));
      }
    }
    await Promise.allSettled(swaps);
  }

  /** Reconciles peer connections with the current call roster. */
  syncPeers(memberIds: string[]): void {
    if (this.destroyed) return;
    const wanted = new Set(memberIds.filter((id) => id && id !== this.selfId));
    for (const peerId of [...this.members]) {
      if (!wanted.has(peerId)) this.members.delete(peerId);
    }
    for (const peerId of wanted) this.members.add(peerId);

    for (const [peerId, peer] of [...this.peers.entries()]) {
      if (!wanted.has(peerId)) this.closePeer(peer, true);
    }
    for (const peerId of wanted) {
      if (this.peers.has(peerId)) continue;
      if (this.selfId < peerId) void this.startOffer(peerId);
      // The higher id is the answerer and waits for the lower id's offer.
    }
  }

  handleSignal(fromId: string, kind: RtcSignalKind, data: RtcSignalData): void {
    if (this.destroyed || !fromId || !data?.pcId) return;
    if (!this.members.has(fromId)) return;
    const existing = this.peers.get(fromId);

    if (kind === 'offer') {
      if (!data.sdp) return;
      // Deterministic initiator: only the lower participant id sends offers.
      if (fromId > this.selfId) return;
      if (existing) {
        if (existing.pcId === data.pcId) return;
        this.closePeer(existing, true);
      }
      void this.acceptOffer(fromId, data.pcId, data.sdp);
      return;
    }

    if (!existing || existing.pcId !== data.pcId || existing.closed) return;

    if (kind === 'answer') {
      if (!data.sdp || existing.role !== 'offerer') return;
      if (existing.pc.signalingState !== 'have-local-offer') return;
      void this.applyAnswer(existing, data.sdp);
      return;
    }

    if (kind === 'ice' && data.candidate) {
      if (existing.pc.remoteDescription) {
        existing.pc.addIceCandidate(data.candidate).catch(() => undefined);
      } else {
        existing.pendingCandidates.push(data.candidate);
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const peer of [...this.peers.values()]) this.closePeer(peer, true);
    this.peers.clear();
    this.members.clear();
    this.localStream = null;
    this.cameraTrack = null;
  }

  private createPeer(peerId: string, pcId: string, role: CallPeerRole): CallPeer {
    const pc = new RTCPeerConnection({ iceServers: this.options.getIceServers(), bundlePolicy: 'max-bundle' });
    const peer: CallPeer = {
      peerId,
      pcId,
      pc,
      role,
      pendingCandidates: [],
      senders: { audio: null, video: null },
      remoteStream: new MediaStream(),
      remotePublished: false,
      closed: false,
      recoveryTimer: null,
    };
    this.peers.set(peerId, peer);

    pc.onicecandidate = (event) => {
      if (peer.closed || this.peers.get(peerId) !== peer || !event.candidate) return;
      this.options.sendSignal(peerId, 'ice', { pcId, candidate: event.candidate.toJSON() });
    };
    pc.ontrack = (event) => {
      if (peer.closed || this.peers.get(peerId) !== peer) return;
      if (!peer.remoteStream.getTracks().includes(event.track)) peer.remoteStream.addTrack(event.track);
      peer.remotePublished = true;
      this.options.onRemoteStream(peerId, peer.remoteStream);
    };
    pc.onconnectionstatechange = () => {
      if (peer.closed || this.peers.get(peerId) !== peer) return;
      const state = pc.connectionState;
      this.options.onPeerState?.(peerId, state);
      if (state === 'failed') {
        this.scheduleRecovery(peer, 900);
      } else if (state === 'disconnected') {
        this.scheduleRecovery(peer, 4500);
      }
    };
    this.options.onPeerState?.(peerId, 'connecting');
    return peer;
  }

  private async startOffer(peerId: string): Promise<void> {
    if (this.destroyed || this.peers.has(peerId) || !this.members.has(peerId)) return;
    const audioTrack = this.localStream?.getAudioTracks()[0];
    if (!this.localStream || !audioTrack) return;

    const pcId = randomId();
    const peer = this.createPeer(peerId, pcId, 'offerer');
    try {
      peer.senders.audio = peer.pc.addTrack(audioTrack, this.localStream);
      const videoTransceiver = peer.pc.addTransceiver('video', { direction: 'sendrecv' });
      peer.senders.video = videoTransceiver.sender;
      if (this.cameraTrack) {
        try {
          await videoTransceiver.sender.replaceTrack(this.cameraTrack);
        } catch {
          // optional; camera can be applied again on the next toggle
        }
      }
      if (peer.closed || this.peers.get(peerId) !== peer) return;
      const offer = await peer.pc.createOffer();
      if (peer.closed || this.peers.get(peerId) !== peer) return;
      await peer.pc.setLocalDescription(offer);
      const sdp = peer.pc.localDescription?.sdp ?? offer.sdp;
      if (!sdp) throw new Error('Empty call offer SDP');
      this.options.sendSignal(peerId, 'offer', { pcId, sdp });
    } catch {
      if (!peer.closed) this.closePeer(peer, true);
    }
  }

  private async acceptOffer(peerId: string, pcId: string, sdp: string): Promise<void> {
    if (this.destroyed || this.peers.has(peerId)) return;
    const peer = this.createPeer(peerId, pcId, 'answerer');
    const audioTrack = this.localStream?.getAudioTracks()[0] ?? null;
    try {
      await peer.pc.setRemoteDescription({ type: 'offer', sdp });
      if (peer.closed) return;
      for (const transceiver of peer.pc.getTransceivers()) {
        const kind = transceiver.receiver.track?.kind;
        if (kind === 'audio' && audioTrack) {
          transceiver.direction = 'sendrecv';
          await transceiver.sender.replaceTrack(audioTrack);
          peer.senders.audio = transceiver.sender;
        } else if (kind === 'video') {
          transceiver.direction = 'sendrecv';
          await transceiver.sender.replaceTrack(this.cameraTrack ?? null);
          peer.senders.video = transceiver.sender;
          try {
            if ('degradationPreference' in transceiver) {
              (transceiver as RTCRtpTransceiver & { degradationPreference?: string }).degradationPreference = 'balanced';
            }
          } catch {
            // optional tuning
          }
        }
      }
      if (peer.closed) return;
      await this.flushCandidates(peer);
      const answer = await peer.pc.createAnswer();
      if (peer.closed) return;
      await peer.pc.setLocalDescription(answer);
      const answerSdp = peer.pc.localDescription?.sdp ?? answer.sdp;
      if (!answerSdp) throw new Error('Empty call answer SDP');
      this.options.sendSignal(peerId, 'answer', { pcId, sdp: answerSdp });
    } catch {
      if (!peer.closed) this.closePeer(peer, true);
    }
  }

  private async applyAnswer(peer: CallPeer, sdp: string): Promise<void> {
    try {
      await peer.pc.setRemoteDescription({ type: 'answer', sdp });
      if (peer.closed) return;
      await this.flushCandidates(peer);
    } catch {
      if (!peer.closed) this.closePeer(peer, true);
    }
  }

  private async flushCandidates(peer: CallPeer): Promise<void> {
    const queued = peer.pendingCandidates.splice(0, peer.pendingCandidates.length);
    for (const candidate of queued) {
      if (peer.closed) return;
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch {
        // a candidate can be rejected after the connection generation changed
      }
    }
  }

  private scheduleRecovery(peer: CallPeer, delayMs: number): void {
    if (peer.closed || peer.recoveryTimer !== null) return;
    peer.recoveryTimer = window.setTimeout(() => {
      peer.recoveryTimer = null;
      if (peer.closed || this.destroyed || this.peers.get(peer.peerId) !== peer) return;
      const state = peer.pc.connectionState;
      if (state !== 'failed' && state !== 'disconnected') return;
      // Only the offerer restarts a pair; the answerer waits for the fresh offer.
      if (peer.role === 'offerer' && this.members.has(peer.peerId) && this.localStream) {
        this.closePeer(peer, true);
        void this.startOffer(peer.peerId);
      }
    }, delayMs);
  }

  private closePeer(peer: CallPeer, notify: boolean): void {
    if (peer.closed) return;
    peer.closed = true;
    if (peer.recoveryTimer !== null) {
      window.clearTimeout(peer.recoveryTimer);
      peer.recoveryTimer = null;
    }
    if (this.peers.get(peer.peerId) === peer) this.peers.delete(peer.peerId);
    const pc = peer.pc;
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    try {
      pc.close();
    } catch {
      // already closed
    }
    for (const track of peer.remoteStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    peer.pendingCandidates = [];
    peer.senders = { audio: null, video: null };
    if (notify) {
      if (peer.remotePublished) this.options.onRemoteStream(peer.peerId, null);
      this.options.onPeerState?.(peer.peerId, 'closed');
    }
  }
}
