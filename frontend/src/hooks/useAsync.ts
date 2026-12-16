import { useCallback, useEffect, useState } from 'react';
import { ApiError, isAbortError } from '../api/errors';

export interface AsyncState<T> {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  /** Runs the loader again (after a save, or a "Retry" click). */
  reload: () => void;
  /** Replace the data locally, e.g. with the record a PATCH returned. */
  setData: (next: T | ((prev: T | undefined) => T)) => void;
}

/**
 * Loads data for a screen. The loader must be stable (wrap it in useCallback); when it
 * changes, the previous request is aborted, so a slow old answer never overwrites a new
 * one, and nothing is set after unmount. Pass `enabled: false` to wait for inputs.
 */
export function useAsync<T>(loader: (signal: AbortSignal) => Promise<T>, enabled = true): AsyncState<T> {
  const [data, setDataState] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [loading, setLoading] = useState(enabled);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    loader(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setDataState(result);
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted || isAbortError(e)) return;
        setError(toApiError(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [loader, enabled, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const setData = useCallback((next: T | ((prev: T | undefined) => T)) => {
    setDataState((prev) => (typeof next === 'function' ? (next as (p: T | undefined) => T)(prev) : next));
  }, []);

  return { data, error, loading, reload, setData };
}

/** Anything thrown becomes an ApiError, so screens handle one error type. */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  return new ApiError({ status: 0, code: 'CLIENT_ERROR', message: e instanceof Error ? e.message : 'unexpected error' });
}
