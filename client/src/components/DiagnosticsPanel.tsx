import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Cpu,
  Globe2,
  Info,
  RefreshCw,
  Server,
  Timer,
  Wifi,
} from 'lucide-react';
import { QualityBadge } from './QualityBadge';
import { useI18n } from '../i18n/I18nContext';
import type {
  HostStatsSnapshot,
  IceConfigData,
  ParticipantRole,
  ViewerStatsSnapshot,
} from '../types';
import { isCaptureStreamSupported, isWebRtcSupported } from '../lib/media';
import { formatBitrate, formatMs, formatPercent } from '../lib/format';
import { copyText } from '../lib/clipboard';

interface DiagnosticsPanelProps {
  signalingUrl: string;
  roomCode: string;
  role: ParticipantRole;
  participantId: string;
  clockOffsetMs: number;
  iceConfig: IceConfigData | null;
  hostStats: HostStatsSnapshot | null;
  viewerStats: ViewerStatsSnapshot | null;
  viewerPeerState: string;
  participants: { id: string; displayName: string }[];
  signalingConnected: boolean;
  onReconnect: () => void;
}

function adaptiveSupported(): boolean {
  try {
    const Sender = RTCRtpSender as unknown as { getCapabilities?: (kind: string) => { codecs?: unknown[] } | null };
    const caps = typeof Sender.getCapabilities === 'function' ? Sender.getCapabilities('video') : null;
    return Boolean(caps && Array.isArray(caps.codecs) && caps.codecs.length > 0);
  } catch {
    return false;
  }
}

