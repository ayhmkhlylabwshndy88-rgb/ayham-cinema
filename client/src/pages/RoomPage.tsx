import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  AlertTriangle,
  Check,
  Clapperboard,
  Clock,
  Copy,
  Crown,
  DoorOpen,
  Film,
  Home,
  Loader2,
  LogOut,
  MessageCircle,
  Phone,
  PhoneCall,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sparkles,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Brand } from '../components/Brand';
import { CinematicBackground } from '../components/CinematicBackground';
import { LanguageToggle } from '../components/LanguageToggle';
import { Modal } from '../components/Modal';
import { HostStudio } from '../components/HostStudio';
import { ViewerStage } from '../components/ViewerStage';
import { ParticipantList } from '../components/ParticipantList';
import { ChatPanel } from '../components/ChatPanel';
import { DiagnosticsPanel } from '../components/DiagnosticsPanel';
import { CallPanel, type CallNoticeKey } from '../components/CallPanel';
import { useI18n } from '../i18n/I18nContext';
import { useSettings } from '../context/SettingsContext';
import type {
  AckResponse,
  CallJoinAckData,
  CallMember,
  ChatMessage,
  HostStatsSnapshot,
  IceConfigData,
  JoinAckData,
  ParticipantRole,
  PlaybackState,
  PlaybackUpdate,
  PublicParticipant,
  RtcSignalData,
  RtcSignalKind,
  ViewerStatsSnapshot,
} from '../types';
import { getIceConfig } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { errorMessage } from '../lib/errors';
import { formatBitrate, prettyRoomCode } from '../lib/format';
import { inviteLink, navigate } from '../lib/router';
import {
  clearPendingViewerJoin,
  clearSession,
  loadSession,
  saveSession,
  takePendingViewerJoin,
  type PendingViewerJoin,
  type StoredSession,
} from '../lib/session';
import { HostPeerManager } from '../webrtc/HostPeerManager';
import { ViewerPeerManager } from '../webrtc/ViewerPeerManager';
import {
  CallManager,
  CallMediaError,
  acquireCameraStream,
  acquireVoiceStream,
  isCallMediaAvailable,
  resolveCallMediaError,
} from '../webrtc/CallManager';

type Phase = 'boot' | 'joined' | 'closed' | 'fatal';
type SidebarTab = 'participants' | 'chat' | 'call' | 'diagnostics';
type MobilePanel = 'watch' | 'people' | 'chat' | 'call';

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // already stopped
    }
  }
}

interface Me {
  id: string;
  role: ParticipantRole;
  displayName: string;
}

interface RoomMeta {
  code: string;
  title: string;
  hostId: string;
  maxParticipants: number;
  locked: boolean;
}

interface FatalState {
  code: string;
  detail?: string;
  replaced?: boolean;
}

function sortParticipants(list: PublicParticipant[]): PublicParticipant[] {
  return [...list].sort((a, b) => {
    if (a.role !== b.role) return a.role === 'host' ? -1 : 1;
    return a.joinedAt - b.joinedAt;
  });
}

const KNOWN_CLOSED_REASONS = new Set(['HOST_LEFT', 'HOST_TIMEOUT', 'ROOM_EXPIRED', 'SERVER_SHUTDOWN']);
const RETRYABLE_FATAL = new Set(['NETWORK_ERROR', 'NETWORK_TIMEOUT', 'INTERNAL_ERROR', 'SERVER_BUSY', 'RATE_LIMITED']);

