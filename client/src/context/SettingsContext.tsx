import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { getDefaultSignalingUrl, getStoredServerUrl, saveStoredServerUrl } from '../lib/config';

interface SettingsValue {
  signalingUrl: string;
  defaultSignalingUrl: string;
  settingsOpen: boolean;
  openSettings: () => void;
  closeSettings: () => void;
  setSignalingUrl: (raw: string | null) => string;
}

const SettingsContext = createContext<SettingsValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [signalingUrl, setSignalingUrlState] = useState<string>(() => getStoredServerUrl());
  const [settingsOpen, setSettingsOpen] = useState(false);

  const defaultSignalingUrl = useMemo(() => getDefaultSignalingUrl(), []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const setSignalingUrl = useCallback((raw: string | null) => {
    const next = saveStoredServerUrl(raw);
    setSignalingUrlState(next);
    return next;
  }, []);

  const value = useMemo<SettingsValue>(
    () => ({ signalingUrl, defaultSignalingUrl, settingsOpen, openSettings, closeSettings, setSignalingUrl }),
    [signalingUrl, defaultSignalingUrl, settingsOpen, openSettings, closeSettings, setSignalingUrl],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings must be used inside SettingsProvider');
  return value;
}
