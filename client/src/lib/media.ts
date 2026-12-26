import { CodedError, toCodedError } from './errors';

type VideoWithMozCapture = HTMLVideoElement & { mozCaptureStream?: () => MediaStream };

const DIRECT_VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'webm', 'ogv', 'ogg', 'mov']);
const PAGE_EXTENSIONS = new Set([
  'html',
  'htm',
  'xhtml',
  'php',
  'asp',
  'aspx',
  'jsp',
  'js',
  'css',
  'json',
  'xml',
  'txt',
  'jpg',
  'jpeg',
  'png',
  'gif',
  'svg',
  'webp',
  'pdf',
  'zip',
  'rar',
]);
const VIDEO_FILE_EXTENSIONS = new Set(['mp4', 'm4v', 'webm', 'ogv', 'ogg', 'mov', 'mkv']);

export function isCaptureStreamSupported(): boolean {
  if (typeof HTMLMediaElement === 'undefined') return false;
  const proto = HTMLMediaElement.prototype as unknown as Record<string, unknown>;
  return typeof proto.captureStream === 'function' || typeof proto.mozCaptureStream === 'function';
}

export function isWebRtcSupported(): boolean {
  return typeof RTCPeerConnection !== 'undefined' && typeof MediaStream !== 'undefined';
}

export function extensionOf(pathname: string): string {
  const match = /\.([a-zA-Z0-9]{1,8})$/.exec(pathname);
  return match ? match[1].toLowerCase() : '';
}

export function isLikelyVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  return VIDEO_FILE_EXTENSIONS.has(extensionOf(file.name));
}

export function validateDirectUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) throw new CodedError('INVALID_URL');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new CodedError('INVALID_URL', 'The value is not a valid absolute URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CodedError('UNSUPPORTED_URL_SCHEME', `Unsupported protocol: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new CodedError('INVALID_URL', 'Credentials embedded in the URL are not allowed.');
  }
  if (!url.hostname) throw new CodedError('INVALID_URL', 'Missing hostname.');
  return url;
}

/**
 * Lightweight check performed before attaching a direct URL to the <video> element.
 * Direct-file extensions skip the probe; extension-less endpoints are inspected with
 * a ranged CORS fetch so obvious web pages fail early with a precise message.
 */
export async function preflightDirectUrl(url: URL): Promise<void> {
  const ext = extensionOf(url.pathname);
  if (DIRECT_VIDEO_EXTENSIONS.has(ext)) return;
  if (PAGE_EXTENSIONS.has(ext)) {
    throw new CodedError('NOT_DIRECT_VIDEO', `Path ends with .${ext}, which is not a video container.`);
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Range: 'bytes=0-2047' },
      mode: 'cors',
      credentials: 'omit',
      redirect: 'follow',
      signal: controller.signal,
    });
  } catch (error) {
    window.clearTimeout(timer);
    if ((error as Error).name === 'AbortError') throw new CodedError('LOAD_TIMEOUT', 'URL preflight timed out after 8 seconds.');
    throw new CodedError('CORS_OR_BLOCKED_MEDIA', `CORS/network preflight failed: ${(error as Error).message}`);
  }
  window.clearTimeout(timer);

  if (!response.ok && response.status !== 206) {
    throw new CodedError(
      response.status === 401 || response.status === 403 ? 'CORS_BLOCKED_MEDIA' : 'SOURCE_LOAD_FAILED',
      `HTTP ${response.status} while probing the URL`,
    );
  }
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!contentType) return; // Let the browser try; some servers omit Content-Type.
  if (contentType.startsWith('video/') || contentType === 'application/octet-stream' || contentType === 'binary/octet-stream') return;
  throw new CodedError('NOT_DIRECT_VIDEO', `Server responded with Content-Type "${contentType}", not a video stream.`);
}

