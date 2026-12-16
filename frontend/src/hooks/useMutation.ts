import { useCallback, useRef, useState } from 'react';
import type { ApiError } from '../api/errors';
import { toApiError } from './useAsync';

export interface Mutation<I, R> {
  /** Resolves with the result, or with undefined when it failed (the error is in `error`). */
  run: (input: I) => Promise<R | undefined>;
  pending: boolean;
  error: ApiError | undefined;
  reset: () => void;
}

/**
 * A write with safe retries. One Idempotency-Key lives for the whole form: a retry after a
 * timeout or network error re-sends the same key, so the server replays the stored result
 * instead of posting twice (docs/api: Idempotency-Key). The key changes only after a success.
 * A second click while a request is in flight is ignored.
 */
export function useMutation<I, R>(action: (input: I, idempotencyKey: string) => Promise<R>): Mutation<I, R> {
  const keyRef = useRef<string>(crypto.randomUUID());
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | undefined>(undefined);

  const run = useCallback(
    async (input: I) => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setPending(true);
      setError(undefined);
      try {
        const result = await action(input, keyRef.current);
        keyRef.current = crypto.randomUUID();
        return result;
      } catch (e) {
        setError(toApiError(e));
        return undefined;
      } finally {
        inFlight.current = false;
        setPending(false);
      }
    },
    [action],
  );

  const reset = useCallback(() => {
    setError(undefined);
    keyRef.current = crypto.randomUUID();
  }, []);

  return { run, pending, error, reset };
}
