import { useCallback, useMemo, useState } from 'react';
import { ledgerApi } from '../api/ledger';
import type { Account, SubLedger } from '../api/types';
import { useReference } from '../features/reference/ReferenceProvider';
import { useAsync } from '../hooks/useAsync';
import { useDebouncedValue } from '../hooks/useDebouncedValue';

/**
 * Native <select> pickers over the shared reference data: keyboard type-ahead and
 * screen-reader support for free. Inactive records are left out of new choices but
 * still shown when already selected.
 */
interface SelectProps {
  value: string;
  onChange: (id: string) => void;
  /** Label for the empty option; omit to force a choice. */
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  'aria-label'?: string;
}

export function BranchSelect({ value, onChange, placeholder, ...rest }: SelectProps) {
  const { reference } = useReference();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{placeholder ?? 'Select a branch'}</option>
      {reference.branches
        .filter((b) => b.active || b.id === value)
        .map((b) => (
          <option key={b.id} value={b.id}>
            {b.code} · {b.name}
          </option>
        ))}
    </select>
  );
}

export function SegmentSelect({ value, onChange, placeholder, ...rest }: SelectProps) {
  const { reference } = useReference();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{placeholder ?? 'Select a business segment'}</option>
      {reference.segments
        .filter((s) => s.active || s.id === value)
        .map((s) => (
          <option key={s.id} value={s.id}>
            {s.code} · {s.name} ({s.path})
          </option>
        ))}
    </select>
  );
}

interface AccountSelectProps extends SelectProps {
  /** Only accounts this returns true for are offered (e.g. manual posting allowed). */
  filter?: (a: Account) => boolean;
}

export function AccountSelect({ value, onChange, placeholder, filter, ...rest }: AccountSelectProps) {
  const { accounts } = useReference();
  const options = useMemo(
    () => accounts.filter((a) => a.id === value || (a.active && (!filter || filter(a)))),
    [accounts, filter, value],
  );
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{placeholder ?? 'Select an account'}</option>
      {options.map((a) => (
        <option key={a.id} value={a.id}>
          {a.code} · {a.name}
        </option>
      ))}
    </select>
  );
}

interface SubLedgerSelectProps {
  typeId: string;
  value: SubLedger | null;
  onChange: (subLedger: SubLedger | null) => void;
  disabled?: boolean;
  'aria-label'?: string;
}

/**
 * Sub-ledgers can number in the thousands (one per customer), so they are searched on the
 * server, 50 at a time, instead of being loaded up front.
 */
export function SubLedgerSelect({ typeId, value, onChange, disabled, ...rest }: SubLedgerSelectProps) {
  const [search, setSearch] = useState('');
  const q = useDebouncedValue(search.trim(), 300);
  const loader = useCallback(
    (signal: AbortSignal) => ledgerApi.listSubLedgers({ typeId, active: true, q: q || undefined, limit: 50 }, signal),
    [typeId, q],
  );
  const { data, loading, error } = useAsync(loader, !disabled && Boolean(typeId));
  const items = useMemo(() => {
    const list = data?.items ?? [];
    return value && !list.some((s) => s.id === value.id) ? [value, ...list] : list;
  }, [data, value]);

  return (
    <div className="sub-ledger-select">
      <input
        type="search"
        placeholder="Search sub-ledger"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        disabled={disabled}
        aria-label={`${rest['aria-label'] ?? 'Sub-ledger'} search`}
      />
      <select
        value={value?.id ?? ''}
        disabled={disabled}
        aria-label={rest['aria-label'] ?? 'Sub-ledger'}
        aria-busy={loading}
        onChange={(e) => onChange(items.find((s) => s.id === e.target.value) ?? null)}
      >
        <option value="">{loading ? 'Searching…' : error ? 'Could not load' : 'Select'}</option>
        {items.map((s) => (
          <option key={s.id} value={s.id}>
            {s.code} · {s.name}
          </option>
        ))}
      </select>
    </div>
  );
}