/** After a MEDIA_ERR_SRC_NOT_SUPPORTED failure, try to determine the most useful error code. */
export async function diagnoseDirectUrlFailure(url: URL): Promise<CodedError> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Range: 'bytes=0-2047' },
      mode: 'cors',
      credentials: 'omit',
      redirect: 'follow',
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (response.status === 401 || response.status === 403) {
      return new CodedError('CORS_BLOCKED_MEDIA', `HTTP ${response.status} — authentication or access restriction.`);
    }
    if (response.status === 404) {
      return new CodedError('SOURCE_LOAD_FAILED', 'HTTP 404 — the direct URL was not found.');
    }
    if (!response.ok && response.status !== 206) {
      return new CodedError('UNSUPPORTED_MEDIA_FORMAT', `HTTP ${response.status} · Content-Type: ${contentType || 'unknown'}`);
    }
    if (
      contentType.includes('text/html') ||
      contentType.includes('application/xhtml') ||
      contentType.includes('json') ||
      contentType.startsWith('text/') ||
      contentType.includes('xml')
    ) {
      return new CodedError('NOT_DIRECT_VIDEO', `The URL returned "${contentType}" content, which is a page or data, not a video.`);
    }
    if (contentType.startsWith('video/') || contentType.includes('octet-stream')) {
      return new CodedError('UNSUPPORTED_MEDIA_FORMAT', `Content-Type "${contentType}" was readable, but the browser could not decode/play it.`);
    }
    return new CodedError('NOT_DIRECT_VIDEO', `Unexpected Content-Type "${contentType || 'unknown'}".`);
  } catch (error) {
    window.clearTimeout(timer);
    if ((error as Error).name === 'AbortError') return new CodedError('LOAD_TIMEOUT', 'Diagnostic fetch timed out.');
    return new CodedError(
      'CORS_OR_BLOCKED_MEDIA',
      `The URL could not be fetched with CORS (${(error as Error).name}: ${(error as Error).message}), and the video element could not play it either.`,
    );
  }
}

export function mediaElementError(video: HTMLVideoElement): CodedError {
  const err = video.error;
  if (!err) return new CodedError('SOURCE_LOAD_FAILED', 'The media element reported an error without details.');
  switch (err.code) {
    case MediaError.MEDIA_ERR_ABORTED:
      return new CodedError('SOURCE_LOAD_FAILED', `MEDIA_ERR_ABORTED: ${err.message || 'loading aborted'}`);
    case MediaError.MEDIA_ERR_NETWORK:
      return new CodedError('NETWORK_MEDIA_ERROR', `MEDIA_ERR_NETWORK: ${err.message || 'network error'}`);
    case MediaError.MEDIA_ERR_DECODE:
      return new CodedError('DECODE_ERROR', `MEDIA_ERR_DECODE: ${err.message || 'decode error'}`);
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return new CodedError('UNSUPPORTED_FORMAT', `MEDIA_ERR_SRC_NOT_SUPPORTED: ${err.message || 'source not supported'}`);
    default:
      return new CodedError('MEDIA_ERROR_GENERIC', `MediaError code ${err.code}: ${err.message || ''}`);
  }
}

/** Resolves when metadata is ready; rejects with a CodedError. Must be called before setting video.src. */
export function waitForMetadata(video: HTMLVideoElement, timeoutMs = 25_000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      fn();
    };
    const onLoaded = () => finish(resolve);
    const onError = () => finish(() => reject(mediaElementError(video)));
    const timer = window.setTimeout(
      () => finish(() => reject(new CodedError('LOAD_TIMEOUT', `Metadata did not load within ${Math.round(timeoutMs / 1000)} seconds.`))),
      timeoutMs,
    );
    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('error', onError);
  });
}

export function captureMediaStream(video: HTMLVideoElement): MediaStream {
  const withMoz = video as VideoWithMozCapture;
  const capture = typeof video.captureStream === 'function' ? video.captureStream.bind(video) : withMoz.mozCaptureStream?.bind(video);
  if (!capture) {
    throw new CodedError('CAPTURE_UNSUPPORTED', 'HTMLMediaElement.captureStream() is unavailable in this browser.');
  }
  let stream: MediaStream;
  try {
    stream = capture();
  } catch (error) {
    const name = (error as Error).name;
    const detail = `${name}: ${(error as Error).message}`;
    if (name === 'SecurityError') {
      throw new CodedError('CORS_CAPTURE_BLOCKED', detail);
    }
    if (name === 'NotSupportedError') {
      throw new CodedError('CAPTURE_UNSUPPORTED', detail);
    }
    throw new CodedError('CAPTURE_FAILED', detail);
  }
  if (stream.getVideoTracks().length === 0) {
    throw new CodedError('CAPTURE_NO_VIDEO', 'captureStream() returned no video track.');
  }
  return stream;
}

export async function loadDirectUrlIntoVideo(video: HTMLVideoElement, rawUrl: string): Promise<CodedError | null> {
  try {
    const url = validateDirectUrl(rawUrl);
    await preflightDirectUrl(url);
  } catch (error) {
    return toCodedError(error, 'INVALID_URL');
  }
  return null;
}
