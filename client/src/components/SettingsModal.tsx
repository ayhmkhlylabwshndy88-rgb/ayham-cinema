import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Globe2, Loader2, RotateCcw, Server, ShieldCheck, Wifi } from 'lucide-react';
import { Modal } from './Modal';
import { useI18n } from '../i18n/I18nContext';
import { useSettings } from '../context/SettingsContext';
import { normalizeServerUrl, serverHostLabel } from '../lib/config';
import { checkHealth } from '../lib/api';
import { errorMessage } from '../lib/errors';

type ProbeState =
  | { kind: 'idle' }
  | { kind: 'testing' }
  | { kind: 'ok'; rooms: number; version: string }
  | { kind: 'error'; message: string };

export function SettingsModal() {
  const { t, lang, setLang } = useI18n();
  const { settingsOpen, closeSettings, signalingUrl, defaultSignalingUrl, setSignalingUrl } = useSettings();
  const [urlInput, setUrlInput] = useState(signalingUrl);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [probe, setProbe] = useState<ProbeState>({ kind: 'idle' });

  useEffect(() => {
    if (!settingsOpen) return;
    setUrlInput(signalingUrl);
    setError(null);
    setSaved(false);
    setProbe({ kind: 'idle' });
  }, [settingsOpen, signalingUrl]);

  const handleTest = async () => {
    const normalized = normalizeServerUrl(urlInput);
    if (!normalized) {
      setError(t('settings.invalidServer'));
      return;
    }
    setError(null);
    setSaved(false);
    setProbe({ kind: 'testing' });
    try {
      const health = await checkHealth(normalized);
      setProbe({ kind: 'ok', rooms: health.rooms, version: health.version });
    } catch (err) {
      setProbe({ kind: 'error', message: errorMessage(t, (err as { code?: string }).code) });
    }
  };

  const handleSave = () => {
    const normalized = normalizeServerUrl(urlInput);
    if (!normalized) {
      setError(t('settings.invalidServer'));
      return;
    }
    setSignalingUrl(normalized);
    setUrlInput(normalized);
    setError(null);
    setSaved(true);
    setProbe({ kind: 'idle' });
  };

  const handleReset = () => {
    setSignalingUrl(null);
    setUrlInput(defaultSignalingUrl);
    setError(null);
    setSaved(true);
    setProbe({ kind: 'idle' });
  };

  const desktop = Boolean(window.ayhamDesktop?.isDesktop);

  return (
    <Modal
      open={settingsOpen}
      onClose={closeSettings}
      title={t('settings.title')}
      subtitle={t('settings.subtitle')}
      size="md"
      testId="settings-modal"
      footer={
        <>
          <button type="button" className="btn btn-ghost me-auto" onClick={handleReset}>
            <RotateCcw className="h-4 w-4" />
            {t('settings.resetDefault')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={closeSettings}>
            {t('common.close')}
          </button>
          <button type="button" className="btn btn-primary" onClick={handleSave} data-testid="settings-save">
            {t('common.save')}
          </button>
        </>
      }
    >
      <div className="space-y-6">
        <section>
          <div className="label flex items-center gap-2">
            <Globe2 className="h-3.5 w-3.5" />
            {t('settings.language')}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(['en', 'ar'] as const).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setLang(code)}
                aria-pressed={lang === code}
                className={`rounded-xl border px-4 py-3 text-sm font-semibold transition ${
                  lang === code
                    ? 'border-violet-400/60 bg-violet-500/20 text-white shadow-[0_0_24px_-10px_rgba(139,92,246,0.9)]'
                    : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                }`}
              >
                {code === 'en' ? t('common.english') : t('common.arabic')}
              </button>
            ))}
          </div>
        </section>

        <section className="hairline" />

        <section>
          <label htmlFor="settings-signaling" className="label flex items-center gap-2">
            <Server className="h-3.5 w-3.5" />
            {t('settings.signaling')}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="settings-signaling"
              className="input mono flex-1 text-sm"
              dir="ltr"
              value={urlInput}
              onChange={(event) => {
                setUrlInput(event.target.value);
                setError(null);
                setSaved(false);
              }}
              placeholder={defaultSignalingUrl}
              aria-invalid={Boolean(error)}
              data-testid="settings-signaling-input"
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              className="btn btn-outline"
              onClick={handleTest}
              disabled={probe.kind === 'testing'}
              data-testid="settings-test-connection"
            >
              {probe.kind === 'testing' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wifi className="h-4 w-4" />}
              {probe.kind === 'testing' ? t('settings.testing') : t('settings.testConnection')}
            </button>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">{t('settings.signalingHint')}</p>
          <p className="mt-1 text-[11px] text-slate-500">
            {t('settings.signalingDefault', { url: defaultSignalingUrl })}
            {signalingUrl !== defaultSignalingUrl ? (
              <span className="ms-2 text-violet-300">· {serverHostLabel(signalingUrl)}</span>
            ) : null}
          </p>
          {error ? (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-200" role="alert">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}
          {saved && !error ? (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2.5 text-sm text-emerald-200" role="status">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t('settings.saved')}</span>
            </div>
          ) : null}
          {probe.kind === 'ok' ? (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2.5 text-sm text-emerald-200" role="status">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t('settings.connectionOkRooms', { rooms: probe.rooms })}</span>
            </div>
          ) : null}
          {probe.kind === 'error' ? (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-200" role="alert">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {t('settings.connectionFail')} {probe.message}
              </span>
            </div>
          ) : null}
        </section>

        <section className="hairline" />

        <section className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <ShieldCheck className="h-4 w-4 text-emerald-300" />
            {t('settings.transport')}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">{t('settings.transportText')}</p>
          <p className="mt-2 text-[11px] text-slate-500">{desktop ? t('settings.desktopApp') : t('settings.webApp')}</p>
        </section>
      </div>
    </Modal>
  );
}
