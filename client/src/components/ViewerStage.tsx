import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  Clapperboard,
  Download,
  Film,
  Hand,
  Info,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  RefreshCw,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import { QualityBadge } from './QualityBadge';
import { useI18n } from '../i18n/I18nContext';
import type { PlaybackState, Quality, ViewerStatsSnapshot } from '../types';
import { clamp, formatBitrate, formatPercent, formatTime } from '../lib/format';

interface ViewerStageProps {
  playback: PlaybackState | null;
  remoteStream: MediaStream | null;
  hostOnline: boolean;
  peerState: string;
  clockOffsetRef: MutableRefObject<number>;
  stats: ViewerStatsSnapshot | null;
  localMuted: boolean;
  onToggleLocalMute: () => void;
  onRequestStream: () => void;
}

export function computeLogicalPosition(playback: PlaybackState, clockOffsetMs: number, now = Date.now()): number {
  let position = playback.position;
  if (playback.isPlaying && !playback.buffering) {
    const elapsedSeconds = (now + clockOffsetMs - playback.updatedAt) / 1000;
    position += elapsedSeconds * playback.playbackRate;
  }
  const max = playback.duration > 0 ? playback.duration : Number.MAX_SAFE_INTEGER;
  return clamp(position, 0, max);
}

function statusToQuality(peerState: string, hostOnline: boolean): Quality {
  if (!hostOnline) return 'offline';
  if (peerState === 'connected' || peerState === 'completed') return 'connecting';
  if (peerState === 'failed' || peerState === 'closed') return 'poor';
  return 'connecting';
}

