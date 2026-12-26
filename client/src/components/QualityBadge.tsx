import type { Quality } from '../types';
import { useI18n } from '../i18n/I18nContext';

const dotColors: Record<Quality, string> = {
  excellent: 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]',
  good: 'bg-lime-400 shadow-[0_0_10px_rgba(163,230,53,0.8)]',
  fair: 'bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.8)]',
  poor: 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.8)]',
  connecting: 'bg-sky-400 animate-pulse',
  offline: 'bg-slate-500',
};

const textColors: Record<Quality, string> = {
  excellent: 'text-emerald-200 border-emerald-400/25 bg-emerald-400/10',
  good: 'text-lime-200 border-lime-400/25 bg-lime-400/10',
  fair: 'text-amber-200 border-amber-400/25 bg-amber-400/10',
  poor: 'text-rose-200 border-rose-400/25 bg-rose-400/10',
  connecting: 'text-sky-200 border-sky-400/25 bg-sky-400/10',
  offline: 'text-slate-300 border-white/10 bg-white/5',
};

export function QualityBadge({ quality, label }: { quality: Quality; label?: string }) {
  const { t } = useI18n();
  return (
    <span className={`chip border ${textColors[quality]}`} title={t('room.quality.label')}>
      <span className={`h-2 w-2 rounded-full ${dotColors[quality]}`} />
      {label ?? t(`quality.${quality}`)}
    </span>
  );
}

export function qualityFromState(state: string): Quality {
  if (state === 'connected' || state === 'completed') return 'connecting';
  if (state === 'failed' || state === 'closed') return 'poor';
  return 'connecting';
}