export function RoomPage({ code }: { code: string }) {
  const { t } = useI18n();
  const { signalingUrl, openSettings } = useSettings();

  /* ------------------------------- UI state ------------------------------- */
  const [phase, setPhase] = useState<Phase>('boot');
  const [fatal, setFatal] = useState<FatalState | null>(null);
  const [closedReason, setClosedReason] = useState('UNKNOWN');
  const [me, setMe] = useState<Me | null>(null);
  const [roomMeta, setRoomMeta] = useState<RoomMeta | null>(null);
  const [participants, setParticipants] = useState<PublicParticipant[]>([]);
  const [hostOnline, setHostOnline] = useState(false);
  const [playback, setPlayback] = useState<PlaybackState | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [socketConnected, setSocketConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [slowConnect, setSlowConnect] = useState(false);
  const [clockOffset, setClockOffset] = useState(0);
  const [iceConfig, setIceConfig] = useState<IceConfigData | null>(null);
  const [hostStats, setHostStats] = useState<HostStatsSnapshot | null>(null);
  const [viewerStats, setViewerStats] = useState<ViewerStatsSnapshot | null>(null);
  const [viewerPeerState, setViewerPeerState] = useState('');
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [localMuted, setLocalMuted] = useState(false);
  const [tab, setTab] = useState<SidebarTab>('participants');
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>('watch');
  const [unreadChat, setUnreadChat] = useState(0);
  const [callMembers, setCallMembers] = useState<CallMember[]>([]);
  const [callActive, setCallActive] = useState(false);
  const [callStarting, setCallStarting] = useState(false);
  const [callMuted, setCallMuted] = useState(false);
  const [callCameraOn, setCallCameraOn] = useState(false);
  const [callCameraStarting, setCallCameraStarting] = useState(false);
  const [callLocalStream, setCallLocalStream] = useState<MediaStream | null>(null);
  const [callRemoteStreams, setCallRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [callPeerStates, setCallPeerStates] = useState<Record<string, string>>({});
  const [callError, setCallError] = useState<string | null>(null);
  const [callNotice, setCallNotice] = useState<CallNoticeKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [nonce, setNonce] = useState(0);

  /* -------------------------------- Refs ---------------------------------- */
  const socketRef = useRef<Socket | null>(null);
  const hostMgrRef = useRef<HostPeerManager | null>(null);
  const viewerMgrRef = useRef<ViewerPeerManager | null>(null);
  const clockOffsetRef = useRef(0);
  const joinedRef = useRef(false);
  const meRef = useRef<Me | null>(null);
  const roomMetaRef = useRef<RoomMeta | null>(null);
  const participantsRef = useRef<PublicParticipant[]>([]);
  const playbackRef = useRef<PlaybackState | null>(null);
  const hostOnlineRef = useRef(false);
  const hostStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const latestPlaybackRef = useRef<PlaybackUpdate | null>(null);
  const sentPlaybackRef = useRef('');
  const intentionalLeaveRef = useRef(false);
  const iceServersRef = useRef<RTCIceServer[]>([]);
  const timersRef = useRef<Set<number>>(new Set());
  const clockTimerRef = useRef<number | null>(null);
  const tabRef = useRef<SidebarTab>('participants');
  const syncClockRef = useRef<() => void>(() => undefined);
  const copiedTimerRef = useRef<number | null>(null);
  const callMgrRef = useRef<CallManager | null>(null);
  const callActiveRef = useRef(false);
  const callStartingRef = useRef(false);
  const callCameraStartingRef = useRef(false);
  const callAudioStreamRef = useRef<MediaStream | null>(null);
  const callCameraStreamRef = useRef<MediaStream | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  /*
   * Lite effects inside live rooms: the large animated aurora layers, animated grain
   * and backdrop-filter glass are expensive for the GPU/compositor. While a room is
   * open (especially while the host is capturing and encoding the movie), freeze the
   * decoration and drop backdrop blur so all available rendering time goes to video.
   */
  useEffect(() => {
    const root = document.documentElement;
    if (phase === 'joined') root.dataset.fx = 'lite';
    else if (root.dataset.fx === 'lite') delete root.dataset.fx;
    return () => {
      if (root.dataset.fx === 'lite') delete root.dataset.fx;
    };
  }, [phase]);

  const trackTimeout = useCallback((fn: () => void, ms: number): number => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const applyRemoteStream = useCallback((stream: MediaStream | null) => {
    remoteStreamRef.current = stream;
    setRemoteStream(stream);
  }, []);

  /* --------------------------- WebRTC manager glue ------------------------- */

  const emitSignal = useCallback((targetId: string, kind: RtcSignalKind, data: RtcSignalData) => {
    const s = socketRef.current;
    if (!s?.connected) return;
    s.timeout(6000).emit('rtc:signal', { targetId, kind, data }, (err: Error | null, res?: AckResponse) => {
      if (err || !res || res.ok) return;
      // TARGET_OFFLINE / TARGET_NOT_FOUND simply mean the peer vanished; the host cleans
      // up its entry through participant events. Rate limiting is enforced server-side.
    });
  }, []);

  const requestOffer = useCallback(() => {
    const s = socketRef.current;
    if (!s?.connected || !joinedRef.current) return;
    s.timeout(6000).emit('rtc:request-offer', {}, () => undefined);
  }, []);

  const ensureHostManager = useCallback((): HostPeerManager => {
    if (hostMgrRef.current) return hostMgrRef.current;
    const mgr = new HostPeerManager({
      iceServers: iceServersRef.current,
      sendSignal: emitSignal,
      onStats: (snapshot) => {
        if (hostMgrRef.current === mgr) setHostStats(snapshot);
      },
    });
    hostMgrRef.current = mgr;
    if (hostStreamRef.current) mgr.setStream(hostStreamRef.current);
    return mgr;
  }, [emitSignal]);

  const ensureViewerManager = useCallback((): ViewerPeerManager => {
    if (viewerMgrRef.current) return viewerMgrRef.current;
    const mgr = new ViewerPeerManager({
      iceServers: iceServersRef.current,
      sendSignal: emitSignal,
      requestOffer,
      onStream: (stream) => {
        if (viewerMgrRef.current === mgr) applyRemoteStream(stream);
      },
      onState: (state) => {
        if (viewerMgrRef.current === mgr) setViewerPeerState(state);
      },
      onStats: (snapshot) => {
        if (viewerMgrRef.current === mgr) setViewerStats(snapshot);
      },
    });
    viewerMgrRef.current = mgr;
    return mgr;
  }, [applyRemoteStream, emitSignal, requestOffer]);

  const destroyManagers = useCallback(() => {
    const hostMgr = hostMgrRef.current;
    hostMgrRef.current = null;
    if (hostMgr) hostMgr.destroy();
    const viewerMgr = viewerMgrRef.current;
    viewerMgrRef.current = null;
    if (viewerMgr) viewerMgr.destroy();
    remoteStreamRef.current = null;
    setRemoteStream(null);
    setHostStats(null);
    setViewerStats(null);
    setViewerPeerState('');
  }, []);

  /* ------------------------------- Clock sync ------------------------------ */

  const syncClock = useCallback(() => {
    const s = socketRef.current;
    if (!s?.connected) return;
    const samples: { offset: number; rtt: number }[] = [];
    let settled = 0;
    let finished = false;
    const finalize = () => {
      if (finished || samples.length === 0) return;
      finished = true;
      samples.sort((a, b) => a.rtt - b.rtt);
      const best = samples[0];
      const next = Math.round(best.offset);
      clockOffsetRef.current = next;
      setClockOffset(next);
    };
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      s.timeout(3000).emit('ping:time', { t0 }, (err: Error | null, res?: { t0?: number; serverTime?: number }) => {
        settled += 1;
        if (!err && res && typeof res.serverTime === 'number') {
          const t1 = Date.now();
          samples.push({ offset: res.serverTime - (t0 + t1) / 2, rtt: t1 - t0 });
        }
        if (settled === 3) finalize();
      });
    }
    window.setTimeout(finalize, 3200);
    if (clockTimerRef.current === null) {
      clockTimerRef.current = window.setInterval(() => {
        if (joinedRef.current && socketRef.current?.connected) syncClockRef.current();
      }, 20_000);
    }
  }, []);
  syncClockRef.current = syncClock;

  /* ---------------------------- Host playback ----------------------------- */

  const sendPlayback = useCallback((update: PlaybackUpdate, force = false) => {
    latestPlaybackRef.current = update;
    const s = socketRef.current;
    if (!s?.connected || !joinedRef.current || meRef.current?.role !== 'host') return;
    const key = JSON.stringify(update);
    if (!force && key === sentPlaybackRef.current) return;
    sentPlaybackRef.current = key;
    s.timeout(5000).emit('playback:update', update, (err: Error | null, res?: AckResponse<{ seq: number }>) => {
      if (err || !res || res.ok === false) {
        if (sentPlaybackRef.current === key) sentPlaybackRef.current = '';
      }
    });
  }, []);

  const handleHostPlayback = useCallback(
    (update: PlaybackUpdate) => {
      sendPlayback(update);
    },
    [sendPlayback],
  );

  const handleHostStream = useCallback((stream: MediaStream | null) => {
    hostStreamRef.current = stream;
    if (hostMgrRef.current) hostMgrRef.current.setStream(stream);
  }, []);

  /* ------------------------ Voice / video call glue ----------------------- */

  const emitCallSignal = useCallback((targetId: string, kind: RtcSignalKind, data: RtcSignalData) => {
    const s = socketRef.current;
    if (!s?.connected) return;
    s.timeout(6000).emit('call:signal', { targetId, kind, data }, () => undefined);
  }, []);

  const emitCallMedia = useCallback((cameraOn: boolean) => {
    const s = socketRef.current;
    if (!s?.connected) return;
    s.timeout(5000).emit('call:media', { cameraOn }, (err: Error | null, res?: AckResponse) => {
      if (err || !res || res.ok) return;
      setCallError(res.error.code);
    });
  }, []);

  /**
   * Tears down the local call: closes every call RTCPeerConnection, stops the microphone
   * and camera tracks, and resets call UI state. Optionally notifies the server and shows
   * a notice (e.g. when the signaling socket dropped mid-call).
   */
  const cleanupCall = useCallback(
    (options: { emitLeave?: boolean; notice?: CallNoticeKey | null } = {}) => {
      const mgr = callMgrRef.current;
      callMgrRef.current = null;
      if (mgr) mgr.destroy();
      stopMediaStream(callAudioStreamRef.current);
      callAudioStreamRef.current = null;
      stopMediaStream(callCameraStreamRef.current);
      callCameraStreamRef.current = null;
      const wasActive = callActiveRef.current || Boolean(mgr);
      callActiveRef.current = false;
      callStartingRef.current = false;
      callCameraStartingRef.current = false;
      setCallActive(false);
      setCallStarting(false);
      setCallCameraOn(false);
      setCallCameraStarting(false);
      setCallMuted(false);
      setCallLocalStream(null);
      setCallRemoteStreams({});
      setCallPeerStates({});
      if (options.notice !== undefined) setCallNotice(options.notice);
      if (options.emitLeave && wasActive) {
        const s = socketRef.current;
        if (s?.connected) s.timeout(3000).emit('call:leave', {}, () => undefined);
      }
    },
    [],
  );

  /** Requests the microphone and joins the room's call (voice-only by default). */
  const startCall = useCallback(async () => {
    if (callActiveRef.current || callStartingRef.current) return;
    const s = socketRef.current;
    const self = meRef.current;
    if (!s?.connected || !joinedRef.current || !self) {
      setCallError('NETWORK_ERROR');
      return;
    }
    setCallError(null);
    setCallNotice(null);
    if (!isCallMediaAvailable()) {
      setCallError('CALL_UNSUPPORTED');
      return;
    }
    callStartingRef.current = true;
    setCallStarting(true);

    let audio: MediaStream;
    try {
      audio = await acquireVoiceStream();
    } catch (error) {
      callStartingRef.current = false;
      setCallStarting(false);
      setCallError(error instanceof CallMediaError ? error.code : resolveCallMediaError(error, 'microphone'));
      return;
    }
    if (!joinedRef.current || socketRef.current !== s || !s.connected) {
      stopMediaStream(audio);
      callStartingRef.current = false;
      setCallStarting(false);
      return;
    }

    callAudioStreamRef.current = audio;
    const releaseAudio = () => {
      if (callAudioStreamRef.current === audio) {
        stopMediaStream(audio);
        callAudioStreamRef.current = null;
      }
    };

    try {
      s.timeout(8000).emit('call:join', { cameraOn: false }, (err: Error | null, res?: AckResponse<CallJoinAckData>) => {
        if (err || !res) {
          releaseAudio();
          callStartingRef.current = false;
          setCallStarting(false);
          if (joinedRef.current && socketRef.current === s) {
            if (s.connected) s.emit('call:leave', {}, () => undefined);
            setCallError('NETWORK_ERROR');
          }
          return;
        }
        if (!res.ok) {
          releaseAudio();
          callStartingRef.current = false;
          setCallStarting(false);
          setCallError(res.error.code);
          return;
        }
        if (!joinedRef.current || socketRef.current !== s || callAudioStreamRef.current !== audio) {
          releaseAudio();
          callStartingRef.current = false;
          setCallStarting(false);
          return;
        }

        const roster = res.data?.members ?? [];
        setCallMembers(roster);
        // Build the mesh manager synchronously: offers for this brand-new member can be
        // relayed immediately after the server's acknowledgement on the same socket.
        const mgr = new CallManager({
          selfId: self.id,
          getIceServers: () => iceServersRef.current,
          sendSignal: emitCallSignal,
          onRemoteStream: (peerId, stream) => {
            setCallRemoteStreams((prev) => {
              if (stream) {
                if (prev[peerId] === stream) return prev;
                return { ...prev, [peerId]: stream };
              }
              if (!(peerId in prev)) return prev;
              const next = { ...prev };
              delete next[peerId];
              return next;
            });
          },
          onPeerState: (peerId, state) => {
            setCallPeerStates((prev) => (prev[peerId] === state ? prev : { ...prev, [peerId]: state }));
          },
        });
        callMgrRef.current = mgr;
        mgr.setLocalStream(audio);
        callActiveRef.current = true;
        callStartingRef.current = false;
        setCallActive(true);
        setCallStarting(false);
        setCallMuted(false);
        setCallCameraOn(false);
        setCallCameraStarting(false);
        mgr.syncPeers(roster.map((member) => member.participantId));
      });
    } catch {
      releaseAudio();
      callStartingRef.current = false;
      setCallStarting(false);
      setCallError('NETWORK_ERROR');
    }
  }, [emitCallSignal]);

  const handleLeaveCall = useCallback(() => {
    cleanupCall({ emitLeave: true, notice: null });
  }, [cleanupCall]);

  const toggleCallMute = useCallback(() => {
    const audio = callAudioStreamRef.current;
    if (!callActiveRef.current || !audio) return;
    const tracks = audio.getAudioTracks();
    if (tracks.length === 0) return;
    const nextMuted = tracks[0].enabled;
    for (const track of tracks) track.enabled = !nextMuted;
    setCallMuted(nextMuted);
  }, []);

  /** Turns the camera on (requesting permission only now) or off, keeping the call alive. */
  const toggleCallCamera = useCallback(async () => {
    if (!callActiveRef.current || callCameraStartingRef.current) return;
    const mgr = callMgrRef.current;
    if (!mgr) return;
    setCallError(null);

    const existing = callCameraStreamRef.current;
    if (existing) {
      callCameraStreamRef.current = null;
      setCallLocalStream(null);
      setCallCameraOn(false);
      emitCallMedia(false);
      try {
        await mgr.setCameraTrack(null);
      } catch {
        // the peer is gone; local state is already off
      }
      stopMediaStream(existing);
      return;
    }

    if (!isCallMediaAvailable()) {
      setCallError('CALL_UNSUPPORTED');
      return;
    }
    callCameraStartingRef.current = true;
    setCallCameraStarting(true);

    let camera: MediaStream | null = null;
    try {
      camera = await acquireCameraStream();
    } catch (error) {
      callCameraStartingRef.current = false;
      setCallCameraStarting(false);
      setCallError(error instanceof CallMediaError ? error.code : resolveCallMediaError(error, 'camera'));
      return;
    }
    const track = camera?.getVideoTracks()[0] ?? null;
    if (!camera || !track) {
      stopMediaStream(camera);
      callCameraStartingRef.current = false;
      setCallCameraStarting(false);
      setCallError('CALL_CAMERA_FAILED');
      return;
    }
    if (!callActiveRef.current || callMgrRef.current !== mgr) {
      stopMediaStream(camera);
      callCameraStartingRef.current = false;
      setCallCameraStarting(false);
      return;
    }

    callCameraStreamRef.current = camera;
    setCallLocalStream(camera);
    await mgr.setCameraTrack(track);
    if (!callActiveRef.current || callMgrRef.current !== mgr) {
      stopMediaStream(camera);
      callCameraStartingRef.current = false;
      setCallCameraStarting(false);
      return;
    }
    callCameraStartingRef.current = false;
    setCallCameraStarting(false);
    setCallCameraOn(true);
    emitCallMedia(true);
  }, [emitCallMedia]);

  /* ------------------------------ ICE config ------------------------------- */

  useEffect(() => {
    let cancelled = false;
    getIceConfig(signalingUrl)
      .then((data) => {
        if (cancelled) return;
        iceServersRef.current = data.iceServers;
        setIceConfig(data);
        hostMgrRef.current?.updateIceServers(data.iceServers);
        viewerMgrRef.current?.updateIceServers(data.iceServers);
      })
      .catch(() => {
        if (cancelled) return;
        iceServersRef.current = [];
        setIceConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, [signalingUrl]);

  /* ----------------------- Signaling + room lifecycle ---------------------- */

  useEffect(() => {
    const roomCode = code;
    if (!roomCode || roomCode.length !== 6) {
      setFatal({ code: 'ROOM_NOT_FOUND' });
      setPhase('fatal');
      return;
    }
    const initialSession = loadSession(roomCode);
    const pending = takePendingViewerJoin(roomCode);
    const hasHostCred = initialSession?.role === 'host' && Boolean(initialSession.resumeToken);
    const hasViewerCred = initialSession?.role === 'viewer' && Boolean(initialSession.resumeToken);
    if (!hasHostCred && !hasViewerCred && !pending) {
      navigate(`/join/${roomCode}`, { replace: true });
      return;
    }

    let disposed = false;
    let joinInFlight = false;
    let activeSession: StoredSession | null = initialSession;
    let pendingJoin: PendingViewerJoin | null = hasHostCred || hasViewerCred ? null : pending;

    joinedRef.current = false;
    sentPlaybackRef.current = '';
    setSlowConnect(false);
    setReconnecting(false);
    setFatal(null);

    const s = io(signalingUrl, {
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 700,
      reconnectionDelayMax: 3500,
      randomizationFactor: 0.4,
      timeout: 12_000,
      autoConnect: true,
    });
    socketRef.current = s;

    const slowTimer = window.setTimeout(() => {
      if (!disposed && !joinedRef.current && !s.connected) setSlowConnect(true);
    }, 6000);

    const applyParticipants = (updater: (prev: PublicParticipant[]) => PublicParticipant[]) => {
      const next = updater(participantsRef.current);
      participantsRef.current = next;
      setParticipants(next);
    };

    const upsertParticipant = (participant: PublicParticipant) => {
      if (!participant || !participant.id) return;
      applyParticipants((prev) => {
        const exists = prev.some((p) => p.id === participant.id);
        return exists
          ? sortParticipants(prev.map((p) => (p.id === participant.id ? participant : p)))
          : sortParticipants([...prev, participant]);
      });
    };

    const buildJoinPayload = () => {
      if (activeSession?.resumeToken) {
        return {
          roomCode,
          displayName: activeSession.displayName ?? (activeSession.role === 'host' ? 'Host' : 'Viewer'),
          resumeToken: activeSession.resumeToken,
        };
      }
      if (pendingJoin) {
        return {
          roomCode,
          displayName: pendingJoin.displayName,
          password: pendingJoin.password || undefined,
        };
      }
      return null;
    };

    const scheduleReconnect = (delay: number) => {
      if (disposed) return;
      trackTimeout(() => {
        if (disposed || joinedRef.current) return;
        try {
          s.disconnect();
        } catch {
          // ignore
        }
        s.connect();
      }, delay);
    };

    const handleJoinAck = (res: AckResponse<JoinAckData> | undefined, ackError: Error | null) => {
      joinInFlight = false;
      if (disposed) return;
      if (ackError || !res) {
        scheduleReconnect(1200);
        return;
      }
      if (!res.ok) {
        const errCode = res.error.code;
        if (errCode === 'INVALID_TOKEN' && activeSession?.role === 'viewer') {
          clearSession(roomCode);
          clearPendingViewerJoin();
          s.disconnect();
          navigate(`/join/${roomCode}`, { replace: true });
          return;
        }
        if (!joinedRef.current) {
          s.disconnect();
          if (errCode === 'INVALID_TOKEN' || errCode === 'ROOM_NOT_FOUND') clearSession(roomCode);
          setFatal({ code: errCode, detail: res.error.message });
          setPhase('fatal');
          setReconnecting(false);
        }
        return;
      }

      const data = res.data;
      if (!data) {
        scheduleReconnect(1200);
        return;
      }

      joinedRef.current = true;
      const role = data.role;
      const token = data.resumeToken ?? activeSession?.resumeToken;
      activeSession = {
        roomCode,
        role,
        resumeToken: token,
        displayName: data.participant.displayName,
        title: data.room.title,
        participantId: data.participant.id,
      };
      saveSession(activeSession);
      if (role === 'viewer') clearPendingViewerJoin();
      pendingJoin = null;

      const nextMe: Me = { id: data.participant.id, role, displayName: data.participant.displayName };
      meRef.current = nextMe;
      setMe(nextMe);

      const nextMeta: RoomMeta = {
        code: data.room.code,
        title: data.room.title,
        hostId: data.room.hostId,
        maxParticipants: data.room.maxParticipants,
        locked: data.room.locked,
      };
      roomMetaRef.current = nextMeta;
      setRoomMeta(nextMeta);

      participantsRef.current = sortParticipants(data.room.participants);
      setParticipants(participantsRef.current);
      hostOnlineRef.current = data.room.hostOnline;
      setHostOnline(data.room.hostOnline);
      playbackRef.current = data.room.playback;
      setPlayback(data.room.playback);
      setChat(data.room.chat);
      setCallMembers(data.room.call ?? []);
      setReconnecting(false);
      setSlowConnect(false);
      setPhase('joined');

      if (role === 'host') {
        const mgr = ensureHostManager();
        if (hostStreamRef.current) {
          mgr.setStream(hostStreamRef.current);
          mgr.syncViewers(
            data.room.participants.filter((p) => p.role === 'viewer' && p.online).map((p) => p.id),
          );
          mgr.reofferAll();
        } else {
          mgr.syncViewers(
            data.room.participants.filter((p) => p.role === 'viewer' && p.online).map((p) => p.id),
          );
        }
        if (latestPlaybackRef.current) {
          sentPlaybackRef.current = '';
          sendPlayback(latestPlaybackRef.current, true);
        }
      } else {
        ensureViewerManager();
        const currentPlayback = data.room.playback;
        if (currentPlayback.sourceActive && data.room.hostOnline) {
          trackTimeout(() => {
            if (disposed || !joinedRef.current) return;
            if (!remoteStreamRef.current) viewerMgrRef.current?.requestOffer();
          }, 5000);
        }
      }
      syncClock();
    };

    const attemptJoin = () => {
      if (disposed || joinInFlight || joinedRef.current || !s.connected) return;
      const payload = buildJoinPayload();
      if (!payload) return;
      joinInFlight = true;
      s.timeout(12_000).emit(
        'room:join',
        payload,
        (err: Error | null, res?: AckResponse<JoinAckData>) => handleJoinAck(res, err),
      );
    };

    s.on('connect', () => {
      if (disposed) return;
      setSocketConnected(true);
      setSlowConnect(false);
      attemptJoin();
    });

    s.on('disconnect', () => {
      if (disposed) return;
      setSocketConnected(false);
      if (joinedRef.current) {
        joinedRef.current = false;
        setReconnecting(true);
      }
      // A dropped signaling socket cannot keep call negotiations alive; end the local call.
      if (callActiveRef.current) cleanupCall({ notice: 'call.notice.disconnected' });
    });

    s.on('connect_error', () => {
      if (disposed) return;
      setSocketConnected(false);
    });

    s.on('rtc:signal', (payload: { fromId?: string; kind?: RtcSignalKind; data?: RtcSignalData }) => {
      if (disposed || !payload?.fromId || !payload.kind || !payload.data) return;
      if (meRef.current?.role === 'host') {
        hostMgrRef.current?.handleSignal(payload.fromId, payload.kind, payload.data);
      } else {
        viewerMgrRef.current?.handleSignal(payload.fromId, payload.kind, payload.data);
      }
    });

    s.on('rtc:request-offer', (payload: { participantId?: string }) => {
      if (disposed || meRef.current?.role !== 'host' || !payload?.participantId) return;
      const target = participantsRef.current.find((p) => p.id === payload.participantId);
      if (!target || target.role !== 'viewer' || !target.online) return;
      ensureHostManager().reofferViewer(payload.participantId);
    });

    s.on('call:state', (payload: { members?: CallMember[] }) => {
      if (disposed || !payload || !Array.isArray(payload.members)) return;
      const roster = payload.members;
      setCallMembers(roster);
      if (!callActiveRef.current) return;
      const selfId = meRef.current?.id;
      if (selfId && !roster.some((member) => member.participantId === selfId)) {
        // The server removed this participant from the call (e.g. another tab took over).
        cleanupCall({ notice: 'call.notice.ended' });
        return;
      }
      callMgrRef.current?.syncPeers(roster.map((member) => member.participantId));
    });

    s.on('call:signal', (payload: { fromId?: string; kind?: RtcSignalKind; data?: RtcSignalData }) => {
      if (disposed || !payload?.fromId || !payload.kind || !payload.data) return;
      callMgrRef.current?.handleSignal(payload.fromId, payload.kind, payload.data);
    });

    s.on('playback:state', (state: PlaybackState) => {
      if (disposed || !state || typeof state.seq !== 'number') return;
      playbackRef.current = state;
      setPlayback(state);
    });

    s.on('participant:joined', (payload: { participant?: PublicParticipant }) => {
      if (disposed || !payload?.participant) return;
      const participant = payload.participant;
      upsertParticipant(participant);
      if (participant.role === 'host') {
        hostOnlineRef.current = participant.online;
        setHostOnline(participant.online);
      }
      if (meRef.current?.role === 'host' && participant.role === 'viewer' && participant.online) {
        ensureHostManager().addViewer(participant.id);
      }
    });

    s.on('participant:updated', (payload: { participant?: PublicParticipant }) => {
      if (disposed || !payload?.participant) return;
      const participant = payload.participant;
      upsertParticipant(participant);
      if (participant.role === 'host') {
        hostOnlineRef.current = participant.online;
        setHostOnline(participant.online);
        return;
      }
      if (meRef.current?.role === 'host' && participant.role === 'viewer') {
        const mgr = ensureHostManager();
        if (participant.online) mgr.addViewer(participant.id);
        else mgr.removeViewer(participant.id);
      }
    });

    s.on('participant:reconnected', (payload: { participant?: PublicParticipant }) => {
      if (disposed || !payload?.participant) return;
      const participant = payload.participant;
      upsertParticipant(participant);
      if (participant.role === 'host') {
        hostOnlineRef.current = true;
        setHostOnline(true);
        return;
      }
      if (meRef.current?.role === 'host' && participant.role === 'viewer') {
        ensureHostManager().reofferViewer(participant.id);
      }
    });

    s.on('participant:left', (payload: { participantId?: string }) => {
      if (disposed || !payload?.participantId) return;
      const leftId = payload.participantId;
      applyParticipants((prev) => prev.filter((p) => p.id !== leftId));
      hostMgrRef.current?.removeViewer(leftId);
    });

    s.on('host:status', (payload: { online?: boolean }) => {
      if (disposed || !payload) return;
      const online = Boolean(payload.online);
      hostOnlineRef.current = online;
      setHostOnline(online);
    });

    s.on('chat:message', (payload: { message?: ChatMessage }) => {
      if (disposed || !payload?.message?.id) return;
      const message = payload.message;
      setChat((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message].slice(-80)));
      if (message.participantId !== meRef.current?.id && tabRef.current !== 'chat') {
        setUnreadChat((value) => value + 1);
      }
    });

    s.on('room:closed', (payload: { code?: string; reason?: string }) => {
      if (disposed) return;
      joinedRef.current = false;
      if (intentionalLeaveRef.current) return;
      cleanupCall({ notice: null });
      destroyManagers();
      clearSession(roomCode);
      s.disconnect();
      setClosedReason(payload?.reason && KNOWN_CLOSED_REASONS.has(payload.reason) ? payload.reason : 'UNKNOWN');
      setPhase('closed');
      setReconnecting(false);
    });

    s.on('session:replaced', () => {
      if (disposed) return;
      joinedRef.current = false;
      cleanupCall({ notice: null });
      destroyManagers();
      setFatal({ code: 'SESSION_REPLACED', replaced: true });
      setPhase('fatal');
      setReconnecting(false);
      s.disconnect();
    });

    return () => {
      disposed = true;
      window.clearTimeout(slowTimer);
      for (const id of timersRef.current) window.clearTimeout(id);
      timersRef.current.clear();
      if (clockTimerRef.current !== null) {
        window.clearInterval(clockTimerRef.current);
        clockTimerRef.current = null;
      }
      s.removeAllListeners();
      s.disconnect();
      if (socketRef.current === s) socketRef.current = null;
      joinedRef.current = false;
      cleanupCall({});
      const hostMgr = hostMgrRef.current;
      hostMgrRef.current = null;
      if (hostMgr) hostMgr.destroy();
      const viewerMgr = viewerMgrRef.current;
      viewerMgrRef.current = null;
      if (viewerMgr) viewerMgr.destroy();
    };
  }, [
    code,
    signalingUrl,
    nonce,
    applyRemoteStream,
    cleanupCall,
    destroyManagers,
    emitSignal,
    ensureHostManager,
    ensureViewerManager,
    requestOffer,
    sendPlayback,
    syncClock,
    trackTimeout,
  ]);

  /* ------------------------------- Actions -------------------------------- */

  const selectTab = useCallback((next: SidebarTab) => {
    setTab(next);
    tabRef.current = next;
    if (next === 'chat') setUnreadChat(0);
    setMobilePanel(next === 'chat' ? 'chat' : next === 'call' ? 'call' : 'people');
  }, []);

  /** Mobile app-style navigation: picks a sidebar section and scrolls to it when stacked. */
  const focusSidebar = useCallback(
    (next: SidebarTab) => {
      selectTab(next);
      if (typeof window !== 'undefined' && window.matchMedia('(max-width: 1279px)').matches) {
        window.requestAnimationFrame(() => {
          sidebarRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    },
    [selectTab],
  );

  const focusWatch = useCallback(() => {
    selectTab('participants');
    setMobilePanel('watch');
    if (typeof window !== 'undefined') {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    }
  }, [selectTab]);

  const inviteLinkValue = useMemo(() => inviteLink(code), [code]);
  const members = useMemo(() => participants.map((p) => ({ id: p.id, displayName: p.displayName })), [participants]);

  const handleCopyInvite = useCallback(async () => {
    const ok = await copyText(inviteLinkValue);
    setCopied(ok);
    setCopyFailed(!ok);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copiedTimerRef.current = null;
    }, 2000);
  }, [inviteLinkValue]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const handleSendChat = useCallback(
    (text: string) =>
      new Promise<{ ok: boolean; code?: string }>((resolve) => {
        const s = socketRef.current;
        if (!s?.connected || !joinedRef.current) {
          resolve({ ok: false, code: 'NETWORK_ERROR' });
          return;
        }
        s.timeout(6000).emit('chat:send', { text }, (err: Error | null, res?: AckResponse<{ id: string }>) => {
          if (err || !res) {
            resolve({ ok: false, code: 'NETWORK_ERROR' });
            return;
          }
          if (!res.ok) {
            resolve({ ok: false, code: res.error.code });
            return;
          }
          resolve({ ok: true });
        });
      }),
    [],
  );

  const handleReconnectNow = useCallback(() => {
    const s = socketRef.current;
    if (!s) return;
    setReconnecting(true);
    try {
      s.disconnect();
    } catch {
      // ignore
    }
    trackTimeout(() => {
      if (socketRef.current === s && phase !== 'fatal' && phase !== 'closed') s.connect();
    }, 1000);
  }, [phase, trackTimeout]);

  const performLeave = useCallback(() => {
    const s = socketRef.current;
    intentionalLeaveRef.current = true;
    cleanupCall({ notice: null });
    clearSession(code);
    clearPendingViewerJoin();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        s?.disconnect();
      } catch {
        // ignore
      }
      destroyManagers();
      navigate('/', { replace: true });
    };
    if (s?.connected) {
      s.timeout(2500).emit('room:leave', { closeRoom: false }, () => finish());
      trackTimeout(finish, 2800);
    } else {
      finish();
    }
  }, [cleanupCall, code, destroyManagers, trackTimeout]);

  const confirmLeave = useCallback(() => {
    if (leaving) return;
    setLeaving(true);
    performLeave();
  }, [leaving, performLeave]);

  const handleViewerRequestStream = useCallback(() => {
    if (!viewerMgrRef.current) ensureViewerManager();
    viewerMgrRef.current?.requestOffer();
  }, [ensureViewerManager]);

  const handleRetryFatal = useCallback(() => {
    setFatal(null);
    setSlowConnect(false);
    setPhase('boot');
    setNonce((value) => value + 1);
  }, []);

  /* ------------------------------ Derived data ----------------------------- */

  const isHost = me?.role === 'host';
  const joined = phase === 'joined';
  const onlineViewers = useMemo(() => participants.filter((p) => p.role === 'viewer' && p.online), [participants]);
  const degradedPeers = useMemo(() => {
    if (!isHost || !hostStats) return 0;
    return Object.values(hostStats.peers).filter(
      (peer) => peer.connectionState === 'connected' && (peer.quality === 'poor' || peer.quality === 'fair'),
    ).length;
  }, [hostStats, isHost]);

  const connectionChip = !joined || !socketConnected
    ? { text: reconnecting ? t('room.connection.reconnecting') : t('room.connection.offline'), cls: 'border-amber-400/30 bg-amber-400/10 text-amber-100', icon: WifiOff }
    : { text: t('room.connection.live'), cls: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-100', icon: Wifi };

  const ConnectionIcon = connectionChip.icon;
  const leaveTitle = isHost ? t('room.leaveHostButton') : t('room.leaveViewerButton');

  /* ------------------------------- Render ---------------------------------- */

  return (
    <div className="relative min-h-screen" data-testid="room-page" data-phase={phase} data-role={me?.role ?? ''} data-socket={socketConnected ? 'connected' : 'disconnected'}>
      <CinematicBackground />

      {/* Loading / boot screen */}
      {phase === 'boot' ? (
        <div className="flex min-h-screen flex-col items-center justify-center px-5 py-10">
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            className="glass w-full max-w-md rounded-3xl p-7 text-center"
            data-testid="room-boot"
          >
            <div className="flex justify-center">
              <Brand size="md" showTagline />
            </div>
            {slowConnect ? (
              <>
                <div className="mx-auto mt-6 flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/25 bg-amber-400/10 text-amber-200">
                  <WifiOff className="h-6 w-6" />
                </div>
                <h2 className="mt-4 text-lg font-bold text-white">{t('landing.signaling.unreachableTitle')}</h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">
                  {t('landing.signaling.unreachableText', { url: signalingUrl.replace(/^https?:\/\//, '') })}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                  <button type="button" className="btn btn-primary" onClick={handleRetryFatal} data-testid="boot-retry">
                    <RefreshCw className="h-4 w-4" />
                    {t('common.retry')}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={openSettings}>
                    <Settings className="h-4 w-4" />
                    {t('common.openSettings')}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => navigate('/', { replace: true })}>
                    <Home className="h-4 w-4" />
                    {t('room.fatal.home')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="mt-6 flex items-center justify-center gap-3 text-sm text-slate-300">
                  <Loader2 className="h-5 w-5 animate-spin text-violet-300" />
                  {t('room.loading')}
                </div>
                <p className="mt-3 text-xs text-slate-500">{t('room.reconnectWait')}</p>
                <div className="mx-auto mt-5 h-1.5 w-44 overflow-hidden rounded-full bg-white/10">
                  <motion.div
                    className="h-full w-1/3 rounded-full bg-gradient-to-r from-violet-400 to-sky-400"
                    animate={{ x: ['-30%', '240%'] }}
                    transition={{ repeat: Infinity, duration: 1.35, ease: 'easeInOut' }}
                  />
                </div>
              </>
            )}
          </motion.div>
        </div>
      ) : null}

      {/* Closed screen */}
      {phase === 'closed' ? (
        <div className="flex min-h-screen items-center justify-center px-5 py-10" data-testid="room-closed">
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="glass w-full max-w-md rounded-3xl p-7 text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-rose-400/25 bg-rose-500/10 text-rose-200">
              <DoorOpen className="h-7 w-7" />
            </div>
            <h1 className="mt-4 text-xl font-bold text-white">{t('room.closed.title')}</h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-400" data-testid="room-closed-reason">
              {t(`room.closed.${closedReason}` as 'room.closed.UNKNOWN')}
            </p>
            <button type="button" className="btn btn-primary mt-6" onClick={() => navigate('/', { replace: true })} data-testid="closed-home">
              <Home className="h-4 w-4" />
              {t('room.closed.goHome')}
            </button>
          </motion.div>
        </div>
      ) : null}

      {/* Fatal screen */}
      {phase === 'fatal' ? (
        <div className="flex min-h-screen items-center justify-center px-5 py-10" data-testid="room-fatal">
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="glass w-full max-w-md rounded-3xl p-7 text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-rose-400/25 bg-rose-500/10 text-rose-200">
              {fatal?.replaced ? <ShieldAlert className="h-7 w-7" /> : <AlertTriangle className="h-7 w-7" />}
            </div>
            <h1 className="mt-4 text-xl font-bold text-white">
              {fatal?.replaced ? t('room.fatal.sessionReplacedTitle') : t('room.fatal.title')}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              {fatal?.replaced ? t('room.fatal.sessionReplacedDesc') : errorMessage(t, fatal?.code)}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              {fatal && !fatal.replaced && RETRYABLE_FATAL.has(fatal.code) ? (
                <button type="button" className="btn btn-primary" onClick={handleRetryFatal} data-testid="fatal-retry">
                  <RefreshCw className="h-4 w-4" />
                  {t('room.fatal.retry')}
                </button>
              ) : null}
              <button type="button" className="btn btn-ghost" onClick={() => navigate('/', { replace: true })} data-testid="fatal-home">
                <Home className="h-4 w-4" />
                {t('room.fatal.home')}
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}

      {/* Joined room */}
      {joined && me && roomMeta ? (
        <>
          <header className="safe-top sticky top-0 z-40 border-b border-white/[0.06] bg-[#05060f]/75 backdrop-blur-xl">
            <div className="mx-auto flex h-16 max-w-[1600px] items-center gap-2.5 px-3 sm:gap-3 sm:px-5">
              <Brand size="sm" className="shrink-0" />
              <div className="hidden h-8 w-px bg-white/10 lg:block" />
              <div className="hidden min-w-0 lg:block">
                <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">{t('room.titleLabel')}</div>
                <div className="max-w-[260px] truncate text-sm font-bold text-white" data-testid="room-title" title={roomMeta.title}>
                  {roomMeta.title}
                </div>
              </div>

              <div className="ms-auto flex items-center gap-1.5 sm:gap-2">
                <span className="chip mono hidden border-violet-400/25 bg-violet-500/10 text-[12px] font-bold tracking-[0.18em] text-violet-100 sm:inline-flex" data-testid="header-room-code">
                  {prettyRoomCode(roomMeta.code)}
                </span>
                <button
                  type="button"
                  className={`btn-icon h-9 w-9 ${copied ? 'border-emerald-400/40 text-emerald-200' : ''}`}
                  onClick={() => void handleCopyInvite()}
                  title={copied ? t('room.inviteCopied') : t('room.copyInvite')}
                  aria-label={t('room.copyInvite')}
                  data-testid="header-copy-invite"
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </button>
                <span
                  className={`chip hidden border backdrop-blur-md md:inline-flex ${connectionChip.cls}`}
                  data-testid="signaling-status"
                  data-status={joined && socketConnected ? 'live' : 'reconnecting'}
                >
                  <ConnectionIcon className="h-3 w-3" />
                  {connectionChip.text}
                </span>
                <div className="hidden sm:block">
                  <LanguageToggle compact />
                </div>
                <button
                  type="button"
                  className="btn-icon h-9 w-9"
                  onClick={openSettings}
                  aria-label={t('common.openSettings')}
                  title={t('common.openSettings')}
                  data-testid="room-settings"
                >
                  <Settings className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  className={`btn-icon relative h-9 w-9 ${
                    callActive ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200' : ''
                  }`}
                  onClick={() => focusSidebar('call')}
                  aria-label={t('room.headerCall')}
                  title={t('room.headerCall')}
                  data-testid="header-call"
                  data-active={callActive ? 'true' : 'false'}
                >
                  <PhoneCall className="h-4 w-4" />
                  {callActive ? (
                    <span className="absolute -end-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border border-[#070a18] bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                  ) : callMembers.length > 0 ? (
                    <span className="absolute -end-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border border-[#070a18] bg-fuchsia-400" />
                  ) : null}
                </button>
                <button
                  type="button"
                  className="btn btn-danger px-2.5 py-2 text-xs sm:px-3.5"
                  onClick={() => setLeaveOpen(true)}
                  data-testid="leave-room"
                >
                  <LogOut className="h-4 w-4 rtl:-scale-x-100" />
                  <span className="hidden sm:inline">{t('room.leave')}</span>
                </button>
              </div>
            </div>
          </header>

          <AnimatePresence>
            {reconnecting ? (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="relative z-30 overflow-hidden border-b border-amber-400/20 bg-amber-400/[0.08]"
                role="status"
                data-testid="reconnecting-banner"
              >
                <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2 px-4 py-2.5 text-xs text-amber-100 sm:text-sm">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  <span className="min-w-0 flex-1">{t('room.reconnecting')}</span>
                  <button type="button" className="btn btn-ghost px-2.5 py-1.5 text-[11px]" onClick={handleReconnectNow}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('diag.reconnect')}
                  </button>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          <main className="relative z-10 mx-auto w-full max-w-[1600px] px-3 pb-28 pt-4 sm:px-5 sm:pt-5 xl:pb-10">
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
              {/* Stage column */}
              <section className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500/35 to-sky-500/25 text-violet-100 ring-1 ring-white/10">
                      {isHost ? <Crown className="h-4 w-4 text-amber-200" /> : <Film className="h-4 w-4" />}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-white" data-testid="stage-title">
                        {isHost ? t('room.host.presenter') : roomMeta.title}
                      </div>
                      <div className="truncate text-xs text-slate-400" data-testid="stage-subtitle">
                        {isHost
                          ? onlineViewers.length > 0
                            ? t('room.host.viewerCount', { count: onlineViewers.length })
                            : t('host.noViewersYet')
                          : t('room.viewer.live')}
                        <span className="lg:hidden"> · {roomMeta.title}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="chip border-white/10 text-[11px] text-slate-300">
                      <Sparkles className="h-3 w-3 text-violet-300" />
                      {t('room.connection.secure')}
                    </span>
                    {!socketConnected ? (
                      <span className="chip border-amber-400/30 bg-amber-400/10 text-[11px] text-amber-100">
                        <WifiOff className="h-3 w-3" />
                        {t('room.connection.reconnecting')}
                      </span>
                    ) : null}
                  </div>
                </div>

                {isHost ? (
                  <HostStudio
                    connected={joined && socketConnected}
                    viewerCount={onlineViewers.length}
                    onStreamChange={handleHostStream}
                    onPlayback={handleHostPlayback}
                  />
                ) : (
                  <ViewerStage
                    playback={playback}
                    remoteStream={remoteStream}
                    hostOnline={hostOnline}
                    peerState={viewerPeerState}
                    clockOffsetRef={clockOffsetRef}
                    stats={viewerStats}
                    localMuted={localMuted}
                    onToggleLocalMute={() => setLocalMuted((value) => !value)}
                    onRequestStream={handleViewerRequestStream}
                  />
                )}

                {isHost ? (
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="host-metrics">
                    <div className="glass-soft flex items-center gap-2.5 rounded-2xl px-3.5 py-2.5">
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-500/15 text-violet-200">
                        <Users className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t('room.stats.viewers')}</div>
                        <div className="tabular text-sm font-bold text-white">{onlineViewers.length}</div>
                      </div>
                    </div>
                    <div className="glass-soft flex items-center gap-2.5 rounded-2xl px-3.5 py-2.5">
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/15 text-sky-200">
                        <Activity className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t('room.stats.upload')}</div>
                        <div className="tabular text-sm font-bold text-white" data-testid="host-total-upload">
                          {formatBitrate(hostStats?.totalBitrateKbps ?? 0)}
                        </div>
                      </div>
                    </div>
                    <div className="glass-soft col-span-2 flex items-center gap-2.5 rounded-2xl px-3.5 py-2.5 sm:col-span-1">
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-fuchsia-500/15 text-fuchsia-200">
                        <Clock className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t('room.connection.peers')}</div>
                        <div className="tabular truncate text-sm font-bold text-white">
                          {t('room.connection.peers', { count: onlineViewers.length })}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {isHost ? (
                  <div className="mt-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 text-xs leading-relaxed text-slate-400">
                    {t('room.bandwidth.note')}
                  </div>
                ) : null}

                <AnimatePresence>
                  {isHost && degradedPeers > 0 ? (
                    <motion.div
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      className="mt-3 flex items-start gap-2.5 rounded-2xl border border-amber-400/25 bg-amber-400/[0.08] px-4 py-3 text-xs leading-relaxed text-amber-100"
                      role="status"
                      data-testid="bandwidth-warning"
                    >
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{t('room.bandwidth.warning', { count: degradedPeers })}</span>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </section>

              {/* Sidebar */}
              <aside
                ref={sidebarRef}
                className="glass flex min-h-[440px] min-w-0 scroll-mt-20 flex-col rounded-3xl p-3 sm:p-4 xl:sticky xl:top-[5.25rem] xl:max-h-[calc(100vh-6.5rem)]"
              >
                <div className="grid grid-cols-4 gap-1 rounded-2xl border border-white/[0.06] bg-black/25 p-1" role="tablist">
                  {(
                    [
                      { id: 'participants' as const, label: t('room.tabs.participants'), icon: Users },
                      { id: 'chat' as const, label: t('room.tabs.chat'), icon: MessageCircle },
                      { id: 'call' as const, label: t('room.tabs.call'), icon: Phone },
                      { id: 'diagnostics' as const, label: t('room.tabs.diagnostics'), icon: Activity },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => {
                    const active = tab === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => selectTab(id)}
                        data-testid={`tab-${id}`}
                        className={`relative flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-xs font-semibold transition sm:text-[13px] ${
                          active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {active ? (
                          <motion.span
                            layoutId="sidebar-tab-pill"
                            className="absolute inset-0 rounded-xl bg-gradient-to-r from-violet-600/80 to-blue-600/65 shadow-[0_10px_24px_-12px_rgba(124,58,237,0.95)]"
                            transition={{ type: 'spring', stiffness: 430, damping: 34 }}
                          />
                        ) : null}
                        <span className="relative z-10 inline-flex items-center gap-1.5">
                          <Icon className="h-3.5 w-3.5" />
                          <span className="hidden sm:inline">{label}</span>
                          <span className="sm:hidden">
                            {id === 'participants'
                              ? onlineViewers.length + 1
                              : id === 'call' && callMembers.length > 0
                                ? callMembers.length
                                : ''}
                          </span>
                          {id === 'chat' && unreadChat > 0 && !active ? (
                            <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-fuchsia-500 px-1 text-[10px] font-bold text-white">
                              {unreadChat > 9 ? '9+' : unreadChat}
                            </span>
                          ) : null}
                          {id === 'call' && callActive && !active ? (
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]" />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="scroll-slim mt-3 min-h-0 flex-1 overflow-y-auto pe-0.5">
                  {tab === 'participants' ? (
                    <div className="flex h-full flex-col">
                      <ParticipantList
                        participants={participants}
                        selfId={me.id}
                        hostId={roomMeta.hostId}
                        maxParticipants={roomMeta.maxParticipants}
                        inviteLink={inviteLinkValue}
                        roomCode={roomMeta.code}
                        roomTitle={roomMeta.title}
                        role={me.role}
                        hostStats={hostStats}
                        viewerStats={viewerStats}
                        viewerPeerState={viewerPeerState}
                        copied={copied}
                        onCopyInvite={() => void handleCopyInvite()}
                      />
                      {copyFailed ? (
                        <p className="mt-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.08] px-3 py-2 text-xs text-amber-100" role="alert">
                          {t('room.copyFailed')}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {tab === 'chat' ? (
                    <div className="flex h-[460px] flex-col xl:h-[calc(100vh-15.5rem)] xl:min-h-[420px]">
                      <ChatPanel messages={chat} selfId={me.id} disabled={!socketConnected} onSend={handleSendChat} />
                    </div>
                  ) : null}

                  {tab === 'call' ? (
                    <CallPanel
                      selfId={me.id}
                      connected={joined && socketConnected}
                      members={callMembers}
                      active={callActive}
                      starting={callStarting}
                      muted={callMuted}
                      cameraOn={callCameraOn}
                      cameraStarting={callCameraStarting}
                      localCameraStream={callLocalStream}
                      remoteStreams={callRemoteStreams}
                      peerStates={callPeerStates}
                      errorCode={callError}
                      noticeKey={callNotice}
                      onJoin={() => void startCall()}
                      onLeave={handleLeaveCall}
                      onToggleMute={toggleCallMute}
                      onToggleCamera={() => void toggleCallCamera()}
                      onClearError={() => setCallError(null)}
                    />
                  ) : null}

                  {tab === 'diagnostics' ? (
                    <DiagnosticsPanel
                      signalingUrl={signalingUrl}
                      roomCode={roomMeta.code}
                      role={me.role}
                      participantId={me.id}
                      clockOffsetMs={clockOffset}
                      iceConfig={iceConfig}
                      hostStats={hostStats}
                      viewerStats={viewerStats}
                      viewerPeerState={viewerPeerState}
                      participants={members}
                      signalingConnected={socketConnected}
                      onReconnect={handleReconnectNow}
                    />
                  ) : null}
                </div>
              </aside>
            </div>

            <footer className="mt-6 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <Clapperboard className="h-3.5 w-3.5" />
                {t('landing.footer')}
              </span>
              <span className="mono">AYHAM CINEMA v1.0</span>
            </footer>
          </main>

          {/* Mobile app-style bottom navigation */}
          <nav
            className="app-tabbar fixed inset-x-0 bottom-0 z-50 xl:hidden"
            aria-label={t('room.nav.label')}
            data-testid="room-mobile-nav"
          >
            <div className="mx-auto grid max-w-lg grid-cols-4 gap-1 px-3 pt-2">
              {(
                [
                  { key: 'watch', id: 'nav-watch', label: t('room.nav.watch'), icon: Clapperboard, active: mobilePanel === 'watch' },
                  { key: 'people', id: 'nav-people', label: t('room.nav.people'), icon: Users, active: mobilePanel === 'people' },
                  { key: 'chat', id: 'nav-chat', label: t('room.nav.chat'), icon: MessageCircle, active: mobilePanel === 'chat' },
                  { key: 'call', id: 'nav-call', label: t('room.nav.call'), icon: Phone, active: mobilePanel === 'call' },
                ] as const
              ).map(({ key, id, label, icon: Icon, active }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (key === 'watch') focusWatch();
                    else if (key === 'people') focusSidebar('participants');
                    else if (key === 'chat') focusSidebar('chat');
                    else focusSidebar('call');
                  }}
                  className={`relative flex flex-col items-center gap-1 rounded-2xl px-2 pb-1 pt-1.5 text-[10px] font-semibold transition active:scale-95 ${
                    active ? 'text-white' : 'text-slate-400'
                  }`}
                  aria-current={active ? 'page' : undefined}
                  data-testid={id}
                  data-active={active ? 'true' : 'false'}
                >
                  {active ? (
                    <motion.span
                      layoutId="mobile-nav-pill"
                      className="absolute inset-0 rounded-2xl bg-white/[0.08] ring-1 ring-white/10"
                      transition={{ type: 'spring', stiffness: 430, damping: 34 }}
                    />
                  ) : null}
                  <span className="relative z-10 flex h-6 w-6 items-center justify-center">
                    <Icon className="h-[18px] w-[18px]" />
                    {key === 'call' && callActive ? (
                      <span className="absolute -end-1 -top-0.5 h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                    ) : null}
                    {key === 'chat' && unreadChat > 0 && !active ? (
                      <span className="absolute -end-1.5 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-fuchsia-500 px-0.5 text-[8px] font-bold text-white">
                        {unreadChat > 9 ? '9+' : unreadChat}
                      </span>
                    ) : null}
                  </span>
                  <span className="relative z-10">{label}</span>
                </button>
              ))}
            </div>
          </nav>
        </>
      ) : null}

      <Modal
        open={leaveOpen}
        onClose={() => {
          if (!leaving) setLeaveOpen(false);
        }}
        title={leaveTitle}
        size="sm"
        testId="leave-modal"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setLeaveOpen(false)} disabled={leaving}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-danger" onClick={confirmLeave} disabled={leaving} data-testid="leave-confirm">
              <LogOut className="h-4 w-4 rtl:-scale-x-100" />
              {leaveTitle}
            </button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-slate-300">{isHost ? t('room.leaveHostConfirm') : t('room.leaveViewerConfirm')}</p>
      </Modal>
    </div>
  );
}
