/**
 * Browser configuration, read once. Only VITE_* variables are exposed by Vite, and
 * nothing secret may be one of them.
 */
export type AuthMode = 'bff' | 'dev-token' | 'none';

function readAuthMode(): AuthMode {
  // const raw = import.meta.env.VITE_AUTH_MODE;
  // dev-token is refused in production builds, whatever the env says (security 2.3).
  // if (import.meta.env.PROD) return 'bff';
  // none: no sign-in, a local user with every permission. Needs AUTH_DISABLED=true on the API.
  // if (raw === 'none') return 'none';
  return 'none'
  // return raw === 'bff' ? 'bff' : 'dev-token';
}

function readIdleMinutes(): number {
  const n = Number(import.meta.env.VITE_IDLE_TIMEOUT_MINUTES);
  return Number.isFinite(n) && n >= 1 && n <= 240 ? n : 30;
}

export const env = {
  authMode: readAuthMode(),
  idleTimeoutMs: readIdleMinutes() * 60_000,
  /**
   * Where /v1, /bff and /health live. Empty: same origin (the dev server or load balancer routes them).
   * Set VITE_API_BASE at build time when the API is on another host, e.g. https://qa-api.upaya.com.np/app/ubs.
   */
  apiBase: (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, ''),
  /**
   * Journal templates (FR-JV-1) are hidden from the UI for now. The page, API client and
   * backend stay; set true to bring back the menu entry, route and journal form controls.
   */
  journalTemplates: false,
} as const;
