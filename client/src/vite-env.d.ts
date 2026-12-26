/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SIGNALING_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  ayhamDesktop?: {
    isDesktop: true;
    platform: string;
    appVersion: string;
  };
}
