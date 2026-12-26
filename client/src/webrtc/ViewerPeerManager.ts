import type { Quality, RtcSignalData, RtcSignalKind, ViewerStatsSnapshot } from '../types';

interface ViewerPeerOptions {
  iceServers: RTCIceServer[];
  sendSignal: (hostId: string, kind: RtcSignalKind, data: RtcSignalData) => void;
  requestOffer: () => void;
  onStream: (stream: MediaStream | null) => void;
  onState?: (state: string) => void;
  onStats?: (snapshot: ViewerStatsSnapshot) => void;
}

interface InboundSample {
  at: number;
  videoBytes: number;
  audioBytes: number;
  packetsLost: number;
  packetsReceived: number;
  framesDropped: number;
  framesDecoded: number;
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `viewer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function classifyViewerQuality(state: string, loss: number, rtt: number, jitterMs: number, bitrate: number): Quality {
  if (state === 'failed' || state === 'closed') return 'poor';
  if (state !== 'connected') return 'connecting';
  if (loss >= 8 || rtt >= 500 || jitterMs >= 120) return 'poor';
  if (loss >= 3 || rtt >= 250 || jitterMs >= 60) return 'fair';
  if (loss >= 1 || rtt >= 140 || jitterMs >= 30) return 'good';
  if (bitrate > 4000) return 'good';
  return 'excellent';
}

/**
 * Viewer-side WebRTC receiver. The host is always the offerer; this class answers
 * each offer on a fresh RTCPeerConnection and exposes the real incoming MediaStream
 * to the React player. It never seeks or fabricates media: the incoming tracks are
 * a live WebRTC feed whose content is controlled by the host's source player.
 */
export class ViewerPeerManager {
  private pc: RTCPeerConnection | null = null;
  private pcId: string | null = null;
  private hostId: string | null = null;
  private stream: MediaStream | null = null;
  private iceServers: RTCIceServer[];
  private pendingCandidates = new Map<string, RTCIceCandidateInit[]>();
  private statsTimer: number | null = null;
  private sampling = false;
  private destroyed = false;
  private retryTimer: number | null = null;
  private prevSample: InboundSample | null = null;
  private latestStats: ViewerStatsSnapshot | null = null;

  constructor(private readonly options: ViewerPeerOptions) {
    this.iceServers = options.iceServers;
    this.statsTimer = window.setInterval(() => {
      void this.sampleStats();
    }, 2000);
  }

  updateIceServers(iceServers: RTCIceServer[]): void {
    this.iceServers = iceServers;
  }

  get currentPcId(): string | null {
    return this.pcId;
  }

  handleSignal(fromId: string, kind: RtcSignalKind, data: RtcSignalData): void {
    if (this.destroyed) return;
    if (this.hostId && fromId !== this.hostId) return;
    this.hostId = fromId;

    if (kind === 'offer') {
      if (!data.sdp) return;
      if (data.pcId === this.pcId && this.pc) return; // duplicate offer for the active generation
      void this.acceptOffer(fromId, data.pcId, data.sdp);
      return;
    }

    if (kind === 'ice' && data.candidate) {
      if (this.pc && data.pcId === this.pcId && this.pc.remoteDescription) {
        this.pc.addIceCandidate(data.candidate).catch(() => undefined);
      } else {
        const queue = this.pendingCandidates.get(data.pcId) ?? [];
        if (queue.length < 80) queue.push(data.candidate);
        this.pendingCandidates.set(data.pcId, queue);
        if (this.pendingCandidates.size > 6) {
          const oldest = this.pendingCandidates.keys().next().value;
          if (oldest) this.pendingCandidates.delete(oldest);
        }
      }
    }
  }

  requestOffer(): void {
    if (this.destroyed) return;
    this.options.requestOffer();
  }

  closeStream(): void {
    this.closePeer(false);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    this.statsTimer = null;
    this.closePeer(true);
    this.pendingCandidates.clear();
  }

  private closePeer(notify: boolean): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const pc = this.pc;
    this.pc = null;
    this.pcId = null;
    this.prevSample = null;
    this.latestStats = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }
    this.stream = null;
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // already closed
      }
    }
    if (notify) this.options.onStream(null);
  }

  private async acceptOffer(hostId: string, pcId: string, sdp: string): Promise<void> {
    this.closePeer(true);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle' });
    const stream = new MediaStream();
    this.pc = pc;
    this.pcId = pcId;
    this.hostId = hostId;
    this.stream = stream;
    this.options.onState?.('connecting');

    let streamPublished = false;
    pc.ontrack = (event) => {
      if (this.pc !== pc) return;
      stream.addTrack(event.track);
      this.tuneReceiver(event.receiver);
      if (!streamPublished) {
        streamPublished = true;
        this.options.onStream(stream);
      }
    };

    pc.onicecandidate = (event) => {
      if (this.pc !== pc || !event.candidate) return;
      this.options.sendSignal(hostId, 'ice', { pcId, candidate: event.candidate.toJSON() });
    };

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const state = pc.connectionState;
      this.options.onState?.(state);
      if (state === 'failed') {
        this.scheduleRetry(1500);
      } else if (state === 'disconnected') {
        this.scheduleRetry(4000);
      } else if (state === 'connected') {
        if (this.retryTimer !== null) {
          window.clearTimeout(this.retryTimer);
          this.retryTimer = null;
        }
      }
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      if (this.pc !== pc) return;
      const queued = this.pendingCandidates.get(pcId) ?? [];
      this.pendingCandidates.delete(pcId);
      for (const candidate of queued) {
        if (this.pc !== pc) return;
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          // stale candidate
        }
      }
      const answer = await pc.createAnswer();
      if (this.pc !== pc) return;
      await pc.setLocalDescription(answer);
      if (this.pc !== pc) return;
      const answerSdp = pc.localDescription?.sdp ?? answer.sdp;
      if (!answerSdp) throw new Error('Empty answer SDP');
      this.options.sendSignal(hostId, 'answer', { pcId, sdp: answerSdp });
    } catch {
      if (this.pc === pc) {
        this.options.onState?.('failed');
        this.scheduleRetry(1800);
      }
    }
  }

  private tuneReceiver(receiver: RTCRtpReceiver): void {
    // Request the lowest safe playout delay so the live relay stays close to the host's clock.
    const tunable = receiver as RTCRtpReceiver & { jitterBufferTarget?: number; playoutDelayHint?: number };
    try {
      if ('jitterBufferTarget' in tunable) tunable.jitterBufferTarget = 0;
    } catch {
      // optional
    }
    try {
      tunable.playoutDelayHint = 0;
    } catch {
      // optional, non-standard
    }
  }

  private scheduleRetry(delayMs: number): void {
    if (this.destroyed || this.retryTimer !== null) return;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.destroyed) return;
      const state = this.pc?.connectionState;
      if (!this.pc || state === 'failed' || state === 'disconnected') {
        this.options.requestOffer();
      }
    }, delayMs);
  }

  private async sampleStats(): Promise<void> {
    if (this.sampling || this.destroyed) return;
    const pc = this.pc;
    if (!pc || !this.pcId) return;
    this.sampling = true;
    try {
      const report = await pc.getStats();
      if (this.pc !== pc) return;
      this.processStats(pc, report);
    } catch {
      // peer closed while sampling
    } finally {
      this.sampling = false;
    }
  }

  private processStats(pc: RTCPeerConnection, report: RTCStatsReport): void {
    let inVideo: Record<string, unknown> | null = null;
    let inAudio: Record<string, unknown> | null = null;
    let pair: Record<string, unknown> | null = null;
    let fallbackPair: Record<string, unknown> | null = null;
    let codec: { mimeType?: string } | null = null;
    const codecs = new Map<string, { mimeType?: string }>();

    for (const raw of report.values()) {
      const stat = raw as unknown as Record<string, unknown> & { type: string; id: string };
      if (stat.type === 'inbound-rtp') {
        if (stat.kind === 'video') inVideo = stat;
        else if (stat.kind === 'audio') inAudio = stat;
      } else if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
        if (stat.nominated) pair = stat;
        else fallbackPair = stat;
      } else if (stat.type === 'codec') {
        codecs.set(stat.id, { mimeType: stat.mimeType as string | undefined });
      }
    }
    const selectedPair = pair ?? fallbackPair;

    const videoCodecId = inVideo?.codecId;
    if (typeof videoCodecId === 'string') codec = codecs.get(videoCodecId) ?? null;
    if (!codec && typeof inAudio?.codecId === 'string') codec = codecs.get(inAudio.codecId) ?? null;

    const num = (source: Record<string, unknown> | null, key: string): number => {
      const value = source?.[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    };

    const now = performance.now();
    const current: InboundSample = {
      at: now,
      videoBytes: num(inVideo, 'bytesReceived'),
      audioBytes: num(inAudio, 'bytesReceived'),
      packetsLost: num(inVideo, 'packetsLost') + num(inAudio, 'packetsLost'),
      packetsReceived: num(inVideo, 'packetsReceived') + num(inAudio, 'packetsReceived'),
      framesDropped: num(inVideo, 'framesDropped'),
      framesDecoded: num(inVideo, 'framesDecoded'),
    };

    let videoKbps = 0;
    let audioKbps = 0;
    let lossPct = 0;
    if (this.prevSample) {
      const prev = this.prevSample;
      const dt = (now - prev.at) / 1000;
      if (dt > 0.2) {
        videoKbps = Math.max(0, ((current.videoBytes - prev.videoBytes) * 8) / dt / 1000);
        audioKbps = Math.max(0, ((current.audioBytes - prev.audioBytes) * 8) / dt / 1000);
      }
      const lostDelta = Math.max(0, current.packetsLost - prev.packetsLost);
      let receivedDelta = Math.max(0, current.packetsReceived - prev.packetsReceived);
      if (receivedDelta === 0 && current.packetsReceived === 0) {
        // Some engines omit packetsReceived; approximate the denominator from decoded frames.
        receivedDelta = Math.max(0, current.framesDecoded - prev.framesDecoded);
      }
      const total = lostDelta + receivedDelta;
      if (total > 0) lossPct = Math.min(100, (lostDelta / total) * 100);
    }
    this.prevSample = current;

    const bitrateKbps = Math.round(videoKbps + audioKbps);
    const rawRtt = selectedPair?.currentRoundTripTime;
    const rttMs = typeof rawRtt === 'number' && Number.isFinite(rawRtt) ? Math.round(rawRtt * 1000) : 0;
    const jitterSeconds = num(inVideo, 'jitter') || num(inAudio, 'jitter');
    const jitterMs = Math.round(jitterSeconds * 1000);
    const state = pc.connectionState;
    const quality = classifyViewerQuality(state, lossPct, rttMs, jitterMs, bitrateKbps);
    const width = num(inVideo, 'frameWidth') || null;
    const height = num(inVideo, 'frameHeight') || null;
    const fps = typeof inVideo?.framesPerSecond === 'number' ? Math.round(inVideo.framesPerSecond) : null;

    this.latestStats = {
      connectionState: state,
      quality,
      bitrateKbps,
      videoBitrateKbps: Math.round(videoKbps),
      audioBitrateKbps: Math.round(audioKbps),
      rttMs,
      packetLossPct: lossPct,
      jitterMs,
      width,
      height,
      fps,
      framesDropped: current.framesDropped,
      codec: codec?.mimeType ?? null,
      updatedAt: Date.now(),
    };
    this.options.onStats?.(this.latestStats);
  }
}
