import type { ApiErrorShape, CreateRoomResponse, IceConfigData } from '../types';

export class ApiError extends Error {
  constructor(
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }
}

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: ApiErrorShape;
}

async function request<T>(
  baseUrl: string,
  path: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (error) {
    window.clearTimeout(timer);
    if ((error as Error).name === 'AbortError') throw new ApiError('NETWORK_TIMEOUT');
    throw new ApiError('NETWORK_ERROR');
  }
  window.clearTimeout(timer);

  let payload: ApiEnvelope<T> | null = null;
  try {
    payload = (await response.json()) as ApiEnvelope<T>;
  } catch {
    payload = null;
  }
  if (!response.ok || !payload || payload.ok === false) {
    const code = payload?.error?.code ?? (response.status === 429 ? 'RATE_LIMITED' : `HTTP_${response.status}`);
    throw new ApiError(code, payload?.error?.message);
  }
  return payload.data as T;
}

export interface CreateRoomInput {
  displayName: string;
  title?: string;
  password?: string;
}

export async function createRoom(baseUrl: string, input: CreateRoomInput): Promise<CreateRoomResponse> {
  return request<CreateRoomResponse>(baseUrl, '/api/rooms', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export interface RoomInfo {
  code: string;
  title: string;
  locked: boolean;
  hostOnline: boolean;
  participantCount: number;
  maxParticipants: number;
}

export async function getRoomInfo(baseUrl: string, code: string): Promise<RoomInfo> {
  return request<RoomInfo>(baseUrl, `/api/rooms/${encodeURIComponent(code)}`);
}

export async function getIceConfig(baseUrl: string): Promise<IceConfigData> {
  return request<IceConfigData>(baseUrl, '/api/ice', {}, 10_000);
}

export async function checkHealth(baseUrl: string): Promise<{ ok: boolean; version: string; rooms: number }> {
  return request(baseUrl, '/api/health', {}, 6_000);
}
