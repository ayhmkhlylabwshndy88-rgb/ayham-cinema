import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  Crown,
  Loader2,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  ShieldCheck,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { errorMessage } from '../lib/errors';
import type { CallMember } from '../types';

export type CallNoticeKey = 'call.notice.disconnected' | 'call.notice.ended';

interface CallPanelProps {
  selfId: string;
  connected: boolean;
  members: CallMember[];
  active: boolean;
  starting: boolean;
  muted: boolean;
  cameraOn: boolean;
  cameraStarting: boolean;
  localCameraStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  peerStates: Record<string, string>;
  errorCode: string | null;
  noticeKey: CallNoticeKey | null;
  onJoin: () => void;
  onLeave: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onClearError: () => void;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const letters = parts.slice(0, 2).map((part) => Array.from(part)[0] ?? '');
  return letters.join('').toUpperCase() || '?';
}

function hasLiveVideo(stream: MediaStream | null | undefined): boolean {
  if (!stream) return false;
  return stream.getVideoTracks().some((track) => track.readyState === 'live');
}

/** Attaches a real MediaStream (audio and/or video) to a media element. */
function StreamVideo({
  stream,
  muted,
  className,
  testId,
  peerId,
}: {
  stream: MediaStream;
  muted: boolean;
  className: string;
  testId: string;
  peerId?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    // Local preview is always muted so the user never hears their own microphone echo.
    video.muted = muted;
    if (video.srcObject !== stream) video.srcObject = stream;
    try {
      const playing = video.play();
      if (playing && typeof playing.catch === 'function') playing.catch(() => undefined);
    } catch {
      // autoplay is retried by the element once the user interacts
    }
    return () => {
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, [stream, muted]);

  return (
    <video
      ref={ref}
      className={className}
      data-testid={testId}
      data-peer-id={peerId}
      autoPlay
      playsInline
      muted={muted}
    />
  );
}

function PeerStateChip({ state }: { state: string }) {
  const { t } = useI18n();
  if (state === 'connected') {
    return (
      <span className="chip border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[10px] text-emerald-100">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
        {t('call.connectedPeer')}
      </span>
    );
  }
  if (state === 'failed' || state === 'disconnected' || state === 'closed') {
    return (
      <span className="chip border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-[10px] text-amber-100">
        <Loader2 className="h-3 w-3 animate-spin" />
        {t('call.peerFailed')}
      </span>
    );
  }
  return (
    <span className="chip border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-slate-300">
      <Loader2 className="h-3 w-3 animate-spin" />
      {t('call.connectingPeer')}
    </span>
  );
}

export function CallPanel({
  selfId,
  connected,
  members,
  active,
  starting,
  muted,
  cameraOn,
  cameraStarting,
  localCameraStream,
  remoteStreams,
  peerStates,
  errorCode,
  noticeKey,
  onJoin,
  onLeave,
  onToggleMute,
  onToggleCamera,
  onClearError,
}: CallPanelProps) {
  const { t } = useI18n();
  const selfMember = members.find((member) => member.participantId === selfId) ?? null;
  const peers = members.filter((member) => member.participantId !== selfId);
  const showLocalVideo = cameraOn && hasLiveVideo(localCameraStream);
  const errorText = errorCode ? errorMessage(t, errorCode) : null;

  const errorBanner = errorText ? (
    <div
      className="flex items-start gap-2 rounded-2xl border border-rose-400/25 bg-rose-500/10 px-3 py-2.5 text-xs leading-relaxed text-rose-100"
      role="alert"
      data-testid="call-error"
      data-error-code={errorCode ?? ''}
    >
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{errorText}</span>
      <button
        type="button"
        className="shrink-0 rounded-lg p-0.5 text-rose-200/70 transition hover:bg-white/10 hover:text-white"
        onClick={onClearError}
        aria-label={t('common.close')}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  ) : null;

  /* ------------------------------ Not in call ----------------------------- */

  if (!active) {
    return (
      <div
        className="flex flex-col gap-3"
        data-testid="call-panel"
        data-active="false"
        data-camera-on="false"
        data-muted="false"
        data-members={members.length}
      >
        <div className="relative overflow-hidden rounded-2xl border border-white/[0.07] bg-gradient-to-br from-violet-600/[0.16] via-white/[0.02] to-sky-500/[0.12] p-4">
          <div className="dot-grid pointer-events-none absolute inset-0 opacity-[0.12]" />
          <div className="relative flex items-start gap-3">
            <span className="glow-ring flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-sky-500 text-white">
              <PhoneCall className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-white">{t('call.start.title')}</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-300/90">{t('call.start.desc')}</p>
            </div>
          </div>
          <p className="relative mt-3 text-[11px] leading-relaxed text-slate-400">{t('call.start.permissionNote')}</p>
        </div>

        {noticeKey ? (
          <div
            className="flex items-start gap-2 rounded-2xl border border-amber-400/25 bg-amber-400/[0.08] px-3 py-2.5 text-xs leading-relaxed text-amber-100"
            role="status"
            data-testid="call-notice"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t(noticeKey)}</span>
          </div>
        ) : null}

        {errorBanner}

        <button
          type="button"
          className="btn btn-primary w-full py-3"
          onClick={onJoin}
          disabled={!connected || starting}
          data-testid="call-join"
        >
          {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <PhoneCall className="h-4 w-4" />}
          {starting ? t('call.starting') : t('call.start.button')}
        </button>
        {!connected ? (
          <p className="text-center text-[11px] text-amber-200/90" role="status">
            {t('call.start.disabledOffline')}
          </p>
        ) : (
          <p className="text-center text-[11px] text-slate-500">{t('call.start.cameraHint')}</p>
        )}

        <div className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3">
          {members.length > 0 ? (
            <>
              <div className="mb-2 flex items-center gap-2 px-0.5">
                <Users className="h-3.5 w-3.5 text-violet-300" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {t('call.roster.title', { count: members.length })}
                </span>
              </div>
              <ul className="space-y-1.5" data-testid="call-roster">
                {members.map((member) => (
                  <li
                    key={member.participantId}
                    className="flex items-center gap-2.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 py-2"
                    data-testid="call-roster-row"
                    data-participant-id={member.participantId}
                    data-camera-on={member.cameraOn ? 'true' : 'false'}
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500/45 to-sky-500/35 text-[11px] font-bold text-white ring-1 ring-white/10">
                      {initials(member.displayName)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-slate-100">
                          {member.displayName}
                          {member.participantId === selfId ? ` (${t('call.you')})` : ''}
                        </span>
                        {member.role === 'host' ? <Crown className="h-3 w-3 shrink-0 text-amber-300" /> : null}
                      </div>
                    </div>
                    <span
                      className={`chip px-2 py-0.5 text-[10px] ${
                        member.cameraOn
                          ? 'border-violet-400/30 bg-violet-500/10 text-violet-100'
                          : 'border-white/10 bg-white/[0.03] text-slate-400'
                      }`}
                    >
                      {member.cameraOn ? <Video className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                      {member.cameraOn ? t('call.roster.cameraOn') : t('call.roster.cameraOff')}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div className="flex flex-col items-center py-4 text-center" data-testid="call-roster-empty">
              <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/[0.05] text-slate-400">
                <Users className="h-4 w-4" />
              </span>
              <p className="mt-2 text-xs font-semibold text-slate-200">{t('call.emptyTitle')}</p>
              <p className="mt-1 max-w-[260px] text-[11px] leading-relaxed text-slate-500">{t('call.emptyDesc')}</p>
            </div>
          )}
        </div>

        <p className="flex items-start gap-2 px-1 text-[11px] leading-relaxed text-slate-500">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
          <span>{t('call.privacyNote')}</span>
        </p>
      </div>
    );
  }

  /* ------------------------------- In call -------------------------------- */

  return (
    <div
      className="flex flex-col gap-3"
      data-testid="call-panel"
      data-active="true"
      data-camera-on={cameraOn ? 'true' : 'false'}
      data-muted={muted ? 'true' : 'false'}
      data-members={members.length}
    >
      <div className="flex items-center gap-2.5 rounded-2xl border border-emerald-400/20 bg-emerald-500/[0.07] px-3 py-2.5">
        <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-200">
          <PhoneCall className="h-4 w-4" />
          <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_10px_#34d399]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold text-white" data-testid="call-status">
            {t('call.active')}
          </div>
          <div className="text-[11px] text-emerald-100/70">{t('call.activeCount', { count: members.length })}</div>
        </div>
        <span className="chip border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[10px] text-emerald-100">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          WebRTC
        </span>
      </div>

      {errorBanner}

      <div className="grid grid-cols-2 gap-2.5" data-testid="call-tiles">
        {/* Self tile */}
        <div
          className="relative aspect-video overflow-hidden rounded-2xl border border-violet-400/25 bg-gradient-to-br from-[#151a3c] to-[#060812] shadow-[0_14px_30px_-18px_rgba(0,0,0,0.9)]"
          data-testid="call-self-tile"
          data-camera-on={showLocalVideo ? 'true' : 'false'}
          data-muted={muted ? 'true' : 'false'}
        >
          {showLocalVideo && localCameraStream ? (
            <StreamVideo
              stream={localCameraStream}
              muted
              className="absolute inset-0 h-full w-full object-cover"
              testId="call-local-video"
            />
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-violet-500/60 to-sky-500/45 text-base font-bold text-white ring-1 ring-white/15">
                {initials(selfMember?.displayName ?? '')}
              </span>
              <span className="flex items-center gap-1 text-[10px] font-semibold text-slate-300">
                {cameraStarting ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {t('call.cameraStarting')}
                  </>
                ) : (
                  <>
                    <VideoOff className="h-3 w-3" />
                    {t('call.voiceOnly')}
                  </>
                )}
              </span>
            </div>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2.5 pb-2 pt-6">
            <span className="truncate text-[11px] font-bold text-white">{t('call.you')}</span>
            {muted ? (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-rose-500/85 text-white">
                <MicOff className="h-2.5 w-2.5" />
              </span>
            ) : (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/80 text-white">
                <Mic className="h-2.5 w-2.5" />
              </span>
            )}
            <span className="ms-auto flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-black/55 text-slate-200">
              {showLocalVideo ? <Video className="h-2.5 w-2.5" /> : <VideoOff className="h-2.5 w-2.5" />}
            </span>
          </div>
        </div>

        {/* Remote peers */}
        {peers.map((member) => {
          const stream = remoteStreams[member.participantId] ?? null;
          const state = peerStates[member.participantId] ?? '';
          const showVideo = Boolean(member.cameraOn) && hasLiveVideo(stream);
          return (
            <div
              key={member.participantId}
              className="relative aspect-video overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-br from-[#121735] to-[#05070f] shadow-[0_14px_30px_-18px_rgba(0,0,0,0.9)]"
              data-testid="call-peer-tile"
              data-peer-id={member.participantId}
              data-camera-on={member.cameraOn ? 'true' : 'false'}
              data-state={state || 'connecting'}
            >
              {stream ? (
                <StreamVideo
                  stream={stream}
                  muted={false}
                  className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
                    showVideo ? 'opacity-100' : 'opacity-0'
                  }`}
                  testId="call-peer-video"
                  peerId={member.participantId}
                />
              ) : null}
              {!showVideo ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-fuchsia-500/45 to-violet-500/50 text-base font-bold text-white ring-1 ring-white/15">
                    {initials(member.displayName)}
                  </span>
                  <span className="flex items-center gap-1 text-[10px] font-semibold text-slate-300">
                    {member.cameraOn ? <Video className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                    {member.cameraOn ? t('call.roster.cameraOn') : t('call.roster.cameraOff')}
                  </span>
                </div>
              ) : null}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2.5 pb-2 pt-6">
                <span className="truncate text-[11px] font-bold text-white">{member.displayName}</span>
                {member.role === 'host' ? <Crown className="h-3 w-3 shrink-0 text-amber-300" /> : null}
                <span className="ms-auto flex items-center gap-1">
                  {member.cameraOn ? (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-violet-500/80 text-white">
                      <Video className="h-2.5 w-2.5" />
                    </span>
                  ) : (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-black/55 text-slate-200">
                      <Mic className="h-2.5 w-2.5" />
                    </span>
                  )}
                </span>
              </div>
              <div className="absolute left-2 top-2 flex items-center" data-testid="call-peer-state">
                <PeerStateChip state={state} />
              </div>
            </div>
          );
        })}
      </div>

      {peers.length === 0 ? (
        <div
          className="flex flex-col items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-5 text-center"
          data-testid="call-waiting"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/[0.05] text-slate-300">
            <Users className="h-4 w-4" />
          </span>
          <p className="mt-2 text-xs font-semibold text-slate-200">{t('call.emptyTitle')}</p>
          <p className="mt-1 max-w-[280px] text-[11px] leading-relaxed text-slate-500">{t('call.emptyDesc')}</p>
        </div>
      ) : null}

      {members.length >= 3 ? (
        <p className="rounded-2xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[11px] leading-relaxed text-slate-400">
          {t('call.meshNote', { count: members.length, peers: members.length - 1 })}
        </p>
      ) : null}

      {/* Native-style call controls */}
      <div
        className="grid grid-cols-3 gap-2 rounded-2xl border border-white/[0.07] bg-black/30 p-2"
        role="group"
        aria-label={t('call.title')}
      >
        <button
          type="button"
          className="group flex flex-col items-center gap-1.5 rounded-2xl px-2 py-2 transition hover:bg-white/[0.05] active:scale-[0.97]"
          onClick={onToggleMute}
          aria-pressed={muted}
          aria-label={muted ? t('call.unmute') : t('call.mute')}
          title={muted ? t('call.unmute') : t('call.mute')}
          data-testid="call-mute"
        >
          <span
            className={`flex h-11 w-11 items-center justify-center rounded-full transition ${
              muted
                ? 'bg-gradient-to-br from-rose-500 to-rose-600 text-white shadow-[0_10px_24px_-10px_rgba(244,63,94,0.9)]'
                : 'bg-white/[0.09] text-white ring-1 ring-white/10 group-hover:bg-white/[0.14]'
            }`}
          >
            {muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </span>
          <span className={`text-[10px] font-semibold ${muted ? 'text-rose-200' : 'text-slate-300'}`}>
            {muted ? t('call.unmute') : t('call.mute')}
          </span>
        </button>

        <button
          type="button"
          className="group flex flex-col items-center gap-1.5 rounded-2xl px-2 py-2 transition hover:bg-white/[0.05] active:scale-[0.97] disabled:opacity-60"
          onClick={onToggleCamera}
          disabled={cameraStarting}
          aria-pressed={cameraOn}
          aria-label={cameraStarting ? t('call.cameraStarting') : cameraOn ? t('call.turnCameraOff') : t('call.turnCameraOn')}
          title={cameraStarting ? t('call.cameraStarting') : cameraOn ? t('call.turnCameraOff') : t('call.turnCameraOn')}
          data-testid="call-camera"
          data-camera-on={cameraOn ? 'true' : 'false'}
        >
          <span
            className={`flex h-11 w-11 items-center justify-center rounded-full transition ${
              cameraOn
                ? 'bg-gradient-to-br from-violet-500 to-sky-500 text-white shadow-[0_10px_24px_-10px_rgba(124,58,237,0.95)]'
                : 'bg-white/[0.09] text-white ring-1 ring-white/10 group-hover:bg-white/[0.14]'
            }`}
          >
            {cameraStarting ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : cameraOn ? (
              <Video className="h-5 w-5" />
            ) : (
              <VideoOff className="h-5 w-5" />
            )}
          </span>
          <span className={`text-center text-[10px] font-semibold leading-tight ${cameraOn ? 'text-violet-200' : 'text-slate-300'}`}>
            {cameraStarting ? t('call.cameraStarting') : cameraOn ? t('call.turnCameraOff') : t('call.turnCameraOn')}
          </span>
        </button>

        <button
          type="button"
          className="group flex flex-col items-center gap-1.5 rounded-2xl px-2 py-2 transition hover:bg-rose-500/[0.06] active:scale-[0.97]"
          onClick={onLeave}
          aria-label={t('call.leave')}
          title={t('call.leave')}
          data-testid="call-leave"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-rose-500 to-red-600 text-white shadow-[0_10px_24px_-10px_rgba(244,63,94,0.95)]">
            <PhoneOff className="h-5 w-5" />
          </span>
          <span className="text-[10px] font-semibold text-rose-200">{t('call.leave')}</span>
        </button>
      </div>

      <p className="flex items-start gap-2 px-1 text-[11px] leading-relaxed text-slate-500">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
        <span>{t('call.privacyNote')}</span>
      </p>
    </div>
  );
}
