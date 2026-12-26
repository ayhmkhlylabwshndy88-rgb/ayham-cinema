import type { HostPeerStats, HostStatsSnapshot, Quality, RtcSignalData, RtcSignalKind } from '../types';

interface HostPeerOptions {
  iceServers: RTCIceServer[];
  sendSignal: (targetId: string, kind: RtcSignalKind, data: RtcSignalData) => void;
  onStats?: (snapshot: HostStatsSnapshot) => void;
}

interface HostPeerOptionsResolved extends HostPeerOptions {
  iceServers: RTCIceServer[];
}

interface PeerEntry {
  viewerId: string;
  pcId: string | null;
  pc: RTCPeerConnection | null;
  pendingCandidates: RTCIceCandidateInit[];
  senders: Partial<Record<'audio' | 'video', RTCRtpSender>>;
  connectionState: string;
  quality: Quality;
  initialBitrateKbps: number;
  profile: { maxBitrateKbps: number; scale: number };
  recoverStreak: number;
  lastAdaptAt: number;
  updatedAt: number;
  answerApplied: boolean;
  recoveryTimer: number | null;
  stats: HostPeerStats | null;
  prevSample: { at: number; videoBytes: number; audioBytes: number } | null;
  width: number | null;
  height: number | null;
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `pc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function recommendedBitrateKbps(height: number | undefined): number {
  if (!height) return 2500;
  if (height >= 1080) return 4500;
  if (height >= 720) return 3000;
  if (height >= 480) return 1600;
  if (height >= 360) return 900;
  return 650;
}

function classifyHostQuality(state: string, loss: number, rtt: number, bitrate: number, available: number | null): Quality {
  if (state === 'failed' || state === 'closed') return 'poor';
  if (state !== 'connected' && state !== 'completed') return 'connecting';
  if (loss >= 8 || rtt >= 500 || (available !== null && bitrate > 0 && available < bitrate * 0.55)) return 'poor';
  if (loss >= 3 || rtt >= 250 || (available !== null && bitrate > 0 && available < bitrate * 0.9)) return 'fair';
  if (loss >= 1 || rtt >= 140) return 'good';
  return 'excellent';
}

/**
 * Host-side WebRTC fan-out: one RTCPeerConnection per viewer, built from the live
 * tracks captured off the host's local <video> element. The host is always the
 * offerer. Each offer is tagged with a pcId so stale answers / ICE candidates from
 * a previous connection are ignored safely.
 */
export class HostPeerManager {
  private readonly viewers = new Map<string, PeerEntry>();
  private stream: MediaStream | null = null;
  private statsTimer: number | null = null;
  private sampling = false;
  private destroyed = false;
  private latest: HostStatsSnapshot | null = null;
  private iceServers: RTCIceServer[];
  private readonly options: HostPeerOptionsResolved;

  constructor(options: HostPeerOptions) {
    this.options = { ...options, iceServers: options.iceServers };
    this.iceServers = options.iceServers;
    this.statsTimer = window.setInterval(() => {
      void this.sampleStats();
    }, 2000);
  }

  updateIceServers(iceServers: RTCIceServer[]): void {
    this.iceServers = iceServers;
    this.options.iceServers = iceServers;
  }

  setStream(stream: MediaStream | null): void {
    if (this.destroyed) return;
    this.stream = stream;
    const videoTrack = stream?.getVideoTracks()[0];
    const settings = videoTrack?.getSettings?.() ?? {};
    const height = typeof settings.height === 'number' ? settings.height : undefined;
    for (const entry of this.viewers.values()) {
      if (stream) {
        entry.initialBitrateKbps = recommendedBitrateKbps(height);
        void this.negotiate(entry.viewerId);
      } else {
        this.closePeer(entry);
        entry.connectionState = 'waiting';
        entry.quality = 'offline';
        entry.updatedAt = Date.now();
      }
    }
    this.publishSnapshot();
  }

  /** Reconciles the set of viewer ids (e.g. after a host reconnect). */
  syncViewers(ids: string[]): void {
    if (this.destroyed) return;
    const wanted = new Set(ids);
    for (const id of [...this.viewers.keys()]) {
      if (!wanted.has(id)) this.removeViewer(id);
    }
    for (const id of wanted) {
      if (!this.viewers.has(id)) this.addViewer(id);
    }
  }

  addViewer(viewerId: string): void {
    if (this.destroyed || this.viewers.has(viewerId)) return;
    this.viewers.set(viewerId, this.createEntry(viewerId));
    if (this.stream) void this.negotiate(viewerId);
    else this.publishSnapshot();
  }

  removeViewer(viewerId: string): void {
    const entry = this.viewers.get(viewerId);
    if (!entry) return;
    this.closePeer(entry);
    this.viewers.delete(viewerId);
    this.publishSnapshot();
  }

  /** Closes and recreates every peer connection using the current stream. */
  reofferAll(): void {
    if (this.destroyed || !this.stream) return;
    for (const viewerId of this.viewers.keys()) void this.negotiate(viewerId);
  }

  reofferViewer(viewerId: string): void {
    if (this.destroyed || !this.stream) return;
    if (!this.viewers.has(viewerId)) this.addViewer(viewerId);
    else void this.negotiate(viewerId);
  }

  handleSignal(fromId: string, kind: RtcSignalKind, data: RtcSignalData): void {
    if (this.destroyed) return;
    const entry = this.viewers.get(fromId);
    if (!entry || !entry.pc || !entry.pcId) return;
    if (data.pcId !== entry.pcId) return; // stale candidate/answer from a closed generation
    const pc = entry.pc;

    if (kind === 'answer') {
      if (!data.sdp || entry.answerApplied) return;
      entry.answerApplied = true;
      void (async () => {
        try {
          await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
          if (entry.pc !== pc) return;
          await this.flushCandidates(entry);
        } catch {
          if (entry.pc === pc) this.scheduleRecovery(entry, 800);
        }
      })();
      return;
    }

    if (kind === 'ice' && data.candidate) {
      if (pc.remoteDescription) {
        pc.addIceCandidate(data.candidate).catch(() => undefined);
      } else {
        entry.pendingCandidates.push(data.candidate);
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    this.statsTimer = null;
    for (const entry of this.viewers.values()) this.closePeer(entry);
    this.viewers.clear();
    this.stream = null;
  }

  private createEntry(viewerId: string): PeerEntry {
    const initial = recommendedBitrateKbps(undefined);
    return {
      viewerId,
      pcId: null,
      pc: null,
      pendingCandidates: [],
      senders: {},
      connectionState: this.stream ? 'connecting' : 'waiting',
      quality: this.stream ? 'connecting' : 'offline',
      initialBitrateKbps: initial,
      profile: { maxBitrateKbps: initial, scale: 1 },
      recoverStreak: 0,
      lastAdaptAt: 0,
      updatedAt: Date.now(),
      answerApplied: false,
      recoveryTimer: null,
      stats: null,
      prevSample: null,
      width: null,
      height: null,
    };
  }

  private closePeer(entry: PeerEntry): void {
    if (entry.recoveryTimer !== null) {
      window.clearTimeout(entry.recoveryTimer);
      entry.recoveryTimer = null;
    }
    const pc = entry.pc;
    entry.pc = null;
    entry.pcId = null;
    if (pc) {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // already closed
      }
    }
    entry.senders = {};
    entry.pendingCandidates = [];
    entry.prevSample = null;
    entry.stats = null;
    entry.answerApplied = false;
  }

  private async negotiate(viewerId: string): Promise<void> {
    const entry = this.viewers.get(viewerId);
    const stream = this.stream;
    if (!entry || !stream || this.destroyed) return;

    this.closePeer(entry);
    const pcId = randomId();
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle' });
    entry.pc = pc;
    entry.pcId = pcId;
    entry.connectionState = 'connecting';
    entry.quality = 'connecting';
    entry.updatedAt = Date.now();

    const videoTrack = stream.getVideoTracks()[0];
    const settings = videoTrack?.getSettings?.() ?? {};
    entry.initialBitrateKbps = recommendedBitrateKbps(typeof settings.height === 'number' ? settings.height : undefined);
    entry.profile = { maxBitrateKbps: entry.initialBitrateKbps, scale: 1 };
    entry.recoverStreak = 0;
    entry.lastAdaptAt = 0;

    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      entry.senders[track.kind as 'audio' | 'video'] = sender;
    }
    for (const transceiver of pc.getTransceivers()) {
      if (transceiver.receiver.track?.kind === 'video' && 'degradationPreference' in transceiver) {
        try {
          transceiver.degradationPreference = 'balanced';
        } catch {
          // optional tuning
        }
      }
    }

    pc.onicecandidate = (event) => {
      if (!event.candidate || entry.pc !== pc || entry.pcId !== pcId) return;
      this.options.sendSignal(viewerId, 'ice', { pcId, candidate: event.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (entry.pc !== pc) return;
      entry.connectionState = pc.connectionState;
      entry.updatedAt = Date.now();
      if (pc.connectionState === 'connected') {
        this.clearRecovery(entry);
        entry.recoverStreak = 0;
      } else if (pc.connectionState === 'failed') {
        entry.quality = 'poor';
        this.scheduleRecovery(entry, 1200);
      } else if (pc.connectionState === 'disconnected') {
        this.scheduleRecovery(entry, 4500);
      }
      this.publishSnapshot();
    };

    try {
      await this.applyEncodingProfile(entry);
      const offer = await pc.createOffer();
      if (entry.pc !== pc) return;
      await pc.setLocalDescription(offer);
      if (entry.pc !== pc) return;
      await this.applyEncodingProfile(entry);
      const sdp = pc.localDescription?.sdp ?? offer.sdp;
      if (!sdp) throw new Error('Empty local SDP');
      this.options.sendSignal(viewerId, 'offer', { pcId, sdp });
      this.publishSnapshot();
    } catch {
      if (entry.pc === pc) this.scheduleRecovery(entry, 1500);
    }
  }

  private scheduleRecovery(entry: PeerEntry, delayMs: number): void {
    if (entry.recoveryTimer !== null) return;
    entry.recoveryTimer = window.setTimeout(() => {
      entry.recoveryTimer = null;
      if (this.destroyed || !this.stream) return;
      const current = this.viewers.get(entry.viewerId);
      if (current !== entry || !entry.pc) return;
      if (entry.pc.connectionState === 'failed' || entry.pc.connectionState === 'disconnected') {
        void this.negotiate(entry.viewerId);
      }
    }, delayMs);
  }

  private clearRecovery(entry: PeerEntry): void {
    if (entry.recoveryTimer !== null) {
      window.clearTimeout(entry.recoveryTimer);
      entry.recoveryTimer = null;
    }
  }

  private async flushCandidates(entry: PeerEntry): Promise<void> {
    const pc = entry.pc;
    if (!pc) return;
    const queued = entry.pendingCandidates.splice(0, entry.pendingCandidates.length);
    for (const candidate of queued) {
      if (entry.pc !== pc) return;
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // a candidate can legitimately be rejected after an ICE restart
      }
    }
  }

  private async applyEncodingProfile(entry: PeerEntry, includeAudio = true): Promise<void> {
    const videoSender = entry.senders.video;
    if (videoSender) {
      try {
        const params = videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        params.encodings[0].maxBitrate = Math.max(100_000, Math.round(entry.profile.maxBitrateKbps * 1000));
        params.encodings[0].scaleResolutionDownBy = entry.profile.scale;
        params.degradationPreference = 'balanced';
        await videoSender.setParameters(params);
      } catch {
        // maxBitrate / scaleResolutionDownBy are not writable in every browser yet.
      }
    }
    const audioSender = includeAudio ? entry.senders.audio : undefined;
    if (audioSender) {
      try {
        const params = audioSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        params.encodings[0].maxBitrate = 128_000;
        await audioSender.setParameters(params);
      } catch {
        // optional
      }
    }
  }

  private async sampleStats(): Promise<void> {
    if (this.sampling || this.destroyed) return;
    this.sampling = true;
    try {
      for (const entry of this.viewers.values()) {
        const pc = entry.pc;
        if (!pc) {
          if (entry.connectionState !== 'waiting') {
            entry.connectionState = this.stream ? 'connecting' : 'waiting';
            entry.quality = this.stream ? 'connecting' : 'offline';
          }
          continue;
        }
        try {
          const report = await pc.getStats();
          if (entry.pc !== pc) continue;
          await this.processStats(entry, pc, report);
        } catch {
          // getStats may reject while a connection is closing
        }
      }
      this.publishSnapshot();
    } finally {
      this.sampling = false;
    }
  }

  private async processStats(entry: PeerEntry, pc: RTCPeerConnection, report: RTCStatsReport): Promise<void> {
    interface OutboundInfo {
      id: string;
      bytesSent?: number;
      framesPerSecond?: number;
      frameWidth?: number;
      frameHeight?: number;
    }
    interface CandidatePairInfo {
      currentRoundTripTime?: number;
      availableOutgoingBitrate?: number;
      nominated?: boolean;
      state?: string;
    }
    let outVideo: OutboundInfo | null = null;
    let outAudio: OutboundInfo | null = null;
    const remoteInboundByLocal = new Map<string, { fractionLost?: number; roundTripTime?: number }>();
    let pair: CandidatePairInfo | null = null;
    let fallbackPair: CandidatePairInfo | null = null;

    for (const raw of report.values()) {
      const stat = raw as unknown as Record<string, unknown> & { type: string; id: string };
      if (stat.type === 'outbound-rtp' && !stat.isRemote) {
        const info: OutboundInfo = {
          id: stat.id,
          bytesSent: stat.bytesSent as number | undefined,
          framesPerSecond: stat.framesPerSecond as number | undefined,
          frameWidth: stat.frameWidth as number | undefined,
          frameHeight: stat.frameHeight as number | undefined,
        };
        if (stat.kind === 'video') outVideo = info;
        else if (stat.kind === 'audio') outAudio = info;
      } else if (stat.type === 'remote-inbound-rtp') {
        remoteInboundByLocal.set(String(stat.localId ?? ''), {
          fractionLost: stat.fractionLost as number | undefined,
          roundTripTime: stat.roundTripTime as number | undefined,
        });
      } else if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
        const candidatePair = stat as unknown as {
          currentRoundTripTime?: number;
          availableOutgoingBitrate?: number;
          nominated?: boolean;
          state?: string;
        };
        if (stat.nominated) pair = candidatePair;
        else fallbackPair = candidatePair;
      }
    }
    const selectedPair = pair ?? fallbackPair;

    const now = performance.now();
    const videoBytes = outVideo?.bytesSent ?? 0;
    const audioBytes = outAudio?.bytesSent ?? 0;
    let videoKbps = 0;
    let audioKbps = 0;
    if (entry.prevSample) {
      const dt = (now - entry.prevSample.at) / 1000;
      if (dt > 0.2) {
        videoKbps = Math.max(0, ((videoBytes - entry.prevSample.videoBytes) * 8) / dt / 1000);
        audioKbps = Math.max(0, ((audioBytes - entry.prevSample.audioBytes) * 8) / dt / 1000);
      }
    }
    entry.prevSample = { at: now, videoBytes, audioBytes };
    const bitrateKbps = Math.round(videoKbps + audioKbps);

    const remoteInbound = (outVideo && remoteInboundByLocal.get(outVideo.id)) || (outAudio && remoteInboundByLocal.get(outAudio.id)) || null;
    const packetLossPct = Math.max(0, Math.min(100, (remoteInbound?.fractionLost ?? 0) * 100));
    const rawRtt = selectedPair?.currentRoundTripTime ?? remoteInbound?.roundTripTime;
    const rttMs = typeof rawRtt === 'number' && Number.isFinite(rawRtt) ? Math.round(rawRtt * 1000) : 0;
    const availableOutgoingKbps =
      typeof selectedPair?.availableOutgoingBitrate === 'number' && Number.isFinite(selectedPair.availableOutgoingBitrate)
        ? Math.round(selectedPair.availableOutgoingBitrate / 1000)
        : null;

    const state = pc.connectionState;
    const quality = classifyHostQuality(state, packetLossPct, rttMs, bitrateKbps, availableOutgoingKbps);
    entry.connectionState = state;
    entry.quality = quality;
    entry.updatedAt = Date.now();
    if (outVideo?.frameWidth && outVideo?.frameHeight) {
      entry.width = Math.round(outVideo.frameWidth);
      entry.height = Math.round(outVideo.frameHeight);
    }

    const peerStats: HostPeerStats = {
      peerId: entry.viewerId,
      connectionState: state,
      quality,
      bitrateKbps,
      videoBitrateKbps: Math.round(videoKbps),
      audioBitrateKbps: Math.round(audioKbps),
      rttMs,
      packetLossPct,
      availableOutgoingKbps,
      width: entry.width,
      height: entry.height,
      fps: typeof outVideo?.framesPerSecond === 'number' ? Math.round(outVideo.framesPerSecond) : null,
      profile: { ...entry.profile },
      updatedAt: entry.updatedAt,
    };

    await this.adapt(entry, peerStats, now);
    entry.stats = peerStats;
  }

  private async adapt(entry: PeerEntry, peer: HostPeerStats, now: number): Promise<void> {
    if (!entry.pc || entry.connectionState !== 'connected') {
      entry.recoverStreak = 0;
      return;
    }
    const current = entry.profile;
    const available = peer.availableOutgoingKbps;
    const loss = peer.packetLossPct;
    const rtt = peer.rttMs;

    const congested = (available !== null && available < current.maxBitrateKbps * 0.9) || loss >= 6 || rtt >= 500;
    let next = current;
    let changed = false;

    if (congested) {
      entry.recoverStreak = 0;
      if (now - entry.lastAdaptAt >= 4500) {
        let bitrate = Math.max(350, Math.round((current.maxBitrateKbps * 0.8) / 50) * 50);
        if (available !== null) {
          bitrate = Math.min(bitrate, Math.max(350, Math.round((available * 0.85) / 50) * 50));
        }
        const scale = current.scale < 2.5 ? Math.min(2.5, Math.round(current.scale * 1.2 * 100) / 100) : current.scale;
        if (bitrate < current.maxBitrateKbps || scale > current.scale) {
          next = { maxBitrateKbps: bitrate, scale };
          changed = true;
        }
        entry.lastAdaptAt = now;
      }
    } else {
      const canRecover = current.maxBitrateKbps < entry.initialBitrateKbps || current.scale > 1;
      const comfortable = (available === null || available > current.maxBitrateKbps * 1.9) && loss <= 2 && rtt < 250;
      if (canRecover && comfortable) {
        entry.recoverStreak += 1;
        if (entry.recoverStreak >= 3 && now - entry.lastAdaptAt >= 6000) {
          const bitrate = Math.min(
            entry.initialBitrateKbps,
            Math.max(current.maxBitrateKbps + 100, Math.round((current.maxBitrateKbps * 1.18) / 50) * 50),
          );
          const scale = Math.max(1, Math.round((current.scale / 1.12) * 100) / 100);
          if (bitrate !== current.maxBitrateKbps || scale !== current.scale) {
            next = { maxBitrateKbps: bitrate, scale };
            changed = true;
            entry.lastAdaptAt = now;
            entry.recoverStreak = 0;
          }
        }
      } else {
        entry.recoverStreak = 0;
      }
    }

    if (changed) {
      entry.profile = next;
      peer.profile = { ...next };
      // Only touch the video sender during live adaptation: re-applying audio
      // sender parameters mid-stream is unnecessary and can interrupt audio RTP.
      await this.applyEncodingProfile(entry, false);
    }
  }

  private publishSnapshot(): void {
    if (this.destroyed) return;
    const peers: Record<string, HostPeerStats> = {};
    let total = 0;
    for (const entry of this.viewers.values()) {
      const state = entry.connectionState;
      const fallbackQuality: Quality = state === 'failed' || state === 'disconnected' ? 'poor' : this.stream ? 'connecting' : 'offline';
      const peer: HostPeerStats =
        entry.pc && entry.stats
          ? {
              ...entry.stats,
              connectionState: state,
              quality: state === 'failed' || state === 'disconnected' ? 'poor' : state === 'connected' || state === 'completed' ? entry.stats.quality : 'connecting',
              profile: { ...entry.profile },
              updatedAt: entry.updatedAt,
            }
          : {
              peerId: entry.viewerId,
              connectionState: state,
              quality: fallbackQuality,
              bitrateKbps: 0,
              videoBitrateKbps: 0,
              audioBitrateKbps: 0,
              rttMs: 0,
              packetLossPct: 0,
              availableOutgoingKbps: null,
              width: entry.width,
              height: entry.height,
              fps: null,
              profile: { ...entry.profile },
              updatedAt: entry.updatedAt,
            };
      peers[entry.viewerId] = peer;
      total += peer.bitrateKbps;
    }
    this.latest = { totalBitrateKbps: total, peers, sampledAt: Date.now() };
    this.options.onStats?.(this.latest);
  }
}
