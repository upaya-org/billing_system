/**
 * Browser configuration, read once. Only VITE_* variables are exposed by Vite, and
 * nothing secret may be one of them.
 */
export type AuthMode = 'bff' | 'dev-token';

function readAuthMode(): AuthMode {
  const raw = import.meta.env.VITE_AUTH_MODE;
  // dev-token is refused in production builds, whatever the env says (security 2.3).
  if (import.meta.env.PROD) return 'bff';
  return raw === 'bff' ? 'bff' : 'dev-token';
}

function readIdleMinutes(): number {
  const n = Number(import.meta.env.VITE_IDLE_TIMEOUT_MINUTES);
  return Number.isFinite(n) && n >= 1 && n <= 240 ? n : 30;
}

export const env = {
  authMode: readAuthMode(),
  idleTimeoutMs: readIdleMinutes() * 60_000,
  /** API paths are same-origin; the dev server or load balancer routes them. */
  apiBase: '',
} as const;
