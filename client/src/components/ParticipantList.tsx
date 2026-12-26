import { Check, Copy, Crown, Link2, Radio, UserRound } from 'lucide-react';
import { QualityBadge } from './QualityBadge';
import { useI18n } from '../i18n/I18nContext';
import type {
  HostStatsSnapshot,
  ParticipantRole,
  PublicParticipant,
  Quality,
  ViewerStatsSnapshot,
} from '../types';
import { prettyRoomCode } from '../lib/format';

interface ParticipantListProps {
  participants: PublicParticipant[];
  selfId: string;
  hostId: string;
  maxParticipants: number;
  inviteLink: string;
  roomCode: string;
  roomTitle: string;
  role: ParticipantRole;
  hostStats: HostStatsSnapshot | null;
  viewerStats: ViewerStatsSnapshot | null;
  viewerPeerState: string;
  copied: boolean;
  onCopyInvite: () => void;
}

function initialOf(name: string): string {
  const trimmed = name.trim();
  return trimmed ? [...trimmed][0].toUpperCase() : '?';
}

function qualityForViewerPeer(state: string): Quality {
  if (state === 'connected' || state === 'completed') return 'connecting';
  if (state === 'failed' || state === 'closed') return 'poor';
  return 'connecting';
}

export function ParticipantList({
  participants,
  selfId,
  hostId,
  maxParticipants,
  inviteLink,
  roomCode,
  roomTitle,
  role,
  hostStats,
  viewerStats,
  viewerPeerState,
  copied,
  onCopyInvite,
}: ParticipantListProps) {
  const { t } = useI18n();
  const host = participants.find((participant) => participant.id === hostId);
  const onlineCount = participants.filter((participant) => participant.online).length;
  const viewers = participants.filter((participant) => participant.id !== hostId);
  const showHostIndicator = host?.online;

  return (
    <div className="space-y-4">
      {/* Invite card */}
      <section className="rounded-2xl border border-violet-400/20 bg-gradient-to-br from-violet-600/[0.14] via-white/[0.03] to-sky-500/[0.08] p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white">{t('room.invite.title')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('room.invite.desc')}</p>
          </div>
          <span
            className="mono shrink-0 rounded-xl border border-white/10 bg-black/30 px-2.5 py-1.5 text-sm font-bold tracking-[0.18em] text-violet-100"
            data-testid="room-code"
          >
            {prettyRoomCode(roomCode)}
          </span>
        </div>
        {roomTitle ? <div className="mt-2 truncate text-xs font-medium text-slate-300">{roomTitle}</div> : null}
        <div className="mt-3 flex items-center gap-2">
          <div className="min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-black/30 px-3 py-2">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              <Link2 className="h-3 w-3" />
              {t('room.copyInvite')}
            </div>
            <div className="mono mt-0.5 truncate text-[11px] text-slate-300" data-testid="invite-link" title={inviteLink}>
              {inviteLink}
            </div>
          </div>
          <button
            type="button"
            className={`btn shrink-0 px-3 py-2.5 text-xs ${copied ? 'btn-outline border-emerald-400/40 text-emerald-200' : 'btn-primary'}`}
            onClick={onCopyInvite}
            data-testid="copy-invite"
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            <span className="hidden sm:inline">{copied ? t('common.copied') : t('room.invite.copy')}</span>
          </button>
        </div>
      </section>

      {/* Participants */}
      <section>
        <div className="mb-2.5 flex items-center justify-between px-1">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <UserRound className="h-4 w-4 text-violet-300" />
            {t('room.participants.title')}
          </h3>
          <span className="chip border-white/10 text-[11px] text-slate-300" data-testid="participants-count">
            {t('room.participants.count', { count: onlineCount, max: maxParticipants })}
          </span>
        </div>

        <ul className="space-y-1.5" data-testid="participant-list">
          {host ? (
            <li
              className="flex items-center gap-3 rounded-2xl border border-violet-400/15 bg-violet-500/[0.07] px-3 py-2.5"
              data-testid="participant-row"
              data-role="host"
              data-online={host.online ? 'true' : 'false'}
            >
              <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-blue-500 text-sm font-extrabold text-white shadow-[0_8px_20px_-8px_rgba(124,58,237,0.9)]">
                {initialOf(host.displayName)}
                <span
                  className={`absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-[#0b0e21] ${
                    host.online ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-semibold text-white">{host.displayName}</span>
                  {host.id === selfId ? <span className="chip border-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">{t('room.participants.you')}</span> : null}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-violet-200/80">
                  <Crown className="h-3 w-3 text-amber-300" />
                  {t('room.participants.host')}
                  {!host.online ? <span className="text-rose-300">· {t('room.participants.offline')}</span> : null}
                </div>
              </div>
              {role === 'viewer' && host.online ? (
                <QualityBadge
                  quality={viewerStats?.quality ?? qualityForViewerPeer(viewerPeerState)}
                />
              ) : null}
            </li>
          ) : null}

          {viewers.map((viewer) => {
            const peerStats = hostStats?.peers[viewer.id];
            return (
              <li
                key={viewer.id}
                className="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.025] px-3 py-2.5"
                data-testid="participant-row"
                data-role="viewer"
                data-online={viewer.online ? 'true' : 'false'}
              >
                <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.07] text-sm font-bold text-slate-100 ring-1 ring-white/10">
                  {initialOf(viewer.displayName)}
                  <span
                    className={`absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-[#0b0e21] ${
                      viewer.online ? 'bg-emerald-400' : 'bg-slate-500'
                    }`}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-white">{viewer.displayName}</span>
                    {viewer.id === selfId ? (
                      <span className="chip border-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">{t('room.participants.you')}</span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                    {viewer.online ? (
                      <>
                        <Radio className="h-3 w-3 text-emerald-300/80" />
                        {role === 'host' && peerStats ? (
                          <span className="mono">
                            {peerStats.bitrateKbps > 0 ? `${peerStats.bitrateKbps} kbps` : t('quality.connecting')}
                          </span>
                        ) : (
                          t('common.viewer')
                        )}
                      </>
                    ) : (
                      <span className="text-amber-300/90">{t('room.participants.offline')}</span>
                    )}
                  </div>
                </div>
                {role === 'host' && viewer.online && peerStats ? (
                  <QualityBadge quality={peerStats.quality} />
                ) : null}
              </li>
            );
          })}
        </ul>

        {viewers.length === 0 ? (
          <div className="mt-2 rounded-2xl border border-dashed border-white/10 px-4 py-6 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-white/[0.05] text-slate-300">
              <UserRound className="h-4 w-4" />
            </div>
            <div className="mt-2.5 text-sm font-semibold text-slate-200">{t('room.participants.waiting')}</div>
            <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-slate-500">
              {t('room.participants.emptyDesc', { max: maxParticipants })}
            </p>
          </div>
        ) : null}

        {showHostIndicator === false && role === 'host' ? (
          <p className="mt-2 px-1 text-[11px] text-slate-500">{t('room.participants.host')}: {t('room.participants.offline')}</p>
        ) : null}
      </section>
    </div>
  );
}
