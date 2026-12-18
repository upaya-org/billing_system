import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { isApiError, type ApiError } from '../../api/errors';
import { ledgerApi } from '../../api/ledger';
import type { Account, AccountGroup, Book, Branch, ReferenceData, Segment, SubLedgerType } from '../../api/types';
import { toApiError } from '../../hooks/useAsync';
import { setAmountCurrency } from '../../lib/money';

/**
 * Masters nearly every ledger screen needs: the book (currency, precision), branches,
 * segments, dimensions, account groups, accounts and sub-ledger types. Loaded once after
 * sign-in and shared, so pickers and labels never refetch. Screens that change a master
 * call `refresh()` afterwards. Sub-ledgers are not here: there can be thousands
 * (one per customer), so they are searched on demand.
 */
type Status = 'loading' | 'ready' | 'needs-setup' | 'error';

interface ReferenceValue {
  status: Status;
  error: ApiError | undefined;
  book: Book | null;
  reference: ReferenceData;
  groups: AccountGroup[];
  accounts: Account[];
  subLedgerTypes: SubLedgerType[];
  accountById: ReadonlyMap<string, Account>;
  branchById: ReadonlyMap<string, Branch>;
  segmentById: ReadonlyMap<string, Segment>;
  subLedgerTypeById: ReadonlyMap<string, SubLedgerType>;
  /** Money scale for display; 2 until the book is loaded. */
  scale: number;
  refresh: () => void;
}

const EMPTY_REFERENCE: ReferenceData = { segments: [], branches: [], dimensions: [] };
const ReferenceContext = createContext<ReferenceValue | null>(null);

interface Loaded {
  book: Book | null;
  reference: ReferenceData;
  groups: AccountGroup[];
  accounts: Account[];
  subLedgerTypes: SubLedgerType[];
}

export function ReferenceProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [loaded, setLoaded] = useState<Loaded>({ book: null, reference: EMPTY_REFERENCE, groups: [], accounts: [], subLedgerTypes: [] });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      let book: Book;
      try {
        book = await ledgerApi.getBook(signal);
      } catch (e) {
        // 404 means "run setup first" (setup.service.ts getBook).
        if (isApiError(e) && e.status === 404) {
          if (!signal.aborted) setStatus('needs-setup');
          return;
        }
        throw e;
      }
      const [reference, groups, accounts, subLedgerTypes] = await Promise.all([
        ledgerApi.getReference(signal),
        ledgerApi.listGroups(signal),
        ledgerApi.listAccounts({}, signal),
        ledgerApi.listSubLedgerTypes(signal),
      ]);
      if (signal.aborted) return;
      setAmountCurrency(book.baseCurrency);
      setLoaded({ book, reference, groups, accounts, subLedgerTypes });
      setError(undefined);
      setStatus('ready');
    })().catch((e: unknown) => {
      if (signal.aborted) return;
      setError(toApiError(e));
      setStatus('error');
    });
    return () => controller.abort();
  }, [tick]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  const value = useMemo<ReferenceValue>(() => {
    const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));
    return {
      status,
      error,
      ...loaded,
      accountById: byId(loaded.accounts),
      branchById: byId(loaded.reference.branches),
      segmentById: byId(loaded.reference.segments),
      subLedgerTypeById: byId(loaded.subLedgerTypes),
      scale: loaded.book?.moneyScale ?? 2,
      refresh,
    };
  }, [status, error, loaded, refresh]);

  return <ReferenceContext.Provider value={value}>{children}</ReferenceContext.Provider>;
}

export function useReference(): ReferenceValue {
  const ctx = useContext(ReferenceContext);
  if (!ctx) throw new Error('useReference must be used inside <ReferenceProvider>');
  return ctx;
}

/** "CODE · Name" label for an id, or the raw id when unknown (e.g. inactive or not yet loaded). */
export function useLabels() {
  const { accountById, branchById, segmentById } = useReference();
  return useMemo(
    () => ({
      account: (id: string | null | undefined) => (id ? labelOf(accountById.get(id)) ?? id : ''),
      branch: (id: string | null | undefined) => (id ? labelOf(branchById.get(id)) ?? id : ''),
      segment: (id: string | null | undefined) => (id ? labelOf(segmentById.get(id)) ?? id : ''),
    }),
    [accountById, branchById, segmentById],
  );
}

const labelOf = (x: { code: string; name: string } | undefined) => (x ? `${x.code} · ${x.name}` : undefined);
