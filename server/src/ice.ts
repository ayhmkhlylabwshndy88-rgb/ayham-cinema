import { createHmac } from 'node:crypto';
import { config } from './config.js';

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export function turnConfigured(): boolean {
  if (config.turnUrls.length === 0) return false;
  return Boolean(config.turnSecret) || Boolean(config.turnUsername && config.turnCredential);
}

/**
 * Builds the ICE server list at request time.
 *
 * - STUN URLs come from STUN_URLS (public defaults).
 * - TURN credentials are never bundled into the frontend. They are either:
 *   a) ephemeral coturn REST credentials derived from TURN_SECRET (recommended), or
 *   b) values read from server-side environment variables at runtime.
 * The TURN secret itself is never sent to clients.
 */
export function buildIceServers(now = Date.now()): { iceServers: IceServer[]; ttlSeconds: number; turnEnabled: boolean } {
  const iceServers: IceServer[] = [];

  if (config.stunUrls.length > 0) {
    iceServers.push({ urls: config.stunUrls });
  }

  let ttlSeconds = 0;
  if (turnConfigured()) {
    if (config.turnSecret) {
      ttlSeconds = config.turnTtlSeconds;
      const username = `${Math.floor(now / 1000) + ttlSeconds}:ayham-cinema`;
      const credential = createHmac('sha1', config.turnSecret).update(username).digest('base64');
      iceServers.push({ urls: config.turnUrls, username, credential });
    } else {
      ttlSeconds = config.turnTtlSeconds;
      iceServers.push({
        urls: config.turnUrls,
        username: config.turnUsername,
        credential: config.turnCredential,
      });
    }
  }

  return { iceServers, ttlSeconds, turnEnabled: turnConfigured() };
}

/** Public, non-secret summary for diagnostics. */
export function describeIce(): { stunCount: number; turnEnabled: boolean; turnHosts: string[] } {
  const turnHosts = config.turnUrls.map((url) => {
    try {
      const normalized = url.replace(/^turns?:/, 'turn:').replace(/^turns\?:/, 'turn:');
      const parsed = new URL(normalized);
      return parsed.host;
    } catch {
      return url;
    }
  });
  return { stunCount: config.stunUrls.length, turnEnabled: turnConfigured(), turnHosts };
}
