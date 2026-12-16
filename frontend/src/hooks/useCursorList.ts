import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError } from '../api/errors';
import { isAbortError } from '../api/errors';
import type { Page } from '../api/types';
import { toApiError } from './useAsync';

export interface CursorList<T, P extends Page<T> = Page<T>> {
  items: T[];
  loading: boolean;
  error: ApiError | undefined;
  hasMore: boolean;
  /** The first page as returned, for endpoints that send more than items (e.g. opening balance). */
  firstPage: P | undefined;
  loadMore: () => void;
  reload: () => void;
}

/**
 * Keyset paging ("Load more") over a Page<T> endpoint. The fetcher must be stable
 * (useCallback); a new fetcher, i.e. new filters, starts again from the first page and
 * aborts whatever was loading. The DOM holds only the pages the user asked for.
 */
export function useCursorList<T, P extends Page<T> = Page<T>>(
  fetchPage: (cursor: string | undefined, signal: AbortSignal) => Promise<P>,
  enabled = true,
): CursorList<T, P> {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [firstPage, setFirstPage] = useState<P | undefined>(undefined);
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(
    (from: string | undefined) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setLoading(true);
      setError(undefined);
      fetchPage(from, controller.signal)
        .then((page) => {
          if (controller.signal.aborted) return;
          setItems((prev) => (from ? [...prev, ...page.items] : page.items));
          setCursor(page.nextCursor);
          if (!from) setFirstPage(page);
        })
        .catch((e: unknown) => {
          if (!controller.signal.aborted && !isAbortError(e)) setError(toApiError(e));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    },
    [fetchPage],
  );

  useEffect(() => {
    setItems([]);
    setCursor(null);
    setFirstPage(undefined);
    if (enabled) load(undefined);
    return () => controllerRef.current?.abort();
  }, [load, enabled]);

  const loadMore = useCallback(() => {
    if (cursor && !loading) load(cursor);
  }, [cursor, loading, load]);
  const reload = useCallback(() => load(undefined), [load]);

  return { items, loading, error, hasMore: cursor !== null, firstPage, loadMore, reload };
}
