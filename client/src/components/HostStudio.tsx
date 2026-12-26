import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  Captions,
  FastForward,
  Film,
  HardDrive,
  Link2,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { SourcePanel } from './SourcePanel';
import { useI18n } from '../i18n/I18nContext';
import type { PlaybackUpdate } from '../types';
import { CodedError, toCodedError } from '../lib/errors';
import { clamp, formatTime } from '../lib/format';
import {
  captureMediaStream,
  diagnoseDirectUrlFailure,
  isCaptureStreamSupported,
  isLikelyVideoFile,
  preflightDirectUrl,
  validateDirectUrl,
  waitForMetadata,
} from '../lib/media';

interface HostStudioProps {
  connected: boolean;
  viewerCount: number;
  onStreamChange: (stream: MediaStream | null) => void;
  onPlayback: (state: PlaybackUpdate) => void;
}

type SourceKind = 'file' | 'url';
type SourceStatus = 'empty' | 'loading' | 'ready' | 'error';
type LoadingStage = 'probing' | 'loading' | 'capturing' | 'preparing';

interface SourceMeta {
  kind: SourceKind;
  name: string;
}

type PendingLoad =
  | { kind: 'file'; file: File; seq: number }
  | { kind: 'url'; rawUrl: string; seq: number };

const SPEEDS = [0.75, 1, 1.25, 1.5];

function idlePlayback(): PlaybackUpdate {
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

function sourceNameFromUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
    return (last || `${url.hostname} · direct video`).slice(0, 160);
  } catch {
    return rawUrl.slice(0, 160);
  }
}

/**
 * captureStream() must not run at readyState=1: Chromium can create a live-looking
 * audio track at HAVE_METADATA that never produces samples, so remote viewers would
 * receive video without sound. Waiting for HAVE_FUTURE_DATA (canplay) guarantees the
 * decoder and audio pipeline are ready before the tracks are captured.
 */
function waitForPlayable(video: HTMLVideoElement, timeoutMs: number): Promise<void> {
  if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return Promise.resolve();
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      video.removeEventListener('canplay', finish);
      video.removeEventListener('loadeddata', finish);
      video.removeEventListener('error', finish);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    video.addEventListener('canplay', finish, { once: true });
    video.addEventListener('loadeddata', finish, { once: true });
    video.addEventListener('error', finish, { once: true });
  });
}