export function ViewerStage({
  playback,
  remoteStream,
  hostOnline,
  peerState,
  clockOffsetRef,
  stats,
  localMuted,
  onToggleLocalMute,
  onRequestStream,
}: ViewerStageProps) {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [needsGesture, setNeedsGesture] = useState(false);
  const needsGestureRef = useRef(false);
  needsGestureRef.current = needsGesture;
  const [localBuffering, setLocalBuffering] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [, setTick] = useState(0);

  const sourceActive = Boolean(playback?.sourceActive);
  const hostPlaying = Boolean(playback?.isPlaying && !playback.buffering);
  const effectivePlaying = Boolean(sourceActive && hostOnline && hostPlaying);
  const volume = clamp(playback?.volume ?? 1, 0, 1);
  const muted = Boolean(playback?.muted) || localMuted;

  /* Attach the actual incoming WebRTC MediaStream to the <video> element. */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (remoteStream) {
      if (video.srcObject !== remoteStream) {
        video.srcObject = remoteStream;
        setLocalBuffering(true);
      }
      setNeedsGesture(false);
    } else {
      try {
        video.pause();
      } catch {
        // ignore
      }
      video.srcObject = null;
      setNeedsGesture(false);
      setLocalBuffering(false);
    }
  }, [remoteStream]);

  const tryPlay = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.srcObject) return;
    try {
      await video.play();
      setNeedsGesture(false);
    } catch (error) {
      const name = (error as Error).name;
      if (name === 'NotAllowedError') setNeedsGesture(true);
      // AbortError simply means a newer load/play call superseded this one.
    }
  }, []);

  /* A live stream must keep rendering even while the host is paused, so the last
     frame stays visible. Play is requested as soon as tracks are attached. */
  useEffect(() => {
    if (remoteStream) void tryPlay();
    else setNeedsGesture(false);
  }, [remoteStream, tryPlay]);

  /* If autoplay was blocked, try once more when host playback resumes. */
  const wasHostPlayingRef = useRef(false);
  useEffect(() => {
    if (hostPlaying && !wasHostPlayingRef.current && remoteStream) void tryPlay();
    wasHostPlayingRef.current = hostPlaying;
  }, [hostPlaying, remoteStream, tryPlay]);

  /* Host-authoritative volume and mute are applied to the live incoming audio. */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.volume = volume;
    } catch {
      // ignore
    }
    video.muted = muted;
  }, [volume, muted, remoteStream]);

  /* Tick the logical timeline clock only while host playback is advancing. */
  useEffect(() => {
    if (!effectivePlaying) return;
    const id = window.setInterval(() => setTick((value) => value + 1), 250);
    return () => window.clearInterval(id);
  }, [effectivePlaying, playback?.seq]);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === stageRef.current));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = async () => {
    const stage = stageRef.current;
    if (!stage) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (stage.requestFullscreen) await stage.requestFullscreen();
      else {
        const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
        video?.webkitEnterFullscreen?.();
      }
    } catch {
      // fullscreen not available in this context
    }
  };

  const retryPlayback = async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      await video.play();
      setNeedsGesture(false);
    } catch (error) {
      if ((error as Error).name === 'NotAllowedError') setNeedsGesture(true);
    }
  };

  const logicalPosition = playback ? computeLogicalPosition(playback, clockOffsetRef.current) : 0;
  const duration = playback?.duration && playback.duration > 0 ? playback.duration : 0;
  const progressPercent = duration > 0 ? clamp((logicalPosition / duration) * 100, 0, 100) : 0;

  const quality: Quality = stats?.quality ?? statusToQuality(peerState, hostOnline);
  const showTapOverlay = Boolean(remoteStream) && needsGesture;
  const showHostOffline = !hostOnline;
  const showWaitingSource = hostOnline && !sourceActive;
  const showConnecting = hostOnline && sourceActive && !remoteStream;
  const showHostBuffering = hostOnline && sourceActive && Boolean(remoteStream) && Boolean(playback?.buffering);
  const showLocalBuffering = hostOnline && sourceActive && Boolean(remoteStream) && !playback?.buffering && localBuffering && hostPlaying;
  const showPausedBadge = hostOnline && sourceActive && Boolean(remoteStream) && playback !== null && !playback.isPlaying && !playback.buffering;

  const playbackStatus = !hostOnline
    ? 'host-offline'
    : !sourceActive
      ? 'waiting-source'
      : !remoteStream
        ? 'connecting'
        : playback?.buffering
          ? 'buffering'
          : playback?.isPlaying
            ? 'playing'
            : 'paused';

  const bottomStatusText = !hostOnline
    ? t('viewer.hostOffline.title')
    : !sourceActive
      ? t('viewer.waitingHostSource.title')
      : !remoteStream
        ? peerState === 'failed' || peerState === 'disconnected'
          ? t('viewer.peerFailed')
          : t('viewer.connecting.title')
        : playback?.buffering
          ? t('viewer.hostBuffering.title')
          : playback?.isPlaying
            ? t('viewer.playingBadge')
            : t('viewer.pausedBadge');

  return (
    <div className="w-full" data-testid="viewer-stage">
      <div
        ref={stageRef}
        className="player-shell vignette stage-grid"
        data-testid="viewer-player"
        data-playback-status={playbackStatus}
        data-position={logicalPosition.toFixed(3)}
        data-stream={remoteStream ? 'attached' : 'none'}
        data-host-online={hostOnline ? 'true' : 'false'}
        data-local-muted={localMuted ? 'true' : 'false'}
        data-effective-playing={hostPlaying ? 'true' : 'false'}
      >
        <video
          ref={videoRef}
          data-testid="viewer-video"
          className="absolute inset-0 h-full w-full object-contain"
          playsInline
          autoPlay
          preload="auto"
          disablePictureInPicture
          onPlaying={() => setLocalBuffering(false)}
          onCanPlay={() => {
            if (!needsGestureRef.current) void tryPlay();
          }}
          onWaiting={() => {
            if (videoRef.current?.srcObject) setLocalBuffering(true);
          }}
          onStalled={() => {
            if (videoRef.current?.srcObject) setLocalBuffering(true);
          }}
          onLoadedData={() => setLocalBuffering(false)}
          onError={() => {
            // The overlay logic reacts to track/peer state; a transient live-stream
            // error is reported through WebRTC connection states.
          }}
        />

        {/* Top overlay badges */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 bg-gradient-to-b from-black/65 via-black/15 to-transparent px-3 pb-10 pt-3 sm:px-4 sm:pt-4">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className={`chip backdrop-blur-md ${hostOnline && sourceActive ? 'chip-live' : 'border-white/10 bg-black/35 text-slate-300'}`}>
              {hostOnline && sourceActive ? <span className="dot" /> : <WifiOff className="h-3 w-3" />}
              {t('viewer.badge')}
            </span>
            {playback?.sourceName ? (
              <span className="chip hidden max-w-[46vw] border-white/10 bg-black/35 text-slate-100 backdrop-blur-md sm:inline-flex">
                {playback.sourceType === 'url' ? <Film className="h-3 w-3 shrink-0" /> : <Clapperboard className="h-3 w-3 shrink-0" />}
                <span className="truncate">{playback.sourceName}</span>
              </span>
            ) : null}
            {playback?.muted ? (
              <span className="chip border-amber-300/25 bg-black/40 text-amber-100 backdrop-blur-md">
                <VolumeX className="h-3 w-3" />
                {t('viewer.hostMutedBadge')}
              </span>
            ) : null}
          </div>
          <QualityBadge quality={quality} />
        </div>

        {showTapOverlay ? (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#03040b]/80 px-6 backdrop-blur-md">
            <div className="flex max-w-sm flex-col items-center text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-full border border-violet-300/30 bg-violet-500/20 text-violet-100 shadow-[0_0_50px_-10px_rgba(139,92,246,0.9)]">
                <Hand className="h-7 w-7" />
              </span>
              <h3 className="mt-4 text-lg font-bold text-white">{t('viewer.tapToWatch.title')}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-400">{t('viewer.tapToWatch.desc')}</p>
              <button type="button" className="btn btn-primary mt-5 px-6" onClick={() => void retryPlayback()} data-testid="viewer-enable-playback">
                <Maximize className="hidden" />
                {t('viewer.tapToWatch.button')}
              </button>
            </div>
          </div>
        ) : null}

        {!showTapOverlay && showHostOffline ? (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-[#03040b]/78 px-6 backdrop-blur-sm" data-testid="overlay-host-offline" role="status">
            <div className="flex max-w-sm flex-col items-center text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-rose-400/25 bg-rose-500/15 text-rose-200">
                <WifiOff className="h-7 w-7" />
              </span>
              <h3 className="mt-4 text-lg font-bold text-white">{t('viewer.hostOffline.title')}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-400">{t('viewer.hostOffline.desc')}</p>
              <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-slate-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-300" />
                {t('room.participants.offline')}
              </div>
            </div>
          </div>
        ) : null}

        {!showTapOverlay && !showHostOffline && showWaitingSource ? (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(44,35,102,0.55),rgba(3,4,11,0.95))] px-6" data-testid="overlay-waiting-source" role="status">
            <div className="flex max-w-md flex-col items-center text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-violet-300/25 bg-gradient-to-br from-violet-500/30 to-sky-500/20 text-violet-100 shadow-[0_0_60px_-16px_rgba(139,92,246,0.9)]">
                <Clapperboard className="h-7 w-7" />
              </span>
              <h3 className="mt-4 text-lg font-bold text-white sm:text-xl">{t('viewer.waitingHostSource.title')}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{t('viewer.waitingHostSource.desc')}</p>
            </div>
          </div>
        ) : null}

        {!showTapOverlay && !showHostOffline && showConnecting ? (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(35,38,98,0.5),rgba(3,4,11,0.95))] px-6" data-testid="overlay-connecting" role="status">
            <div className="flex max-w-md flex-col items-center text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-full border border-sky-300/25 bg-sky-500/15 text-sky-200">
                <Loader2 className="h-7 w-7 animate-spin" />
              </span>
              <h3 className="mt-4 text-lg font-bold text-white sm:text-xl">
                {peerState === 'failed' || peerState === 'disconnected' || peerState === 'closed'
                  ? t('viewer.peerFailed')
                  : t('viewer.connecting.title')}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{t('viewer.connecting.desc')}</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button type="button" className="btn btn-outline px-4 py-2.5 text-sm" onClick={onRequestStream} data-testid="viewer-retry-stream">
                  <RefreshCw className="h-4 w-4" />
                  {t('viewer.retry')}
                </button>
                <span className="chip border-white/10 text-slate-400">{t('viewer.waitingTracks')}</span>
              </div>
            </div>
          </div>
        ) : null}

        {!showTapOverlay && !showHostOffline && showHostBuffering ? (
          <div className="pointer-events-none absolute inset-0 z-25 flex items-center justify-center bg-black/35" data-testid="overlay-host-buffering" role="status">
            <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-black/65 px-4 py-2.5 text-sm font-medium text-white backdrop-blur-xl">
              <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
              <span>
                {t('viewer.hostBuffering.title')} <span className="hidden text-slate-400 sm:inline">{t('viewer.hostBuffering.desc')}</span>
              </span>
            </div>
          </div>
        ) : null}

        {!showTapOverlay && !showHostOffline && showLocalBuffering ? (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center" role="status">
            <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-black/65 px-4 py-2.5 text-sm font-medium text-white backdrop-blur-xl">
              <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
              {t('viewer.localBuffering')}
            </div>
          </div>
        ) : null}

        {showPausedBadge && !showHostBuffering ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-28 z-20 flex justify-center px-4" data-testid="overlay-paused">
            <div className="flex items-center gap-2 rounded-full border border-white/15 bg-black/65 px-4 py-2 text-xs font-semibold text-white shadow-xl backdrop-blur-xl sm:text-sm">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10">
                <Pause className="h-3.5 w-3.5 fill-white" />
              </span>
              {t('viewer.pausedBadge')}
            </div>
          </div>
        ) : null}

        {/* Bottom read-only player dock */}
        <div className="absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/95 via-black/72 to-transparent px-3 pb-3 pt-12 sm:px-4 sm:pb-4">
          <div className="flex items-center gap-2.5">
            <span className="mono w-12 text-end text-[11px] font-medium text-white/85" data-testid="viewer-current-time">
              {formatTime(logicalPosition)}
            </span>
            <div
              className="relative h-[5px] min-w-0 flex-1 overflow-hidden rounded-full bg-white/15"
              role="progressbar"
              aria-label={t('room.titleLabel')}
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(logicalPosition)}
              data-testid="viewer-progress"
            >
              <div
                className="absolute inset-y-0 start-0 rounded-full bg-gradient-to-r from-violet-400 to-sky-400 transition-[width] duration-200 ease-linear"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <span className="mono w-12 text-[11px] font-medium text-white/60" data-testid="viewer-duration">
              {formatTime(duration)}
            </span>
          </div>

          <div className="mt-2.5 flex items-center gap-2">
            <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-slate-300">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  !hostOnline ? 'bg-slate-500' : sourceActive && hostPlaying ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]' : 'bg-amber-300'
                }`}
              />
              <span className="truncate" data-testid="viewer-status-text">
                {bottomStatusText}
              </span>
            </div>

            <div className="ms-auto flex items-center gap-1.5">
              <span className="mono hidden text-[11px] text-white/45 sm:inline" title={t('viewer.volumeSync', { volume: Math.round(volume * 100) })}>
                {Math.round(volume * 100)}%
              </span>
              <button
                type="button"
                className="btn-icon h-9 w-9 border-transparent bg-white/[0.06] text-white/85 hover:bg-white/15"
                onClick={onToggleLocalMute}
                aria-label={localMuted ? t('viewer.unmuteLocal') : t('viewer.muteLocal')}
                aria-pressed={localMuted}
                title={localMuted ? t('viewer.unmuteLocal') : t('viewer.muteLocal')}
                data-testid="viewer-local-mute"
              >
                {localMuted ? <VolumeX className="h-[18px] w-[18px]" /> : <Volume2 className="h-[18px] w-[18px]" />}
              </button>
              <button
                type="button"
                className="btn-icon h-9 w-9 border-transparent bg-white/[0.06] text-white/85 hover:bg-white/15"
                onClick={() => void toggleFullscreen()}
                aria-label={fullscreen ? t('viewer.exitFullscreen') : t('viewer.fullscreen')}
                title={fullscreen ? t('viewer.exitFullscreen') : t('viewer.fullscreen')}
                data-testid="viewer-fullscreen"
              >
                {fullscreen ? <Minimize className="h-[18px] w-[18px]" /> : <Maximize className="h-[18px] w-[18px]" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-col gap-2 px-1 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <Film className="h-3.5 w-3.5 text-violet-300" />
            {t('viewer.sourceLabel')}:
            <span className="max-w-[240px] truncate font-semibold text-white/90">{playback?.sourceName ?? '—'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5" data-testid="viewer-stats-bitrate">
            <Download className="h-3.5 w-3.5 text-sky-300" />
            {t('room.stats.download')}: <span className="mono text-slate-200">{formatBitrate(stats?.bitrateKbps)}</span>
          </span>
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            {t('room.stats.rtt')}: <span className="mono text-slate-200">{stats ? `${stats.rttMs} ms` : '—'}</span>
          </span>
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            {t('room.stats.loss')}: <span className="mono text-slate-200">{formatPercent(stats?.packetLossPct)}</span>
          </span>
          {stats?.width && stats?.height ? (
            <span className="hidden items-center gap-1.5 md:inline-flex">
              {t('room.stats.resolution')}: <span className="mono text-slate-200">{stats.width}×{stats.height}</span>
            </span>
          ) : null}
        </div>
        <div className="flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-500">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t('viewer.liveTimelineHint')}</span>
        </div>
      </div>
    </div>
  );
}
