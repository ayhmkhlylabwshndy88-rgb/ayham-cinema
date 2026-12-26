'use strict';

/**
 * Minimal, sandbox-safe preload. It exposes only non-sensitive metadata so the
 * renderer can show "desktop app" hints and know which app version is running.
 * No Node.js APIs, no IPC callbacks and no capture APIs are exposed.
 */

const { contextBridge } = require('electron');

let appVersion = '1.0.0';
try {
  const arg = (process.argv || []).find((value) => typeof value === 'string' && value.startsWith('--ayham-version='));
  if (arg) appVersion = arg.slice('--ayham-version='.length) || appVersion;
} catch {
  // keep default version
}

contextBridge.exposeInMainWorld('ayhamDesktop', {
  isDesktop: true,
  platform: process.platform,
  appVersion,
});
