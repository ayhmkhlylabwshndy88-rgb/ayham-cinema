import { Globe } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

export function LanguageToggle({ compact = false }: { compact?: boolean }) {
  const { lang, setLang, t } = useI18n();
  return (
    <div
      className="glass-soft inline-flex items-center gap-0.5 rounded-full p-1"
      role="group"
      aria-label={t('common.language')}
    >
      {!compact ? <Globe className="ms-2 me-1 h-3.5 w-3.5 text-slate-400" aria-hidden="true" /> : null}
      <button
        type="button"
        onClick={() => setLang('en')}
        aria-pressed={lang === 'en'}
        data-testid="lang-en"
        className={`rounded-full px-2.5 py-1 text-xs font-bold transition ${
          lang === 'en' ? 'bg-white text-slate-950 shadow' : 'text-slate-300 hover:text-white'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLang('ar')}
        aria-pressed={lang === 'ar'}
        data-testid="lang-ar"
        className={`rounded-full px-2.5 py-1 text-xs font-bold transition ${
          lang === 'ar' ? 'bg-white text-slate-950 shadow' : 'text-slate-300 hover:text-white'
        }`}
      >
        ع
      </button>
    </div>
  );
}
