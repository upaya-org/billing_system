import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { API_CHANGED } from '../../api/client';
import { isApiError, type ApiError } from '../../api/errors';
import { setupApi, type SetupStatus } from '../../api/setup';
import { SetupContext, type SetupValue } from './context';

export type SetupLoad = 'loading' | 'ready' | 'unavailable' | 'error';

/**
 * Reads GET /v1/setup/status, and again after any change saved through the API, so the guide's
 * ticks follow the data. A user who can't read it (403) gets no guide and no lock in the menus;
 * the server still refuses billing documents until setup is complete.
 */
export function SetupProvider({ children }: { children: (load: SetupLoad, error: ApiError | undefined, justCompleted: boolean) => ReactNode }) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [load, setLoad] = useState<SetupLoad>('loading');
  const [error, setError] = useState<ApiError | undefined>();
  const [guideVisible, setGuideVisible] = useState(true);
  const [justCompleted, setJustCompleted] = useState(false);
  const wasIncomplete = useRef(false);

  const read = useCallback(async (signal?: AbortSignal) => {
    try {
      const s = await setupApi.status(signal);
      if (!s.complete) wasIncomplete.current = true;
      else if (wasIncomplete.current) setJustCompleted(true); // the final popup shows once, when setup finishes here
      setStatus(s);
      setLoad('ready');
    } catch (e) {
      if (signal?.aborted) return;
      if (isApiError(e) && (e.status === 403 || e.status === 404)) {
        setStatus(null);
        setLoad('unavailable');
      } else {
        setError(isApiError(e) ? e : undefined);
        setLoad((l) => (l === 'ready' ? l : 'error')); // a failed refresh keeps the last status
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void read(), 250); // one read for a burst of saves
    };
    window.addEventListener(API_CHANGED, changed);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener(API_CHANGED, changed);
    };
  }, [read]);

  const value = useMemo<SetupValue>(
    () => ({ status, refresh: () => void read(), locked: !!status && !status.complete, guideVisible, setGuideVisible }),
    [status, read, guideVisible],
  );
  return <SetupContext.Provider value={value}>{children(load, error, justCompleted)}</SetupContext.Provider>;
}
