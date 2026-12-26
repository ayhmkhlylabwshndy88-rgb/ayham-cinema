export type Language = 'en' | 'ar';

const LANG_KEY = 'ayham.lang';
const SERVER_KEY = 'ayham.signalingUrl';
export const LOCAL_SIGNALING_FALLBACK = 'http://localhost:3001';

export function getSavedLanguage(): Language {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'ar' || saved === 'en') return saved;
  } catch {
    // storage unavailable
  }
  if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ar')) return 'ar';
  return 'en';
}

export function saveLanguage(lang: Language): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // ignore
  }
}

/**
 * Normalizes a user-entered signaling server address.
 * Returns null when the value cannot be used as an http(s) origin.
 */
export function normalizeServerUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (value.startsWith('ws://')) value = `http://${value.slice(5)}`;
  else if (value.startsWith('wss://')) value = `https://${value.slice(6)}`;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function getDefaultSignalingUrl(): string {
  const envUrl = import.meta.env.VITE_SIGNALING_URL;
  if (envUrl) {
    const normalized = normalizeServerUrl(envUrl);
    if (normalized) return normalized;
  }
  if (typeof window !== 'undefined') {
    const { protocol, origin } = window.location;
    if (protocol === 'http:' || protocol === 'https:') {
      // In a browser the app talks to the server that delivered it (or the Vite proxy in dev).
      return origin;
    }
  }
  // Packaged Electron app (app://ayham-cinema) connects to a local signaling server by default.
  return LOCAL_SIGNALING_FALLBACK;
}

export function getStoredServerUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_KEY);
    if (saved) {
      const normalized = normalizeServerUrl(saved);
      if (normalized) return normalized;
    }
  } catch {
    // ignore
  }
  return getDefaultSignalingUrl();
}

export function saveStoredServerUrl(url: string | null): string {
  const next = url && url.trim() ? normalizeServerUrl(url) : getDefaultSignalingUrl();
  if (!next) return getStoredServerUrl();
  try {
    if (next === getDefaultSignalingUrl()) localStorage.removeItem(SERVER_KEY);
    else localStorage.setItem(SERVER_KEY, next);
  } catch {
    // ignore
  }
  return next;
}

export function isDesktopApp(): boolean {
  return Boolean(typeof window !== 'undefined' && window.ayhamDesktop?.isDesktop);
}

/** Signaling URLs: plain http(s) origins, also accepted over ws(s) by Socket.IO. */
export function serverHostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
