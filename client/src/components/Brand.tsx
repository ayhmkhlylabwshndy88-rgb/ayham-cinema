import { useI18n } from '../i18n/I18nContext';

interface BrandProps {
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
  className?: string;
}

const markSizes: Record<NonNullable<BrandProps['size']>, string> = {
  sm: 'h-9 w-9',
  md: 'h-11 w-11',
  lg: 'h-16 w-16',
};

const titleSizes: Record<NonNullable<BrandProps['size']>, string> = {
  sm: 'text-[15px]',
  md: 'text-lg',
  lg: 'text-2xl sm:text-3xl',
};

export function BrandMark({ className = 'h-11 w-11' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="ayham-mark-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#8b5cf6" />
          <stop offset="52%" stopColor="#5b5bf6" />
          <stop offset="100%" stopColor="#0ea5e9" />
        </linearGradient>
        <linearGradient id="ayham-mark-shine" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
          <stop offset="45%" stopColor="#ffffff" stopOpacity="0.04" />
        </linearGradient>
        <filter id="ayham-mark-glow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.4" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <rect x="3" y="3" width="58" height="58" rx="18" fill="url(#ayham-mark-bg)" />
      <rect x="3" y="3" width="58" height="58" rx="18" fill="url(#ayham-mark-shine)" />
      <rect x="4" y="4" width="56" height="56" rx="17" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
      {/* Film strip perforations */}
      <g fill="rgba(255,255,255,0.28)">
        <rect x="10" y="14" width="4" height="5" rx="1.4" />
        <rect x="10" y="24" width="4" height="5" rx="1.4" />
        <rect x="10" y="34" width="4" height="5" rx="1.4" />
        <rect x="10" y="44" width="4" height="5" rx="1.4" />
        <rect x="50" y="14" width="4" height="5" rx="1.4" />
        <rect x="50" y="24" width="4" height="5" rx="1.4" />
        <rect x="50" y="34" width="4" height="5" rx="1.4" />
        <rect x="50" y="44" width="4" height="5" rx="1.4" />
      </g>
      {/* Play triangle */}
      <path
        d="M25.5 20.5c0-1.8 1.95-2.9 3.48-1.98l17.1 10.5c1.45.9 1.45 3.02 0 3.92l-17.1 10.5c-1.53.93-3.48-.17-3.48-1.97V20.5Z"
        fill="#ffffff"
        filter="url(#ayham-mark-glow)"
      />
      {/* Cinema sparkle */}
      <path d="M20 16.5l1.2 2.9 2.9 1.2-2.9 1.2L20 24.7l-1.2-2.9-2.9-1.2 2.9-1.2L20 16.5Z" fill="#fde68a" />
    </svg>
  );
}

export function Brand({ size = 'md', showTagline = false, className = '' }: BrandProps) {
  const { t } = useI18n();
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <BrandMark className={markSizes[size]} />
      <div className="min-w-0">
        <div className={`font-extrabold leading-none tracking-[0.16em] text-white ${titleSizes[size]}`}>
          AYHAM <span className="text-gradient">CINEMA</span>
        </div>
        {showTagline ? (
          <div className="mt-1.5 text-[11px] font-medium text-slate-400">{t('brand.tagline')}</div>
        ) : null}
      </div>
    </div>
  );
}
