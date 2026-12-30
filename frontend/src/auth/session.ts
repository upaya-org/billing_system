import { api } from '../api/client';
import { PERMISSION_NAME } from './permissions';

export interface SessionUser {
  id: string;
  name: string;
  permissions: ReadonlySet<string>;
  /** Epoch ms when the credentials stop working, if known. */
  expiresAt: number | null;
  /** The server's idle window in ms (bff mode), so the browser signs out no later than the server. */
  idleMs: number | null;
}

// --- BFF (target design, docs/security.md 2.3) ------------------------------------------------
/**
 * apps/api/src/platform/auth/bff.controller.ts (docs/api/README.md):
 *   POST /auth/login {email, password}     -> {status: 'signedIn'} + session cookie | {status: 'mfaRequired', challenge, sentTo}
 *   POST /auth/mfa {challenge, code}       -> {status: 'signedIn'} + session cookie
 *   POST /auth/password/forgot {email}     -> 202 always
 *   POST /auth/password/set {token, password}
 *   GET  /bff/session -> 200 { user: { id, name }, permissions, csrfToken, expiresAt, idleExpiresAt } | 401
 *   POST /bff/logout  -> 200, session revoked
 * Any API call slides the server's idle timeout; GET /bff/session is the keep-alive.
 */
export type LoginResult = { status: 'signedIn' } | { status: 'mfaRequired'; challenge: string; sentTo: string };

export const signInApi = {
  login: (email: string, password: string) => api.post<LoginResult>('/auth/login', { body: { email, password } }),
  verifyCode: (challenge: string, code: string) => api.post<{ status: 'signedIn' }>('/auth/mfa', { body: { challenge, code } }),
  forgot: (email: string) => api.post<{ status: string }>('/auth/password/forgot', { body: { email } }),
  setPassword: (token: string, password: string) => api.post<{ status: string }>('/auth/password/set', { body: { token, password } }),
};

interface BffSession {
  user: { id: string; name: string };
  permissions: string[];
  csrfToken: string;
  expiresAt?: string | null;
  idleExpiresAt?: string | null;
}

export async function loadBffSession(signal?: AbortSignal): Promise<SessionUser> {
  const s = await api.get<BffSession>('/bff/session', { signal });
  api.setCsrfToken(s.csrfToken);
  return {
    id: s.user.id,
    name: s.user.name,
    permissions: new Set(s.permissions.filter((p) => PERMISSION_NAME.test(p))),
    expiresAt: s.expiresAt ? Date.parse(s.expiresAt) : null,
    idleMs: s.idleExpiresAt ? Math.max(Date.parse(s.idleExpiresAt) - Date.now(), 60_000) : null,
  };
}

/** Ends the app session. */
export async function bffLogout(): Promise<void> {
  try {
    await api.post('/bff/logout');
  } finally {
    api.setCsrfToken(null);
  }
}

// --- Development bearer token -------------------------------------------------------------------
/**
 * Development only. The API verifies HS256 tokens signed with AUTH_DEV_SHARED_SECRET when it
 * runs outside production. The token is kept in sessionStorage (this tab only, gone when the tab
 * closes) and never in localStorage. Production builds force bff mode (config/env.ts).
 */
const DEV_TOKEN_KEY = 'cfp.devToken';

interface Claims {
  sub?: string;
  name?: string;
  exp?: number;
  aud?: string | string[];
  realm_access?: { roles?: string[] };
}

/** Reads the payload for display and menu gating only; the API does the verification. */
export function decodeDevToken(token: string): SessionUser {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || !parts[1]) throw new Error('This is not a JWT (three dot-separated parts).');
  let claims: Claims;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1].length / 4) * 4, '='));
    claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0)))) as Claims;
  } catch {
    throw new Error('The token payload could not be read.');
  }
  if (!claims.sub) throw new Error('The token has no subject (sub).');
  const expiresAt = typeof claims.exp === 'number' ? claims.exp * 1000 : null;
  if (expiresAt !== null && expiresAt <= Date.now()) throw new Error('The token has expired.');

  // Same source as the API's development token check: realm_access.roles.
  const roles = claims.realm_access?.roles ?? [];
  return {
    id: claims.sub,
    name: claims.name ?? claims.sub,
    permissions: new Set(roles.filter((r) => PERMISSION_NAME.test(r))),
    expiresAt,
    idleMs: null,
  };
}

export const devTokenStore = {
  read: (): string | null => sessionStorage.getItem(DEV_TOKEN_KEY),
  write: (token: string) => sessionStorage.setItem(DEV_TOKEN_KEY, token.trim()),
  clear: () => sessionStorage.removeItem(DEV_TOKEN_KEY),
};
