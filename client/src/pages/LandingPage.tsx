import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Clapperboard,
  Copy,
  Eye,
  EyeOff,
  Film,
  Gauge,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  Monitor,
  PhoneCall,
  Radio,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Brand } from '../components/Brand';
import { CinematicBackground } from '../components/CinematicBackground';
import { LanguageToggle } from '../components/LanguageToggle';
import { useI18n } from '../i18n/I18nContext';
import { useSettings } from '../context/SettingsContext';
import { ApiError, checkHealth, createRoom, getRoomInfo, type RoomInfo } from '../lib/api';
import { errorMessage } from '../lib/errors';
import { normalizeRoomCode, prettyRoomCode } from '../lib/format';
import { navigate } from '../lib/router';
import { saveSession, setPendingViewerJoin } from '../lib/session';
import { serverHostLabel } from '../lib/config';

type Tab = 'create' | 'join';

export function LandingPage({ initialJoinCode = '' }: { initialJoinCode?: string }) {
  const { t } = useI18n();
  const { signalingUrl, openSettings } = useSettings();
  const [tab, setTab] = useState<Tab>(initialJoinCode ? 'join' : 'create');

  // Create-room form
  const [createName, setCreateName] = useState('');
  const [createTitle, setCreateTitle] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [showCreatePassword, setShowCreatePassword] = useState(false);

  // Join-room form
  const [joinCode, setJoinCode] = useState(normalizeRoomCode(initialJoinCode));
  const [joinName, setJoinName] = useState('');
  const [joinPassword, setJoinPassword] = useState('');
  const [showJoinPassword, setShowJoinPassword] = useState(false);

  const [submitting, setSubmitting] = useState<Tab | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [preview, setPreview] = useState<RoomInfo | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const errorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialJoinCode) {
      setJoinCode(normalizeRoomCode(initialJoinCode));
      setTab('join');
    }
  }, [initialJoinCode]);

  useEffect(() => {
    let cancelled = false;
    setServerOnline(null);
    checkHealth(signalingUrl)
      .then(() => {
        if (!cancelled) setServerOnline(true);
      })
      .catch(() => {
        if (!cancelled) setServerOnline(false);
      });
    return () => {
      cancelled = true;
    };
  }, [signalingUrl]);

  useEffect(() => {
    if (tab !== 'join' || joinCode.length !== 6) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    const timer = window.setTimeout(() => {
      getRoomInfo(signalingUrl, joinCode)
        .then((info) => {
          if (cancelled) return;
          setPreview(info);
          setPreviewLoading(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setPreview(null);
          setPreviewLoading(false);
          const code = err instanceof ApiError ? err.code : 'NETWORK_ERROR';
          setPreviewError(code === 'ROOM_NOT_FOUND' ? null : errorMessage(t, code));
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, joinCode, signalingUrl, t]);

  const inviteDetected = Boolean(initialJoinCode && normalizeRoomCode(initialJoinCode).length === 6);
  const previewInviteCode = useMemo(() => (preview ? prettyRoomCode(preview.code) : ''), [preview]);

  const showError = (message: string) => {
    setError(message);
    window.setTimeout(() => errorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50);
  };

  const venueName = useMemo(() => {
    const trimmed = createTitle.trim();
    return trimmed;
  }, [createTitle]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const name = createName.trim();
    if (!name) {
      showError(t('errors.INVALID_NAME'));
      return;
    }
    if (name.length > 32) {
      showError(t('errors.INVALID_NAME'));
      return;
    }
    if (createPassword && createPassword.length < 4) {
      showError(t('errors.INVALID_PASSWORD_TOO_SHORT'));
      return;
    }
    setSubmitting('create');
    try {
      const result = await createRoom(signalingUrl, {
        displayName: name,
        title: venueName,
        password: createPassword,
      });
      saveSession({
        roomCode: result.room.code,
        role: 'host',
        resumeToken: result.host.resumeToken,
        displayName: result.host.displayName,
        title: result.room.title,
        participantId: result.host.participantId,
      });
      navigate(`/room/${result.room.code}`);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'NETWORK_ERROR';
      if (code === 'NETWORK_ERROR' || code === 'NETWORK_TIMEOUT') setServerOnline(false);
      showError(errorMessage(t, code));
    } finally {
      setSubmitting(null);
    }
  };

  const handleJoin = (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const name = joinName.trim();
    if (!name) {
      showError(t('errors.INVALID_NAME'));
      return;
    }
    const code = normalizeRoomCode(joinCode);
    if (code.length !== 6) {
      showError(t('errors.ROOM_NOT_FOUND'));
      return;
    }
    if (preview?.locked && !joinPassword) {
      showError(t('errors.INVALID_PASSWORD'));
      return;
    }
    setPendingViewerJoin({ roomCode: code, displayName: name, password: joinPassword });
    navigate(`/room/${code}`);
  };

  const fillInviteCode = async () => {
    const text = normalizeRoomCode(joinCode || initialJoinCode);
    const { copyText } = await import('../lib/clipboard');
    await copyText(text);
  };

  return (
    <div className="relative min-h-screen overflow-hidden">
      <CinematicBackground />
      <header className="safe-top relative z-10 mx-auto flex max-w-7xl items-center justify-between gap-3 px-5 py-5 lg:px-8">
        <Brand size="md" showTagline />
        <div className="flex items-center gap-2">
          <LanguageToggle />
          <button
            type="button"
            className="btn-icon"
            onClick={openSettings}
            aria-label={t('common.openSettings')}
            title={t('common.openSettings')}
            data-testid="open-settings"
          >
            <Settings className="h-[18px] w-[18px]" />
          </button>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-7xl px-5 pb-16 lg:px-8">
        <AnimatePresence>
          {serverOnline === false ? (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mb-6 flex flex-col gap-3 rounded-2xl border border-amber-400/25 bg-amber-400/[0.08] px-4 py-3 text-sm text-amber-100 sm:flex-row sm:items-center"
              role="alert"
              data-testid="server-unreachable"
            >
              <div className="flex items-start gap-2.5">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-semibold">{t('landing.signaling.unreachableTitle')}</div>
                  <div className="mt-0.5 text-amber-100/75">
                    {t('landing.signaling.unreachableText', { url: serverHostLabel(signalingUrl) })}
                  </div>
                </div>
              </div>
              <button type="button" className="btn btn-ghost ms-auto shrink-0" onClick={openSettings}>
                <Settings className="h-4 w-4" />
                {t('common.openSettings')}
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <section className="grid items-center gap-10 pt-4 lg:grid-cols-[1.04fr_0.96fr] lg:gap-14 lg:pt-10">
          <motion.div
            initial={{ opacity: 0, y: 22 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
            className="text-center lg:text-start"
          >
            <div className="glass-soft inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-semibold tracking-wide text-violet-100/90 sm:text-xs">
              <Sparkles className="h-3.5 w-3.5 text-fuchsia-300" />
              {t('landing.eyebrow')}
            </div>

            <h1 className="mt-6 text-[2.55rem] font-extrabold leading-[1.03] tracking-[-0.035em] text-white sm:text-6xl lg:text-[4.35rem]">
              <span className="block">{t('landing.title1')}</span>
              <span className="block">{t('landing.title2')}</span>
              <span className="text-gradient mt-1 block pb-2">{t('landing.title3')}</span>
            </h1>

            <p className="mx-auto mt-5 max-w-xl text-[15px] leading-relaxed text-slate-300/90 sm:text-base lg:mx-0 lg:text-[17px]">
              {t('landing.subtitle')}
            </p>

            <div className="mt-7 grid max-w-xl gap-2.5 sm:grid-cols-2 lg:mx-0">
              {[
                { icon: Monitor, text: t('landing.badge.noScreen') },
                { icon: HardDrive, text: t('landing.badge.noUpload') },
                { icon: Radio, text: t('landing.badge.realTracks') },
                { icon: Lock, text: t('landing.badge.private') },
              ].map(({ icon: Icon, text }, index) => (
                <motion.div
                  key={text}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.25 + index * 0.06, duration: 0.4 }}
                  className="flex items-center justify-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.035] px-3 py-2.5 text-start text-[13px] font-medium text-slate-200 lg:justify-start"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500/35 to-sky-500/25 text-violet-100">
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  {text}
                </motion.div>
              ))}
            </div>

            <div className="mt-7 hidden items-center gap-3 text-xs text-slate-500 lg:flex">
              <ShieldCheck className="h-4 w-4 text-emerald-400/80" />
              {t('landing.footer')}
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 30, scale: 0.975 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.7, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
            className="relative"
          >
            <div className="pointer-events-none absolute -inset-6 -z-10 rounded-[2.5rem] bg-gradient-to-br from-violet-600/25 via-transparent to-sky-500/20 blur-2xl" />
            <div className="glass relative overflow-hidden rounded-[1.75rem] p-5 sm:p-7">
              <div className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-violet-300/70 to-transparent" />

              {inviteDetected ? (
                <div className="mb-5 flex items-center gap-3 rounded-2xl border border-violet-400/25 bg-violet-500/10 px-4 py-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/25 text-violet-100">
                    <KeyRound className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-violet-200/70">
                      {t('landing.join.tab')}
                    </div>
                    <div className="truncate text-sm font-semibold text-white">
                      {t('landing.invited', { code: preview ? previewInviteCode : prettyRoomCode(normalizeRoomCode(initialJoinCode)) })}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={fillInviteCode}
                    className="btn-icon ms-auto h-8 w-8"
                    aria-label={t('common.copy')}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}

              <div className="relative grid grid-cols-2 rounded-2xl border border-white/[0.07] bg-black/25 p-1.5">
                {(['create', 'join'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => {
                      setTab(value);
                      setError(null);
                    }}
                    data-testid={`tab-${value}`}
                    aria-pressed={tab === value}
                    className={`relative rounded-xl px-3 py-2.5 text-sm font-semibold transition ${
                      tab === value ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab === value ? (
                      <motion.span
                        layoutId="landing-tab-pill"
                        className="absolute inset-0 rounded-xl bg-gradient-to-r from-violet-600/85 to-blue-600/75 shadow-[0_10px_28px_-12px_rgba(124,58,237,0.95)]"
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      />
                    ) : null}
                    <span className="relative z-10">{t(`landing.${value}.tab`)}</span>
                  </button>
                ))}
              </div>

              <div ref={errorRef}>
                <AnimatePresence mode="wait">
                  {error ? (
                    <motion.div
                      key={error}
                      initial={{ opacity: 0, y: -6, height: 0 }}
                      animate={{ opacity: 1, y: 0, height: 'auto' }}
                      exit={{ opacity: 0, y: -6, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div
                        className="mt-4 flex items-start gap-2.5 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-relaxed text-rose-100"
                        role="alert"
                        data-testid="form-error"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                        <span>{error}</span>
                      </div>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>

              <AnimatePresence mode="wait" initial={false}>
                {tab === 'create' ? (
                  <motion.form
                    key="create"
                    initial={{ opacity: 0, x: 14 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -14 }}
                    transition={{ duration: 0.2 }}
                    onSubmit={handleCreate}
                    className="mt-5 space-y-4"
                    noValidate
                  >
                    <div>
                      <h2 className="text-xl font-bold tracking-tight text-white">{t('landing.create.title')}</h2>
                      <p className="mt-1 text-sm text-slate-400">{t('landing.create.subtitle')}</p>
                    </div>

                    <div>
                      <label className="label" htmlFor="create-name">
                        {t('form.name')}
                      </label>
                      <input
                        id="create-name"
                        className="input"
                        value={createName}
                        onChange={(event) => setCreateName(event.target.value)}
                        placeholder={t('form.namePlaceholder')}
                        maxLength={32}
                        autoComplete="nickname"
                        data-testid="create-name"
                      />
                    </div>

                    <div>
                      <label className="label" htmlFor="create-title">
                        {t('form.roomTitle')} <span className="font-medium normal-case tracking-normal text-slate-500">({t('common.optional')})</span>
                      </label>
                      <input
                        id="create-title"
                        className="input"
                        value={createTitle}
                        onChange={(event) => setCreateTitle(event.target.value)}
                        placeholder={t('form.roomTitlePlaceholder')}
                        maxLength={80}
                        data-testid="create-title"
                      />
                    </div>

                    <div>
                      <label className="label" htmlFor="create-password">
                        {t('form.password')} <span className="font-medium normal-case tracking-normal text-slate-500">({t('common.optional')})</span>
                      </label>
                      <div className="relative">
                        <input
                          id="create-password"
                          className="input pe-12"
                          type={showCreatePassword ? 'text' : 'password'}
                          value={createPassword}
                          onChange={(event) => setCreatePassword(event.target.value)}
                          placeholder={t('form.passwordPlaceholder')}
                          maxLength={64}
                          autoComplete="new-password"
                          data-testid="create-password"
                        />
                        <button
                          type="button"
                          className="absolute end-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white"
                          onClick={() => setShowCreatePassword((value) => !value)}
                          aria-label={showCreatePassword ? t('common.close') : t('common.copy')}
                          tabIndex={-1}
                        >
                          {showCreatePassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-slate-500">{t('form.passwordHint')}</p>
                    </div>

                    <button type="submit" className="btn btn-primary w-full py-3.5 text-[15px]" disabled={submitting !== null} data-testid="create-submit">
                      {submitting === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clapperboard className="h-4 w-4" />}
                      {submitting === 'create' ? t('landing.create.submitting') : t('landing.create.submit')}
                      {submitting === 'create' ? null : <ArrowRight className="h-4 w-4 rtl:rotate-180" />}
                    </button>
                  </motion.form>
                ) : (
                  <motion.form
                    key="join"
                    initial={{ opacity: 0, x: -14 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 14 }}
                    transition={{ duration: 0.2 }}
                    onSubmit={handleJoin}
                    className="mt-5 space-y-4"
                    noValidate
                  >
                    <div>
                      <h2 className="text-xl font-bold tracking-tight text-white">{t('landing.join.title')}</h2>
                      <p className="mt-1 text-sm text-slate-400">{t('landing.join.subtitle')}</p>
                    </div>

                    <div>
                      <label className="label" htmlFor="join-code">
                        {t('form.roomCode')}
                      </label>
                      <input
                        id="join-code"
                        className="input mono text-center text-xl font-bold uppercase tracking-[0.35em]"
                        value={joinCode}
                        onChange={(event) => {
                          setJoinCode(normalizeRoomCode(event.target.value));
                          setPreview(null);
                          setPreviewError(null);
                        }}
                        placeholder={t('form.roomCodePlaceholder')}
                        maxLength={7}
                        autoCapitalize="characters"
                        autoComplete="off"
                        spellCheck={false}
                        dir="ltr"
                        data-testid="join-code"
                      />
                      <div className="mt-2 min-h-[1.4rem] text-xs" data-testid="join-room-preview">
                        {joinCode.length === 6 ? (
                          previewLoading ? (
                            <span className="inline-flex items-center gap-1.5 text-slate-400">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              {t('landing.roomPreview.loading')}
                            </span>
                          ) : preview ? (
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-300">
                              <span className="font-semibold text-white">{preview.title}</span>
                              <span className="text-slate-500">·</span>
                              <span className="inline-flex items-center gap-1">
                                {preview.locked ? <Lock className="h-3 w-3 text-amber-300" /> : <KeyRound className="h-3 w-3 text-emerald-300" />}
                                {preview.locked ? t('landing.roomPreview.locked') : t('landing.roomPreview.open')}
                              </span>
                              <span className="text-slate-500">·</span>
                              <span className={preview.hostOnline ? 'text-emerald-300' : 'text-slate-400'}>
                                {preview.hostOnline ? t('landing.roomPreview.hostOnline') : t('landing.roomPreview.hostAway')}
                              </span>
                              <span className="text-slate-500">·</span>
                              <span className="text-slate-400">{t('landing.roomPreview.people', { count: preview.participantCount, max: preview.maxParticipants })}</span>
                            </span>
                          ) : previewError ? (
                            <span className="text-rose-300">{previewError}</span>
                          ) : (
                            <span className="text-slate-500">{t('form.codeHint')}</span>
                          )
                        ) : (
                          <span className="text-slate-500">{t('form.codeHint')}</span>
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="label" htmlFor="join-name">
                        {t('form.name')}
                      </label>
                      <input
                        id="join-name"
                        className="input"
                        value={joinName}
                        onChange={(event) => setJoinName(event.target.value)}
                        placeholder={t('form.namePlaceholder')}
                        maxLength={32}
                        autoComplete="nickname"
                        data-testid="join-name"
                      />
                    </div>

                    <div>
                      <label className="label" htmlFor="join-password">
                        {t('form.password')} <span className="font-medium normal-case tracking-normal text-slate-500">({t('common.optional')})</span>
                      </label>
                      <div className="relative">
                        <input
                          id="join-password"
                          className="input pe-12"
                          type={showJoinPassword ? 'text' : 'password'}
                          value={joinPassword}
                          onChange={(event) => setJoinPassword(event.target.value)}
                          placeholder={t('form.passwordJoinPlaceholder')}
                          maxLength={64}
                          autoComplete="off"
                          data-testid="join-password"
                        />
                        <button
                          type="button"
                          className="absolute end-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white"
                          onClick={() => setShowJoinPassword((value) => !value)}
                          aria-label={showJoinPassword ? t('common.close') : t('common.copy')}
                          tabIndex={-1}
                        >
                          {showJoinPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <button type="submit" className="btn btn-primary w-full py-3.5 text-[15px]" disabled={submitting !== null} data-testid="join-submit">
                      {submitting === 'join' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
                      {submitting === 'join' ? t('landing.join.submitting') : t('landing.join.submit')}
                      {submitting === 'join' ? null : <ArrowRight className="h-4 w-4 rtl:rotate-180" />}
                    </button>
                  </motion.form>
                )}
              </AnimatePresence>

              <div className="mt-6 flex items-center justify-center gap-2 border-t border-white/[0.07] pt-4 text-[11px] text-slate-500">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400/80" />
                {t('landing.footer')}
              </div>
            </div>
          </motion.div>
        </section>

        <section className="mt-20 lg:mt-28">
          <div className="mb-7 flex items-center gap-3">
            <span className="h-px flex-1 bg-gradient-to-r from-transparent to-white/15" />
            <h2 className="text-center text-sm font-bold uppercase tracking-[0.22em] text-slate-400">{t('landing.steps.title')}</h2>
            <span className="h-px flex-1 bg-gradient-to-l from-transparent to-white/15" />
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {[
              { n: '01', icon: Film, title: t('landing.steps.1.title'), desc: t('landing.steps.1.desc') },
              { n: '02', icon: Radio, title: t('landing.steps.2.title'), desc: t('landing.steps.2.desc') },
              { n: '03', icon: Gauge, title: t('landing.steps.3.title'), desc: t('landing.steps.3.desc') },
            ].map(({ n, icon: Icon, title, desc }, index) => (
              <motion.article
                key={n}
                initial={{ opacity: 0, y: 18 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: '-60px' }}
                transition={{ duration: 0.45, delay: index * 0.07 }}
                className="glass-soft group relative overflow-hidden rounded-2xl p-5 transition hover:border-violet-400/30 sm:p-6"
              >
                <div className="flex items-center justify-between">
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/30 to-sky-500/20 text-violet-100 ring-1 ring-white/10">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="mono text-xs font-bold tracking-widest text-white/20">{n}</span>
                </div>
                <h3 className="mt-5 text-base font-bold text-white">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">{desc}</p>
              </motion.article>
            ))}
          </div>
        </section>

        <section className="mt-6">
          <div className="relative overflow-hidden rounded-2xl border border-violet-400/20 bg-gradient-to-r from-violet-600/[0.14] via-white/[0.025] to-sky-500/[0.12] p-5 sm:p-6">
            <div className="dot-grid pointer-events-none absolute inset-0 opacity-20" />
            <div className="relative flex flex-col gap-4 sm:flex-row sm:items-start">
              <span className="glow-ring flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-sky-500 text-white">
                <PhoneCall className="h-5 w-5" />
              </span>
              <div>
                <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-violet-400/25 bg-violet-500/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-100">
                  {t('landing.badge.calls')}
                </div>
                <h3 className="text-base font-bold text-white">{t('landing.calls.title')}</h3>
                <p className="mt-1.5 max-w-4xl text-sm leading-relaxed text-slate-300/85">{t('landing.calls.text')}</p>
              </div>
              <span className="chip ms-auto hidden shrink-0 border-white/10 text-slate-300 sm:inline-flex">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
                P2P · voice first · camera optional
              </span>
            </div>
          </div>
        </section>

        <section className="mt-6">
          <div className="relative overflow-hidden rounded-2xl border border-amber-300/15 bg-gradient-to-r from-amber-400/[0.07] via-white/[0.025] to-violet-500/[0.07] p-5 sm:p-6">
            <div className="dot-grid pointer-events-none absolute inset-0 opacity-20" />
            <div className="relative flex flex-col gap-4 sm:flex-row sm:items-start">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-400/15 text-amber-200 ring-1 ring-amber-300/20">
                <Gauge className="h-5 w-5" />
              </span>
              <div>
                <h3 className="text-base font-bold text-white">{t('landing.bandwidth.title')}</h3>
                <p className="mt-1.5 max-w-4xl text-sm leading-relaxed text-slate-300/85">{t('landing.bandwidth.text')}</p>
              </div>
              <span className="chip ms-auto hidden shrink-0 border-white/10 text-slate-300 sm:inline-flex">
                <Wifi className="h-3.5 w-3.5" />
                WebRTC · STUN · TURN
              </span>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 border-t border-white/[0.06] bg-black/20">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-5 py-6 text-xs text-slate-500 sm:flex-row lg:px-8">
          <Brand size="sm" />
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <span className="inline-flex items-center gap-1.5">
              <Check className="h-3.5 w-3.5 text-emerald-400/80" />
              WebRTC media transport
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Check className="h-3.5 w-3.5 text-emerald-400/80" />
              {window.ayhamDesktop?.isDesktop ? t('landing.desktop.badge') : 'Browser + Windows desktop'}
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
