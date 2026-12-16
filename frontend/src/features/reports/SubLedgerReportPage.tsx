import { useCallback, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { Account, AsOfQuery } from '../../api/types';
import { Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { AccountSelect, BranchSelect, SegmentSelect } from '../../components/Pickers';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { downloadCsv } from '../../lib/csv';
import { isIsoDate, todayIso } from '../../lib/dates';
import { formatBalance, formatNonZero } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';

const hasSubLedgers = (a: Account) => a.subLedgerTypeId !== null;

/**
 * Sub-ledger report (PRD 3.5, FR-RE-1): pick an account with a sub-ledger type and see the
 * balance per customer, vendor, employee... e.g. WHT Payable by vendor. The total must equal
 * the account balance; `reconciles` says whether it does.
 */
export default function SubLedgerReportPage() {
  useDocumentTitle('Sub-ledger report');
  const { scale, accountById } = useReference();
  const [accountId, setAccountId] = useState('');
  const [draft, setDraft] = useState<AsOfQuery>({ asOf: todayIso(), branchId: '', segmentId: '' });
  const [query, setQuery] = useState<(AsOfQuery & { accountId: string }) | null>(null);
  const valid = Boolean(accountId) && isIsoDate(draft.asOf);

  const loader = useCallback(
    (s: AbortSignal) =>
      ledgerApi.subLedgerBalances(query!.accountId, { asOf: query!.asOf, branchId: query!.branchId || undefined, segmentId: query!.segmentId || undefined }, s),
    [query],
  );
  const { data, error, loading, reload } = useAsync(loader, query !== null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) setQuery({ ...draft, accountId });
  };
  const account = query ? accountById.get(query.accountId) : undefined;

  return (
    <>
      <PageHeader
        title="Sub-ledger report"
        actions={
          data && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                downloadCsv(
                  `sub-ledger_${account?.code ?? data.accountId}_${data.asOf}.csv`,
                  ['Code', 'Name', 'Debit', 'Credit', 'Balance'],
                  data.items.map((i) => [i.subLedger?.code ?? '', i.subLedger?.name ?? '(none)', i.debit, i.credit, i.balance]),
                )
              }
            >
              Export CSV
            </button>
          )
        }
      />
      <form className="toolbar" onSubmit={submit}>
        <Field label="Account">
          <AccountSelect value={accountId} onChange={setAccountId} filter={hasSubLedgers} placeholder="Account with sub-ledgers" />
        </Field>
        <Field label="As of">
          <input type="date" value={draft.asOf} onChange={(e) => setDraft({ ...draft, asOf: e.target.value })} />
        </Field>
        <Field label="Branch">
          <BranchSelect value={draft.branchId ?? ''} onChange={(v) => setDraft({ ...draft, branchId: v })} placeholder="All branches" />
        </Field>
        <Field label="Segment">
          <SegmentSelect value={draft.segmentId ?? ''} onChange={(v) => setDraft({ ...draft, segmentId: v })} placeholder="All segments" />
        </Field>
        <button type="submit" className="btn btn-primary" disabled={!valid || loading}>
          Run
        </button>
      </form>

      {loading && <Spinner />}
      <ErrorAlert error={error} onRetry={reload} />
      {data && !loading && (
        <>
          <p>
            Account balance <strong>{formatBalance(data.accountBalance, scale)}</strong> · sub-ledger total{' '}
            <strong>{formatBalance(data.total, scale)}</strong>{' '}
            {data.reconciles ? <Badge tone="good">Reconciles</Badge> : <Badge tone="bad">Does not reconcile</Badge>}
          </p>
          {data.items.length === 0 ? (
            <EmptyState>No balances as of this date.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Sub-ledger</th>
                    <th scope="col" className="num">
                      Debit
                    </th>
                    <th scope="col" className="num">
                      Credit
                    </th>
                    <th scope="col" className="num">
                      Balance
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((i) => (
                    <tr key={i.subLedger?.id ?? 'none'}>
                      <td>{i.subLedger ? `${i.subLedger.code ?? ''} · ${i.subLedger.name ?? ''}` : <span className="muted">No sub-ledger</span>}</td>
                      <td className="num">{formatNonZero(i.debit, scale)}</td>
                      <td className="num">{formatNonZero(i.credit, scale)}</td>
                      <td className="num">{formatBalance(i.balance, scale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