export function DiagnosticsPanel({
  signalingUrl,
  roomCode,
  role,
  participantId,
  clockOffsetMs,
  iceConfig,
  hostStats,
  viewerStats,
  viewerPeerState,
  participants,
  signalingConnected,
  onReconnect,
}: DiagnosticsPanelProps) {
  const { t, lang } = useI18n();
  const [copied, setCopied] = useState(false);

  const capabilities = {
    capture: isCaptureStreamSupported(),
    webrtc: isWebRtcSupported(),
    adaptive: adaptiveSupported(),
  };

  const nameFor = (id: string) => participants.find((participant) => participant.id === id)?.displayName ?? id.slice(0, 8);

  const copyDiagnostics = async () => {
    const payload = {
      app: 'AYHAM CINEMA',
      roomCode,
      role,
      participantId,
      signalingUrl,
      signalingConnected,
      clockOffsetMs,
      ice: iceConfig
        ? {
            turnEnabled: iceConfig.turnEnabled,
            stunCount: iceConfig.iceServers.filter((server) => {
              const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
              return urls.some((url) => url.startsWith('stun:'));
            }).length,
            turnCount: iceConfig.iceServers.filter((server) => {
              const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
              return urls.some((url) => url.startsWith('turn:') || url.startsWith('turns:'));
            }).length,
          }
        : null,
      capabilities,
      hostStats,
      viewerStats,
      viewerPeerState,
      copiedAt: new Date().toISOString(),
    };
    const ok = await copyText(JSON.stringify(payload, null, 2));
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const stunCount = iceConfig
    ? iceConfig.iceServers.filter((server) => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        return urls.some((url) => url.startsWith('stun:'));
      }).length
    : 0;
  const peer = hostStats ? Object.values(hostStats.peers) : [];
  const hostPeerEntries = Object.entries(hostStats?.peers ?? {});

  return (
    <div className="space-y-4" data-testid="diagnostics-panel">
      {/* Signaling & room */}
      <section className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <Server className="h-4 w-4 text-violet-300" />
            {t('diag.section.connection')}
          </h3>
          <button type="button" className="btn btn-ghost px-2.5 py-1.5 text-[11px]" onClick={copyDiagnostics}>
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? t('diag.copied') : t('diag.copy')}
          </button>
        </div>
        <dl className="space-y-2 text-xs">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-slate-400">{t('diag.signaling')}</dt>
            <dd className="mono flex min-w-0 items-center gap-1.5 truncate text-end text-slate-200">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${signalingConnected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
              <span className="truncate" dir="ltr">{signalingUrl.replace(/^https?:\/\//, '')}</span>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-slate-400">{t('diag.room')}</dt>
            <dd className="mono text-slate-200">{roomCode}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-slate-400">{t('diag.role')}</dt>
            <dd className="text-slate-200">{role === 'host' ? t('common.host') : t('common.viewer')}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-slate-400">{t('diag.participantId')}</dt>
            <dd className="mono max-w-[160px] truncate text-slate-200" dir="ltr">{participantId}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="flex items-center gap-1.5 text-slate-400">
              <Timer className="h-3.5 w-3.5" />
              {t('diag.clock')}
            </dt>
            <dd className="mono text-slate-200">{t('diag.clockValue', { ms: Math.round(clockOffsetMs) })}</dd>
          </div>
        </dl>
      </section>

      {/* ICE */}
      <section className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-white">
          <Globe2 className="h-4 w-4 text-sky-300" />
          {t('diag.ice')}
        </h3>
        <p className="text-xs text-slate-300" data-testid="diag-ice-summary">
          {t('diag.iceValue', { stun: stunCount, turn: iceConfig?.turnEnabled ? t('settings.enabled') : t('settings.disabled') })}
        </p>
        <p className="mt-2 flex items-start gap-2 text-[11px] leading-relaxed text-slate-500">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {iceConfig?.turnEnabled ? t('diag.iceTurnOn') : t('diag.iceTurnOff')}
        </p>
      </section>

      {/* Capabilities */}
      <section className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4">
        <h3 className="mb-2.5 flex items-center gap-2 text-sm font-bold text-white">
          <Cpu className="h-4 w-4 text-fuchsia-300" />
          {t('diag.capabilities')}
        </h3>
        <ul className="space-y-1.5 text-xs">
          {[
            { ok: capabilities.capture, label: t('diag.cap.captureStream') },
            { ok: capabilities.webrtc, label: t('diag.cap.webrtc') },
            { ok: capabilities.adaptive, label: t('diag.cap.adaptive') },
          ].map((row) => (
            <li key={row.label} className="flex items-center justify-between gap-3">
              <span className="text-slate-300">{row.label}</span>
              <span className={`chip shrink-0 ${row.ok ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200' : 'border-rose-400/25 bg-rose-400/10 text-rose-200'}`}>
                {row.ok ? t('diag.cap.yes') : t('diag.cap.no')}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* Host outbound peer stats */}
      {role === 'host' ? (
        <section className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-white">
              <Activity className="h-4 w-4 text-emerald-300" />
              {t('diag.peers')}
            </h3>
            <span className="chip border-white/10 text-[11px]">
              {t('diag.uploadTotal')}: <span className="mono" data-testid="diag-total-upload">{formatBitrate(hostStats?.totalBitrateKbps ?? 0)}</span>
            </span>
          </div>
          {hostPeerEntries.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/10 px-3 py-4 text-xs leading-relaxed text-slate-400">{t('diag.noPeers')}</p>
          ) : (
            <ul className="space-y-2.5">
              {hostPeerEntries.map(([peerId, peer]) => (
                <li key={peerId} className="rounded-xl border border-white/[0.07] bg-black/20 p-3" data-testid="diag-peer-row" data-peer-state={peer.connectionState}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-bold text-white">{nameFor(peerId)}</span>
                    <QualityBadge quality={peer.quality} />
                  </div>
                  {peer.bitrateKbps > 0 || peer.connectionState === 'connected' ? (
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">{t('diag.peerBitrate')}</dt>
                        <dd className="mono text-slate-200">{formatBitrate(peer.bitrateKbps)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">{t('diag.peerProfile')}</dt>
                        <dd className="mono text-slate-200">{t('diag.peerProfileValue', { bitrate: peer.profile.maxBitrateKbps, scale: peer.profile.scale })}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">{t('diag.peerLoss')}</dt>
                        <dd className="mono text-slate-200">{formatPercent(peer.packetLossPct)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">{t('diag.peerRtt')}</dt>
                        <dd className="mono text-slate-200">{formatMs(peer.rttMs)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">{t('diag.peerResolution')}</dt>
                        <dd className="mono text-slate-200">{peer.width && peer.height ? `${peer.width}×${peer.height}` : '—'}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">{t('diag.peerFps')}</dt>
                        <dd className="mono text-slate-200">{peer.fps ?? '—'}</dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="mt-1.5 text-[11px] text-slate-500">{t('diag.peerUnavailable')}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 flex items-start gap-2 text-[11px] leading-relaxed text-slate-500">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t('diag.adaptiveNote')}
          </p>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">{t('diag.meshNote')}</p>
        </section>
      ) : (
        <section className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4" data-testid="viewer-inbound-stats">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-white">
            <Wifi className="h-4 w-4 text-sky-300" />
            {t('diag.inbound')}
          </h3>
          {viewerStats ? (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.quality')}</dt>
                  <dd><QualityBadge quality={viewerStats.quality} /></dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.peerState')}</dt>
                  <dd className="mono text-slate-200">{viewerPeerState || viewerStats.connectionState}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.bitrate')}</dt>
                  <dd className="mono text-slate-200">{formatBitrate(viewerStats.bitrateKbps)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.inboundCodec')}</dt>
                  <dd className="mono truncate text-slate-200">{viewerStats.codec ?? '—'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.rtt')}</dt>
                  <dd className="mono text-slate-200">{formatMs(viewerStats.rttMs)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.jitter')}</dt>
                  <dd className="mono text-slate-200">{formatMs(viewerStats.jitterMs)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.loss')}</dt>
                  <dd className="mono text-slate-200">{formatPercent(viewerStats.packetLossPct)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('diag.framesDropped')}</dt>
                  <dd className="mono text-slate-200">{viewerStats.framesDropped}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('room.stats.resolution')}</dt>
                  <dd className="mono text-slate-200">{viewerStats.width && viewerStats.height ? `${viewerStats.width}×${viewerStats.height}` : '—'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{t('room.stats.fps')}</dt>
                  <dd className="mono text-slate-200">{viewerStats.fps ?? '—'}</dd>
                </div>
              </dl>
            </>
          ) : (
            <p className="rounded-xl border border-dashed border-white/10 px-3 py-4 text-xs leading-relaxed text-slate-400">{t('diag.inboundWaiting')}</p>
          )}
        </section>
      )}

      {/* Reconnect control */}
      <section className="rounded-2xl border border-amber-300/15 bg-amber-400/[0.05] p-4">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-amber-200">
            <RefreshCw className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-white">{t('diag.reconnect')}</h3>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{t('diag.reconnectHint')}</p>
            <button type="button" className="btn btn-outline mt-3 px-3.5 py-2 text-xs" onClick={onReconnect} data-testid="diag-reconnect">
              <RefreshCw className="h-3.5 w-3.5" />
              {t('diag.reconnect')}
            </button>
          </div>
        </div>
      </section>

      <p className="flex items-start gap-2 px-1 text-[11px] leading-relaxed text-slate-500">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {lang === 'ar' ? 'كل القياسات محلية في متصفحك ولا تُرسل إلى الخادم.' : 'All measurements are local to your browser and are never sent to the server.'}
      </p>
    </div>
  );
}
