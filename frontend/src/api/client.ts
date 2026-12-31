import { env } from '../config/env';
import { ApiError } from './errors';
import type { ProblemBody } from './types';

type Primitive = string | number | boolean | null | undefined;
export type Query = Record<string, Primitive>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Required by the API on every POST that creates something. Reuse the same key when retrying. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

const TIMEOUT_MS = 30_000;

/**
 * The one place that talks HTTP. Same origin by default (the dev server or load balancer
 * routes /v1 to the API); with VITE_API_BASE the API is on another host, reached with CORS
 * and the session cookie sent along (credentials: include; API setting WEB_ORIGIN).
 *
 * Credentials:
 *  - bff mode: the HttpOnly session cookie, plus a CSRF token header on writes (security 2.3).
 *  - dev-token mode: a bearer token held by the AuthProvider. Development only.
 */
/** Fired on window after any successful change through /v1. */
export const API_CHANGED = 'api:changed';

export class ApiClient {
  private bearerToken: string | null = null;
  private csrfToken: string | null = null;
  private unauthorizedListener: (() => void) | null = null;

  setBearerToken(token: string | null): void {
    this.bearerToken = token;
  }

  setCsrfToken(token: string | null): void {
    this.csrfToken = token;
  }

  /** Called once per 401 so the auth layer can end the session. */
  onUnauthorized(listener: (() => void) | null): void {
    this.unauthorizedListener = listener;
  }

  get<T>(path: string, options?: Omit<RequestOptions, 'body' | 'idempotencyKey'>): Promise<T> {
    return this.request<T>('GET', path, options);
  }
  post<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('POST', path, options);
  }
  patch<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('PATCH', path, options);
  }
  put<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('PUT', path, options);
  }
  delete<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('DELETE', path, options);
  }

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const headers = new Headers({ Accept: 'application/json, application/problem+json' });
    headers.set('X-Correlation-Id', crypto.randomUUID());
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey);
    if (this.bearerToken) headers.set('Authorization', `Bearer ${this.bearerToken}`);
    if (method !== 'GET' && this.csrfToken) headers.set('X-CSRF-Token', this.csrfToken);

    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

    let response: Response;
    try {
      response = await fetch(env.apiBase + path + toQueryString(options.query), {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        credentials: env.apiBase ? 'include' : 'same-origin', // include: the session cookie lives on the API host
        cache: 'no-store',
        signal,
      });
    } catch (e) {
      // The caller cancelled (unmount, new search): let it through untouched so hooks can ignore it.
      if (options.signal?.aborted) throw e;
      if (timeout.aborted) throw new ApiError({ status: 0, code: 'TIMEOUT', message: 'request timed out' });
      throw new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'network error' });
    }

    if (response.status === 204) return undefined as T;
    let text: string;
    try {
      text = await response.text();
    } catch (e) {
      if (options.signal?.aborted) throw e;
      throw new ApiError({ status: 0, code: timeout.aborted ? 'TIMEOUT' : 'NETWORK_ERROR', message: 'the response was cut off' });
    }
    let payload: unknown = null;
    let json = true;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      json = false; // HTML or plain text; an error status still becomes an ApiError below
    }

    if (!response.ok) {
      const error = new ApiError(toProblem(response, payload));
      // A wrong password at /auth/login is not the end of a session.
      if (error.status === 401 && !path.startsWith('/auth/')) this.unauthorizedListener?.();
      throw error;
    }
    // A 200 that is not JSON is the web page served for an API path (proxy or CDN routing).
    if (!json) throw new ApiError({ status: response.status, code: 'BAD_RESPONSE', message: `${path} did not return JSON; check that the API is routed` });
    // Saved data may finish a setup step: the setup guide listens and re-reads its status.
    if (method !== 'GET' && path.startsWith('/v1/')) window.dispatchEvent(new Event(API_CHANGED));
    return (text ? payload : undefined) as T; // empty 200: like 204
  }
}

function toQueryString(query: Query | undefined): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

function toProblem(response: Response, payload: unknown): ProblemBody {
  if (payload && typeof payload === 'object' && typeof (payload as ProblemBody).code === 'string') {
    const p = payload as ProblemBody;
    return { status: response.status, code: p.code, message: p.message ?? response.statusText, details: p.details, correlationId: p.correlationId ?? null };
  }
  // A proxy or gateway error page, not the API.
  return { status: response.status, code: response.status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR', message: response.statusText || 'request failed' };
}

/** The app's single client. */
export const api = new ApiClient();
