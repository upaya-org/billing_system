import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { isApiError } from '../api/errors';
import { env } from '../config/env';
import { P, type Permission } from './permissions';
import { bffLoginUrl, bffLogout, decodeDevToken, devTokenStore, loadBffSession, type SessionUser } from './session';

type AuthState =
  | { status: 'loading' }
  | { status: 'anonymous'; reason?: string }
  | { status: 'authenticated'; user: SessionUser }
  | { status: 'unavailable'; message: string };

interface AuthContextValue {
  state: AuthState;
  user: SessionUser | null;
  can: (permission: Permission) => boolean;
  /** dev-token mode: validates and stores the token. bff mode: redirects to the login. */
  signIn: (devToken?: string) => void;
  signOut: (reason?: string) => void;
  retry: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const NO_AUTH_STATE: AuthState = {
  status: 'authenticated',
  user: { id: 'dev-user', name: 'Dev User', permissions: new Set(Object.values(P)), expiresAt: null, idleMs: null },
};

function initialDevState(): AuthState {
  if (env.authMode === 'none') return NO_AUTH_STATE;
  const token = devTokenStore.read();
  if (!token) return { status: 'anonymous' };
  try {
    const user = decodeDevToken(token);
    api.setBearerToken(token);
    return { status: 'authenticated', user };
  } catch (e) {
    devTokenStore.clear();
    return { status: 'anonymous', reason: e instanceof Error ? e.message : undefined };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() => (env.authMode !== 'bff' ? initialDevState() : { status: 'loading' }));
  const [attempt, setAttempt] = useState(0);

  // bff mode: ask the server who we are.
  useEffect(() => {
    if (env.authMode !== 'bff') return;
    const controller = new AbortController();
    loadBffSession(controller.signal)
      .then((user) => setState({ status: 'authenticated', user }))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        if (isApiError(e) && e.status === 401) setState({ status: 'anonymous' });
        else setState({ status: 'unavailable', message: isApiError(e) ? e.userMessage : 'The sign-in service is not available.' });
      });
    return () => controller.abort();
  }, [attempt]);

  /** Forgets the session locally. Used when the server already says it is over (401, expiry). */
  const endSession = useCallback((reason?: string) => {
    api.setBearerToken(null);
    api.setCsrfToken(null);
    devTokenStore.clear();
    setState({ status: 'anonymous', reason });
  }, []);

  /** User-initiated (or idle) sign-out: also revokes the server session in bff mode. */
  const signOut = useCallback(
    (reason?: string) => {
      // Started before endSession, which clears the CSRF token this call sends. Then the browser goes to
      // Keycloak's sign-out page, so the Keycloak session ends too and the next sign-in asks for the password.
      if (env.authMode === 'bff') void bffLogout().then((url) => url && window.location.assign(url)).catch(() => undefined);
      endSession(reason);
    },
    [endSession],
  );

  // Any 401 from the API ends the session. Not signOut: calling /bff/logout here could 401 again.
  useEffect(() => {
    api.onUnauthorized(() => endSession('Your session has ended. Sign in again.'));
    return () => api.onUnauthorized(null);
  }, [endSession]);

  // Sign out when the credentials expire, instead of failing on the next click.
  const expiresAt = state.status === 'authenticated' ? state.user.expiresAt : null;
  useEffect(() => {
    if (expiresAt === null) return;
    const ms = expiresAt - Date.now();
    // setTimeout caps at ~24.8 days; longer tokens are checked on the next load.
    if (ms > 2_147_000_000) return;
    const t = setTimeout(() => endSession('Your session has expired. Sign in again.'), Math.max(ms, 0));
    return () => clearTimeout(t);
  }, [expiresAt, endSession]);

  const signIn = useCallback((devToken?: string) => {
    if (env.authMode === 'bff') {
      const here = window.location.pathname === '/login' ? '/' : window.location.pathname + window.location.search;
      window.location.assign(bffLoginUrl(here));
      return;
    }
    try {
      const token = (devToken ?? '').trim();
      const user = decodeDevToken(token);
      devTokenStore.write(token);
      api.setBearerToken(token);
      setState({ status: 'authenticated', user });
    } catch (e) {
      setState({ status: 'anonymous', reason: e instanceof Error ? e.message : 'The token is not valid.' });
    }
  }, []);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((a) => a + 1);
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const user = state.status === 'authenticated' ? state.user : null;
    return { state, user, can: (p) => user?.permissions.has(p) ?? false, signIn, signOut, retry };
  }, [state, signIn, signOut, retry]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Shorthand for permission checks in components. */
export function useCan(): (permission: Permission) => boolean {
  return useAuth().can;
}
