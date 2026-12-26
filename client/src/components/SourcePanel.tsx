import { useRef, useState, type DragEvent, type FormEvent } from 'react';
import { AlertTriangle, FileVideo2, HardDrive, Link2, Loader2, ShieldAlert, UploadCloud } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { errorMessage } from '../lib/errors';
import type { CodedError } from '../lib/errors';

interface SourcePanelProps {
  loading: boolean;
  loadingText: string | null;
  error: CodedError | null;
  captureSupported: boolean;
  onSelectFile: (file: File) => void;
  onLoadUrl: (rawUrl: string) => void;
  onDismissError: () => void;
}

export function SourcePanel({
  loading,
  loadingText,
  error,
  captureSupported,
  onSelectFile,
  onLoadUrl,
  onDismissError,
}: SourcePanelProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'file' | 'url'>('file');
  const [url, setUrl] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const pickFile = (file: File | undefined | null) => {
    if (!file || loading) return;
    setLocalError(null);
    onSelectFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) pickFile(file);
  };

  const handleUrlSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (loading) return;
    const value = url.trim();
    if (!value) {
      setLocalError(t('errors.INVALID_URL'));
      return;
    }
    setLocalError(null);
    onLoadUrl(value);
  };

  const insecure = typeof window !== 'undefined' && !window.isSecureContext;

  return (
    <div className="relative flex h-full w-full overflow-y-auto bg-[radial-gradient(ellipse_at_top,rgba(76,54,170,0.35),transparent_60%),linear-gradient(160deg,#070a19,#03040b)] p-4 sm:p-6">
      <div className="dot-grid pointer-events-none absolute inset-0 opacity-25" />
      {/* m-auto centers the card when it fits and keeps its top reachable when the panel scrolls. */}
      <div className="relative m-auto w-full max-w-2xl">
        {error ? (
          <div
            className="mb-4 rounded-2xl border border-rose-400/30 bg-rose-950/55 p-4 text-start shadow-2xl backdrop-blur-xl"
            role="alert"
            data-testid="source-error"
          >
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-500/20 text-rose-200">
                <AlertTriangle className="h-4.5 w-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-rose-50">{t('source.error.title')}</div>
                <p className="mt-1 text-sm leading-relaxed text-rose-100/90" data-testid="source-error-message">
                  {errorMessage(t, error.code)}
                </p>
                {error.detail ? (
                  <details className="mt-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-xs text-rose-100/70">
                    <summary className="cursor-pointer select-none font-semibold text-rose-100/80">{t('source.error.detail')}</summary>
                    <code className="mono mt-1.5 block break-all text-[11px] leading-relaxed" data-testid="source-error-detail">
                      {error.code}: {error.detail}
                    </code>
                  </details>
                ) : null}
                <p className="mt-2 text-xs leading-relaxed text-rose-100/60">{t('source.error.hint')}</p>
                <button type="button" className="btn btn-ghost mt-3 px-3 py-2 text-xs" onClick={onDismissError}>
                  {t('source.error.retry')}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <div className="glass rounded-3xl p-4 sm:p-6">
          <div className="text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/35 to-sky-500/25 text-violet-100 ring-1 ring-white/10">
              <FileVideo2 className="h-5 w-5" />
            </div>
            <h2 className="mt-3 text-lg font-bold tracking-tight text-white sm:text-xl">{t('source.choose.title')}</h2>
            <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-slate-400 sm:text-sm">{t('source.choose.subtitle')}</p>
          </div>

          {!captureSupported ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-3 text-xs leading-relaxed text-amber-100" role="alert">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t('source.compat.unsupported')}</span>
            </div>
          ) : insecure ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-2.5 text-xs leading-relaxed text-amber-100/90">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t('source.compat.insecure')}</span>
            </div>
          ) : null}

          <div className="mt-5 grid grid-cols-2 gap-1.5 rounded-2xl border border-white/[0.07] bg-black/25 p-1.5">
            <button
              type="button"
              onClick={() => setTab('file')}
              aria-pressed={tab === 'file'}
              data-testid="source-tab-file"
              className={`inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${
                tab === 'file' ? 'bg-gradient-to-r from-violet-600/85 to-blue-600/70 text-white shadow-lg' : 'text-slate-400 hover:text-white'
              }`}
            >
              <HardDrive className="h-4 w-4" />
              {t('source.tab.file')}
            </button>
            <button
              type="button"
              onClick={() => setTab('url')}
              aria-pressed={tab === 'url'}
              data-testid="source-tab-url"
              className={`inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${
                tab === 'url' ? 'bg-gradient-to-r from-violet-600/85 to-blue-600/70 text-white shadow-lg' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Link2 className="h-4 w-4" />
              {t('source.tab.url')}
            </button>
          </div>

          {loading ? (
            <div className="mt-5 flex flex-col items-center justify-center gap-3 rounded-2xl border border-violet-400/20 bg-violet-500/[0.07] px-4 py-8 text-center" role="status" data-testid="source-loading">
              <Loader2 className="h-7 w-7 animate-spin text-violet-300" />
              <div className="text-sm font-semibold text-violet-50">{loadingText ?? t('common.loading')}</div>
            </div>
          ) : tab === 'file' ? (
            <div className="mt-5">
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/webm,video/ogg,video/quicktime,video/*,.mp4,.webm,.m4v,.mov,.ogv,.ogg"
                className="sr-only"
                data-testid="host-file-input"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  pickFile(file);
                  event.target.value = '';
                }}
              />
              <div
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center rounded-2xl border border-dashed px-4 py-7 text-center transition sm:py-9 ${
                  dragOver ? 'border-violet-300 bg-violet-500/15' : 'border-white/15 bg-white/[0.025] hover:border-violet-400/40 hover:bg-white/[0.04]'
                }`}
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/[0.06] text-violet-200 ring-1 ring-white/10">
                  <UploadCloud className="h-5 w-5" />
                </span>
                <div className="mt-3 text-sm font-semibold text-white">{t('source.file.drop')}</div>
                <button type="button" className="btn btn-primary mt-3 px-4 py-2.5 text-sm" onClick={() => fileInputRef.current?.click()}>
                  <HardDrive className="h-4 w-4" />
                  {t('source.file.browse')}
                </button>
                <p className="mt-3 max-w-md text-xs leading-relaxed text-slate-400">{t('source.file.hint')}</p>
                <p className="mt-1 text-[11px] text-slate-500">{t('source.file.limit')}</p>
              </div>
            </div>
          ) : (
            <form className="mt-5" onSubmit={handleUrlSubmit} noValidate>
              <label className="label" htmlFor="source-url">
                {t('source.url.label')}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="source-url"
                  className="input mono flex-1 text-sm"
                  dir="ltr"
                  inputMode="url"
                  placeholder={t('source.url.placeholder')}
                  value={url}
                  onChange={(event) => {
                    setUrl(event.target.value);
                    setLocalError(null);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="url-input"
                />
                <button type="submit" className="btn btn-primary shrink-0" data-testid="url-load">
                  <Link2 className="h-4 w-4" />
                  {t('source.url.load')}
                </button>
              </div>
              {localError ? (
                <p className="mt-2 text-xs font-medium text-rose-300" role="alert">
                  {localError}
                </p>
              ) : null}
              <p className="mt-2.5 text-xs leading-relaxed text-slate-400">{t('source.url.hint')}</p>
              <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2.5 text-xs leading-relaxed text-amber-100/85">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{t('source.url.warning')}</span>
              </div>
            </form>
          )}
        </div>

        <p className="mt-3 text-center text-[11px] leading-relaxed text-slate-500">{t('source.localOnly')}</p>
      </div>
    </div>
  );
}