export function HostStudio({ connected, viewerCount, onStreamChange, onPlayback }: HostStudioProps) {
  const { t } = useI18n();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const onStreamChangeRef = useRef(onStreamChange);
  const onPlaybackRef = useRef(onPlayback);
  onStreamChangeRef.current = onStreamChange;
  onPlaybackRef.current = onPlayback;

  const [videoEpoch, setVideoEpoch] = useState(0);
  const [pendingLoad, setPendingLoad] = useState<PendingLoad | null>(null);
  const [status, setStatus] = useState<SourceStatus>('empty');
  const statusRef = useRef<SourceStatus>('empty');
  const [meta, setMeta] = useState<SourceMeta | null>(null);
  const metaRef = useRef<SourceMeta | null>(null);
  const [error, setError] = useState<CodedError | null>(null);
  const [loadingStage, setLoadingStage] = useState<LoadingStage | null>(null);

  const [tracks, setTracks] = useState<{ video: number; audio: number } | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [hasPlayed, setHasPlayed] = useState(false);
  const [uiTime, setUiTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);

  const loadSeq = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const bufferingRef = useRef(false);
  const connectedRef = useRef(connected);
  connectedRef.current = connected;

  const setStatusBoth = useCallback((next: SourceStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const applyMeta = useCallback((next: SourceMeta | null) => {
    metaRef.current = next;
    setMeta(next);
  }, []);

  const revokeObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  const releaseCapture = useCallback((notifyParent: boolean) => {
    const existing = streamRef.current;
    streamRef.current = null;
    if (existing) {
      for (const track of existing.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }
    setTracks(null);
    if (notifyParent) onStreamChangeRef.current(null);
  }, []);

  const emitCurrentSnapshot = useCallback((overrides?: Partial<PlaybackUpdate>) => {
    if (statusRef.current !== 'ready') return;
    const video = videoRef.current;
    if (!video) return;
    const source = metaRef.current;
    const rawDuration = video.duration;
    const safeDuration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
    const rawPosition = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const snapshot: PlaybackUpdate = {
      isPlaying: !video.paused && !video.ended,
      position: clamp(rawPosition, 0, safeDuration > 0 ? safeDuration : 172_800),
      duration: safeDuration,
      volume: video.volume,
      muted: video.muted,
      playbackRate: video.playbackRate,
      buffering: bufferingRef.current,
      sourceActive: true,
      sourceType: source?.kind ?? 'file',
      sourceName: source?.name ?? null,
      ...overrides,
    };
    onPlaybackRef.current(snapshot);
  }, []);

  const notifyInactive = useCallback(() => {
    onPlaybackRef.current(idlePlayback());
  }, []);

  const resetUiForNewSource = useCallback(() => {
    bufferingRef.current = false;
    setIsBuffering(false);
    setIsPlaying(false);
    setHasPlayed(false);
    setUiTime(0);
    setDuration(0);
    setPlayError(null);
  }, []);

  const stopCurrentAndClear = useCallback(() => {
    loadSeq.current += 1;
    setPendingLoad(null);
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        // ignore
      }
    }
    releaseCapture(true);
    revokeObjectUrl();
    resetUiForNewSource();
    setLoadingStage(null);
    applyMeta(null);
    notifyInactive();
  }, [applyMeta, notifyInactive, releaseCapture, resetUiForNewSource, revokeObjectUrl]);

  const failNow = useCallback(
    (coded: CodedError) => {
      stopCurrentAndClear();
      setError(coded);
      setVideoEpoch((value) => value + 1);
      setStatusBoth('error');
    },
    [setStatusBoth, stopCurrentAndClear],
  );

  const beginLoad = useCallback(
    (load: { kind: 'file'; file: File } | { kind: 'url'; rawUrl: string }) => {
      if (statusRef.current === 'loading') return;
      stopCurrentAndClear();
      loadSeq.current += 1;
      const seq = loadSeq.current;
      const nextMeta: SourceMeta =
        load.kind === 'file'
          ? { kind: 'file', name: load.file.name.slice(0, 160) }
          : { kind: 'url', name: sourceNameFromUrl(load.rawUrl) };
      setError(null);
      applyMeta(nextMeta);
      setLoadingStage(load.kind === 'file' ? 'loading' : 'probing');
      setStatusBoth('loading');
      setPendingLoad({ ...load, seq } as PendingLoad);
      setVideoEpoch((value) => value + 1);
    },
    [applyMeta, setStatusBoth, stopCurrentAndClear],
  );

  const handleSelectFile = useCallback(
    (file: File) => {
      if (statusRef.current === 'loading') return;
      if (file.size === 0) {
        failNow(new CodedError('FILE_EMPTY', `${file.name} is empty (0 bytes).`));
        return;
      }
      if (!isLikelyVideoFile(file)) {
        failNow(new CodedError('UNSUPPORTED_FILE', `${file.type || 'unknown MIME type'} · ${file.name}`));
        return;
      }
      if (!isCaptureStreamSupported()) {
        failNow(new CodedError('CAPTURE_UNSUPPORTED', 'HTMLMediaElement.captureStream() is not available.'));
        return;
      }
      beginLoad({ kind: 'file', file });
    },
    [beginLoad, failNow],
  );

  const handleLoadUrl = useCallback(
    (rawUrl: string) => {
      if (statusRef.current === 'loading') return;
      if (!isCaptureStreamSupported()) {
        failNow(new CodedError('CAPTURE_UNSUPPORTED', 'HTMLMediaElement.captureStream() is not available.'));
        return;
      }
      beginLoad({ kind: 'url', rawUrl });
    },
    [beginLoad, failNow],
  );

  const handleDismissError = useCallback(() => {
    setError(null);
    if (statusRef.current === 'error') {
      setVideoEpoch((value) => value + 1);
      setStatusBoth('empty');
    }
  }, [setStatusBoth]);

  /* ------------------------- Actual media loading ------------------------- */

  useEffect(() => {
    if (!pendingLoad) return;
    const video = videoRef.current;
    const load = pendingLoad;
    setPendingLoad(null);
    if (!video) return;
    const seq = load.seq;

    void (async () => {
      try {
        if (load.kind === 'file') {
          const objectUrl = URL.createObjectURL(load.file);
          objectUrlRef.current = objectUrl;
          applyMeta({ kind: 'file', name: load.file.name.slice(0, 160) });
          const metadata = waitForMetadata(video, 25_000);
          video.removeAttribute('crossorigin');
          video.src = objectUrl;
          video.load();
          await metadata;
          if (seq !== loadSeq.current) return;
          if (!(video.videoWidth > 0 && video.videoHeight > 0)) {
            throw new CodedError('UNSUPPORTED_FORMAT', 'The browser reported no video dimensions for this file.');
          }
        } else {
          let url: URL;
          try {
            url = validateDirectUrl(load.rawUrl);
          } catch (err) {
            throw toCodedError(err, 'INVALID_URL');
          }
          await preflightDirectUrl(url);
          if (seq !== loadSeq.current) return;
          setLoadingStage('loading');
          const metadata = waitForMetadata(video, 30_000);
          video.crossOrigin = 'anonymous';
          video.src = url.toString();
          video.load();
          try {
            await metadata;
          } catch (err) {
            if (seq !== loadSeq.current) return;
            const coded = toCodedError(err, 'UNSUPPORTED_FORMAT');
            if (['UNSUPPORTED_FORMAT', 'NETWORK_MEDIA_ERROR', 'DECODE_ERROR', 'MEDIA_ERROR_GENERIC'].includes(coded.code)) {
              const diagnosed = await diagnoseDirectUrlFailure(url);
              if (seq !== loadSeq.current) return;
              if (
                [
                  'CORS_OR_BLOCKED_MEDIA',
                  'CORS_BLOCKED_MEDIA',
                  'NOT_DIRECT_VIDEO',
                  'UNSUPPORTED_MEDIA_FORMAT',
                  'SOURCE_LOAD_FAILED',
                  'LOAD_TIMEOUT',
                ].includes(diagnosed.code)
              ) {
                throw diagnosed;
              }
            }
            throw coded;
          }
          if (seq !== loadSeq.current) return;
          if (!(video.videoWidth > 0 && video.videoHeight > 0)) {
            throw new CodedError('UNSUPPORTED_MEDIA_FORMAT', 'The URL loaded but reported no video dimensions.');
          }
        }

        // Wait until the decoder is genuinely ready before capturing audio/video tracks.
        await waitForPlayable(video, 10_000);
        if (seq !== loadSeq.current) return;
        setLoadingStage('capturing');
        const stream = captureMediaStream(video);
        if (seq !== loadSeq.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;
        setTracks({ video: stream.getVideoTracks().length, audio: stream.getAudioTracks().length });
        setDuration(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
        setUiTime(0);
        setVolume(video.volume);
        setMuted(video.muted);
        setRate(video.playbackRate);
        setLoadingStage(null);
        statusRef.current = 'ready';
        setStatus('ready');
        bufferingRef.current = false;
        onStreamChangeRef.current(stream);
        emitCurrentSnapshot();
      } catch (rawError) {
        if (seq !== loadSeq.current) return;
        const coded = toCodedError(rawError, 'SOURCE_LOAD_FAILED');
        const stream = streamRef.current;
        streamRef.current = null;
        if (stream) {
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // ignore
            }
          }
        }
        onStreamChangeRef.current(null);
        setTracks(null);
        setLoadingStage(null);
        resetUiForNewSource();
        revokeObjectUrl();
        try {
          video.removeAttribute('src');
          video.load();
        } catch {
          // ignore
        }
        statusRef.current = 'error';
        setStatus('error');
        setError(coded);
        console.info('[AYHAM CINEMA] Media source rejected:', coded.code, coded.detail ?? '');
      }
    })();
  }, [pendingLoad, applyMeta, emitCurrentSnapshot, resetUiForNewSource, revokeObjectUrl]);

  /* Keep the host's emitted state fresh when the signaling socket comes back. */
  const wasConnectedRef = useRef(connected);
  useEffect(() => {
    if (connected && !wasConnectedRef.current) {
      if (statusRef.current === 'ready') emitCurrentSnapshot();
      else if (statusRef.current === 'empty') notifyInactive();
    }
    wasConnectedRef.current = connected;
  }, [connected, emitCurrentSnapshot, notifyInactive]);

  /* Clear any stale room playback state when the host studio mounts with no source. */
  useEffect(() => {
    if (statusRef.current === 'empty') notifyInactive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Smooth-ish UI clock for the timeline. */
  useEffect(() => {
    if (status !== 'ready') return;
    const id = window.setInterval(() => {
      const video = videoRef.current;
      if (video) setUiTime(video.currentTime || 0);
    }, 200);
    return () => window.clearInterval(id);
  }, [status]);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === stageRef.current));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  /* Stop capture and release the file URL when the studio unmounts. */
  useEffect(() => {
    return () => {
      loadSeq.current += 1;
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, []);

  /* ----------------------------- Host actions ----------------------------- */

  const togglePlay = useCallback(async () => {
    const video = videoRef.current;
    if (!video || statusRef.current !== 'ready') return;
    setPlayError(null);
    if (video.paused || video.ended) {
      if (video.ended) {
        try {
          video.currentTime = 0;
        } catch {
          // ignore
        }
      }
      try {
        await video.play();
      } catch (err) {
        const name = (err as Error).name;
        if (name === 'AbortError') return;
        if (name === 'NotAllowedError') setPlayError(t('host.playBlocked'));
        else setPlayError(t('host.playFailed', { detail: `${name}: ${(err as Error).message}` }));
      }
    } else {
      video.pause();
    }
  }, [t]);

  const seekTo = useCallback(
    (target: number) => {
      const video = videoRef.current;
      if (!video || statusRef.current !== 'ready') return;
      const max = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (max <= 0) return;
      const next = clamp(target, 0, Math.max(0, max - 0.05));
      try {
        video.currentTime = next;
      } catch {
        // ignore unsupported seeks
      }
      setUiTime(next);
      emitCurrentSnapshot({ position: next, buffering: false });
      bufferingRef.current = false;
      setIsBuffering(false);
    },
    [emitCurrentSnapshot],
  );

  const seekBy = useCallback(
    (delta: number) => {
      const video = videoRef.current;
      if (!video) return;
      seekTo((video.currentTime || 0) + delta);
    },
    [seekTo],
  );

  const handleScrub = (event: ChangeEvent<HTMLInputElement>) => {
    seekTo(Number(event.target.value));
  };

  const handleVolume = (event: ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current;
    if (!video) return;
    const next = Number(event.target.value);
    video.volume = next;
    if (next > 0 && video.muted) video.muted = false;
    setVolume(next);
    setMuted(video.muted);
    emitCurrentSnapshot();
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
    emitCurrentSnapshot();
  };

  const cycleSpeed = () => {
    const video = videoRef.current;
    if (!video) return;
    const index = SPEEDS.findIndex((speed) => Math.abs(speed - video.playbackRate) < 0.01);
    const next = SPEEDS[(index + 1) % SPEEDS.length];
    video.playbackRate = next;
    setRate(next);
    emitCurrentSnapshot();
  };

  const toggleFullscreen = async () => {
    const stage = stageRef.current;
    if (!stage) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stage.requestFullscreen) {
        await stage.requestFullscreen();
      } else {
        const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
        video?.webkitEnterFullscreen?.();
      }
    } catch {
      // fullscreen unavailable (e.g. embedded iframe)
    }
  };

  const handleChangeSource = () => {
    stopCurrentAndClear();
    setError(null);
    setVideoEpoch((value) => value + 1);
    setStatusBoth('empty');
  };

  /* ------------------------------ Render data ----------------------------- */

  const loadingText =
    loadingStage === 'probing'
      ? t('source.probing')
      : loadingStage === 'loading'
        ? meta?.kind === 'url'
          ? t('source.loadingUrl')
          : t('source.loadingFile')
        : loadingStage === 'capturing'
          ? t('source.capturing')
          : loadingStage === 'preparing'
            ? t('source.preparing')
            : null;

  const showPanel = status !== 'ready';
  const progress = duration > 0 ? clamp(uiTime, 0, duration) : 0;
  const progressPercent = duration > 0 ? clamp((progress / duration) * 100, 0, 100) : 0;
  const volumePercent = clamp((muted ? 0 : volume) * 100, 0, 100);
  const playbackStatus = !connected && status !== 'ready' ? 'idle' : isBuffering ? 'buffering' : isPlaying ? 'playing' : 'paused';
  const ended = status === 'ready' && duration > 0 && uiTime >= duration - 0.08 && !isPlaying;

  return (
    <div data-testid="host-studio" className="w-full">
      <div
        ref={stageRef}
        className="player-shell vignette stage-grid"
        data-testid="host-player"
        data-playback-status={status === 'ready' ? playbackStatus : 'idle'}
        data-position={uiTime.toFixed(3)}
      >
        <video
          key={videoEpoch}
          ref={videoRef}
          data-testid="host-video"
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-300 ${
            status === 'ready' ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
          playsInline
          preload="auto"
          disablePictureInPicture
          onPlay={() => {
            if (statusRef.current !== 'ready') return;
            setIsPlaying(true);
            setPlayError(null);
            emitCurrentSnapshot();
          }}
          onPlaying={() => {
            if (statusRef.current !== 'ready') return;
            bufferingRef.current = false;
            setIsBuffering(false);
            setIsPlaying(true);
            setHasPlayed(true);
            emitCurrentSnapshot({ buffering: false });
          }}
          onPause={() => {
            if (statusRef.current !== 'ready') return;
            const video = videoRef.current;
            if (video?.ended) return; // onEnded sends the final authoritative update
            bufferingRef.current = false;
            setIsBuffering(false);
            setIsPlaying(false);
            emitCurrentSnapshot({ buffering: false });
          }}
          onWaiting={() => {
            if (statusRef.current !== 'ready') return;
            bufferingRef.current = true;
            setIsBuffering(true);
            emitCurrentSnapshot({ buffering: true });
          }}
          onSeeked={() => {
            const video = videoRef.current;
            if (video) setUiTime(video.currentTime || 0);
            emitCurrentSnapshot();
          }}
          onEnded={() => {
            if (statusRef.current !== 'ready') return;
            bufferingRef.current = false;
            setIsBuffering(false);
            setIsPlaying(false);
            const video = videoRef.current;
            if (video) setUiTime(video.currentTime || duration);
            emitCurrentSnapshot({ buffering: false, isPlaying: false });
          }}
          onVolumeChange={() => {
            const video = videoRef.current;
            if (!video) return;
            setVolume(video.volume);
            setMuted(video.muted);
            emitCurrentSnapshot();
          }}
          onRateChange={() => {
            const video = videoRef.current;
            if (!video) return;
            setRate(video.playbackRate);
            emitCurrentSnapshot();
          }}
          onTimeUpdate={() => {
            const video = videoRef.current;
            if (video) setUiTime(video.currentTime || 0);
            if (video && Number.isFinite(video.duration) && video.duration > 0 && Math.abs(video.duration - duration) > 0.05) {
              setDuration(video.duration);
            }
          }}
          onError={() => {
            if (statusRef.current !== 'ready') return;
            console.info('[AYHAM CINEMA] Host player runtime media error:', videoRef.current?.error?.code);
          }}
        />

        {showPanel ? (
          <div className="absolute inset-0 z-30">
            <SourcePanel
              loading={status === 'loading'}
              loadingText={loadingText}
              error={error}
              captureSupported={isCaptureStreamSupported()}
              onSelectFile={handleSelectFile}
              onLoadUrl={handleLoadUrl}
              onDismissError={handleDismissError}
            />
          </div>
        ) : (
          <>
            {/* Top overlay badges */}
            <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 bg-gradient-to-b from-black/70 via-black/20 to-transparent px-3 pb-10 pt-3 sm:px-4 sm:pt-4">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="chip chip-live backdrop-blur-md">
                  <span className="dot" />
                  {t('host.liveCapture')}
                </span>
                <span className="chip max-w-[42vw] border-white/10 bg-black/35 text-slate-100 backdrop-blur-md sm:max-w-[280px]">
                  {meta?.kind === 'url' ? <Link2 className="h-3 w-3 shrink-0" /> : <HardDrive className="h-3 w-3 shrink-0" />}
                  <span className="truncate">{meta?.name}</span>
                </span>
                {tracks ? (
                  <span
                    className={`chip hidden border-white/10 bg-black/35 backdrop-blur-md sm:inline-flex ${
                      tracks.audio > 0 ? 'text-emerald-200' : 'text-amber-200'
                    }`}
                    data-testid="host-tracks"
                  >
                    <Captions className="h-3 w-3" />
                    {t('host.tracks', { v: tracks.video, a: tracks.audio })}
                  </span>
                ) : null}
              </div>
              <span className="chip shrink-0 border-white/10 bg-black/35 text-slate-200 backdrop-blur-md">
                {viewerCount > 0 ? t('room.host.viewerCount', { count: viewerCount }) : t('host.noViewersYet')}
              </span>
            </div>

            {/* Center playback overlay */}
            {!isPlaying && !isBuffering ? (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-6 pb-20 pt-16">
                <div className="flex max-w-md flex-col items-center gap-2 text-center">
                  <button
                    type="button"
                    onClick={() => void togglePlay()}
                    data-testid="host-big-play"
                    className="pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full border border-white/25 bg-white/10 text-white shadow-[0_20px_60px_-12px_rgba(124,58,237,0.9)] backdrop-blur-xl transition hover:scale-105 hover:bg-white/20 sm:h-20 sm:w-20"
                    aria-label={t('host.play')}
                  >
                    <Play className="ms-1 h-7 w-7 fill-white sm:h-8 sm:w-8" />
                  </button>
                  <div className="pointer-events-none rounded-full bg-black/45 px-3.5 py-1.5 text-xs font-semibold text-white/90 backdrop-blur-md">
                    {ended ? t('host.sourceEnded') : !hasPlayed && progress < 0.1 ? t('host.waitingForPlay') : t('host.pause')}
                  </div>
                  {!hasPlayed && progress < 0.1 ? (
                    <div className="hidden text-[11px] text-white/60 sm:block">{t('host.previewNote')}</div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {isBuffering ? (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center pb-16">
                <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-black/60 px-4 py-2 text-sm font-medium text-white backdrop-blur-xl">
                  <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
                  {t('host.buffering')}
                </div>
              </div>
            ) : null}

            {playError ? (
              <div className="absolute inset-x-3 bottom-24 z-30 flex justify-center sm:bottom-28" role="alert">
                <div className="flex max-w-lg items-center gap-2 rounded-xl border border-amber-400/30 bg-black/75 px-3.5 py-2 text-xs text-amber-100 backdrop-blur-xl">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  {playError}
                </div>
              </div>
            ) : null}

            {/* Control dock */}
            <div className="absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 pb-3 pt-14 sm:px-4 sm:pb-4">
              <div className="flex items-center gap-2.5">
                <span className="mono hidden w-12 text-end text-[11px] font-medium text-white/80 sm:block" data-testid="host-current-time">
                  {formatTime(progress)}
                </span>
                <input
                  type="range"
                  className="range-cinema min-w-0 flex-1"
                  min={0}
                  max={duration > 0 ? duration : 1}
                  step={0.05}
                  value={duration > 0 ? progress : 0}
                  onChange={handleScrub}
                  disabled={duration <= 0}
                  aria-label={t('room.titleLabel')}
                  data-testid="host-progress"
                  style={{ ['--range-progress' as string]: `${progressPercent}%` }}
                />
                <span className="mono w-12 text-[11px] font-medium text-white/60" data-testid="host-duration">
                  {formatTime(duration)}
                </span>
              </div>

              <div className="mt-2 flex items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-950 shadow-[0_8px_30px_-8px_rgba(255,255,255,0.55)] transition hover:scale-105 sm:h-11 sm:w-11"
                  onClick={() => void togglePlay()}
                  aria-label={isPlaying ? t('host.pause') : t('host.play')}
                  data-testid="host-play-toggle"
                >
                  {isPlaying ? <Pause className="h-5 w-5 fill-slate-950" /> : <Play className="ms-0.5 h-5 w-5 fill-slate-950" />}
                </button>

                <button
                  type="button"
                  className="btn-icon h-9 w-9 border-transparent bg-transparent text-white/85 hover:bg-white/10"
                  onClick={() => seekBy(-10)}
                  aria-label={t('host.seekBack')}
                  title={t('host.seekBack')}
                  data-testid="host-seek-back"
                >
                  <SkipBack className="h-[18px] w-[18px]" />
                </button>
                <button
                  type="button"
                  className="btn-icon h-9 w-9 border-transparent bg-transparent text-white/85 hover:bg-white/10"
                  onClick={() => seekBy(10)}
                  aria-label={t('host.seekForward')}
                  title={t('host.seekForward')}
                  data-testid="host-seek-forward"
                >
                  <SkipForward className="h-[18px] w-[18px]" />
                </button>

                <div className="group ms-1 flex items-center gap-1">
                  <button
                    type="button"
                    className="btn-icon h-9 w-9 border-transparent bg-transparent text-white/85 hover:bg-white/10"
                    onClick={toggleMute}
                    aria-label={muted || volume === 0 ? t('host.unmute') : t('host.mute')}
                    title={muted || volume === 0 ? t('host.unmute') : t('host.mute')}
                    data-testid="host-mute"
                  >
                    {muted || volume === 0 ? <VolumeX className="h-[18px] w-[18px]" /> : <Volume2 className="h-[18px] w-[18px]" />}
                  </button>
                  <input
                    type="range"
                    className="range-cinema hidden w-20 md:block lg:w-24"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : volume}
                    onChange={handleVolume}
                    aria-label={t('host.volume')}
                    data-testid="host-volume"
                    style={{ ['--range-progress' as string]: `${volumePercent}%` }}
                  />
                </div>

                <div className="ms-auto flex items-center gap-1 sm:gap-1.5">
                  <button
                    type="button"
                    className="hidden items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-bold text-white/85 transition hover:bg-white/10 hover:text-white sm:inline-flex"
                    onClick={cycleSpeed}
                    title={t('host.speed')}
                    aria-label={`${t('host.speed')} ${rate}x`}
                    data-testid="host-speed"
                  >
                    <FastForward className="h-3.5 w-3.5" />
                    {rate}×
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.07] px-2.5 py-2 text-xs font-semibold text-white/85 transition hover:bg-white/15 hover:text-white"
                    onClick={handleChangeSource}
                    title={t('host.changeSource')}
                    data-testid="host-change-source"
                  >
                    {meta?.kind === 'url' ? <Link2 className="h-3.5 w-3.5" /> : <Film className="h-3.5 w-3.5" />}
                    <span className="hidden sm:inline">{t('host.changeSource')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-icon h-9 w-9 border-transparent bg-transparent text-white/85 hover:bg-white/10"
                    onClick={() => void toggleFullscreen()}
                    aria-label={fullscreen ? t('host.exitFullscreen') : t('host.fullscreen')}
                    title={fullscreen ? t('host.exitFullscreen') : t('host.fullscreen')}
                    data-testid="host-fullscreen"
                  >
                    {fullscreen ? <Minimize className="h-[18px] w-[18px]" /> : <Maximize className="h-[18px] w-[18px]" />}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {status === 'ready' ? (
        <div className="mt-3 flex flex-col gap-2 px-1 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-violet-500/20 text-violet-200">
              <Film className="h-3.5 w-3.5" />
            </span>
            <span className="font-semibold text-slate-200">{t('host.badge')}</span>
            <span className="text-slate-600">·</span>
            <span>{t('host.playbackHint')}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            {tracks && tracks.audio === 0 ? (
              <span className="inline-flex items-center gap-1 text-amber-300/90" title={t('source.tracks.audioMissingHint')}>
                <VolumeX className="h-3.5 w-3.5" />
                {t('source.tracks.audioMissing')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-emerald-300/80">
                <Volume2 className="h-3.5 w-3.5" />
                {t('source.tracks.ready')}
              </span>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
