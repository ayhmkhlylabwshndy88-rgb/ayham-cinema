import { useEffect, useMemo, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'join'; code: string }
  | { name: 'room'; code: string };

export function parseRoute(hash: string): Route {
  const clean = hash.replace(/^#/, '').replace(/^\/+/, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts[0] === 'join') {
    const code = (parts[1] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    return { name: 'join', code };
  }
  if (parts[0] === 'room') {
    const code = (parts[1] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    return { name: 'room', code };
  }
  return { name: 'home' };
}

export function navigate(path: string, options: { replace?: boolean } = {}): void {
  const target = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (window.location.hash === target) return;
  if (options.replace) {
    window.history.replaceState(null, '', target);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target;
  }
}

export function useRoute(): Route {
  const [hash, setHash] = useState<string>(() => window.location.hash);
  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    window.addEventListener('hashchange', sync);
    // A child effect can redirect (for example an unauthorized room URL sending the user to
    // the join page) before this listener is registered. Re-reading the hash on subscribe
    // guarantees such early navigations are never lost.
    sync();
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  return useMemo(() => parseRoute(hash), [hash]);
}

export function inviteLink(code: string): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#/join/${code}`;
}
