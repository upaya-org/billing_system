import { useCallback, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import type { TrialBalanceQuery } from '../../api/types';
import { Field } from '../../components/Field';
import { EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { BranchSelect, SegmentSelect } from '../../components/Pickers';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { downloadCsv } from '../../lib/csv';
import { isIsoDate, startOfMonthIso, todayIso } from '../../lib/dates';
import { formatNonZero, formatAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';

/** Trial balance (FR-RE-2): opening, movement and closing per account, by branch or segment. */
export default function TrialBalancePage() {
  useDocumentTitle('Trial balance');
  const { scale } = useReference();
  const [draft, setDraft] = useState<TrialBalanceQuery>({ from: startOfMonthIso(), to: todayIso(), branchId: '', segmentId: '' });
  // The report runs on "Run", not on every keystroke.
  const [query, setQuery] = useState<TrialBalanceQuery | null>(null);
  const draftValid = isIsoDate(draft.from) && isIsoDate(draft.to) && draft.to >= draft.from;

  const loader = useCallback(
    (s: AbortSignal) => ledgerApi.trialBalance({ ...query!, branchId: query!.branchId || undefined, segmentId: query!.segmentId || undefined }, s),
    [query],
  );
  const { data, error, loading, reload } = useAsync(loader, query !== null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (draftValid) setQuery({ ...draft });
  };

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(
      `trial-balance_${data.from}_${data.to}.csv`,
      ['Code', 'Account', 'Nature', 'Opening Dr', 'Opening Cr', 'Period Dr', 'Period Cr', 'Closing Dr', 'Closing Cr'],
      [
        ...data.lines.map((l) => [l.account.code, l.account.name, l.account.nature, l.openingDebit, l.openingCredit, l.periodDebit, l.periodCredit, l.closingDebit, l.closingCredit]),
        ['', 'Total', '', data.totals.openingDebit, data.totals.openingCredit, data.totals.periodDebit, data.totals.periodCredit, data.totals.closingDebit, data.totals.closingCredit],
      ],
    );
  };

  return (
    <>
      <PageHeader
        title="Trial balance"
        actions={
          data && (
            <>
              <button type="button" className="btn" onClick={exportCsv}>
                Export CSV
              </button>
              <button type="button" className="btn" onClick={() => window.print()}>
                Print
              </button>
            </>
          )
        }
      />
      <form className="toolbar" onSubmit={submit}>
        <Field label="From">
          <input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        </Field>
        <Field label="To" error={draftValid ? undefined : 'Pick a valid range'}>
          <input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        </Field>
        <Field label="Branch">
          <BranchSelect value={draft.branchId ?? ''} onChange={(v) => setDraft({ ...draft, branchId: v })} placeholder="All branches" />
        </Field>
        <Field label="Segment">
          <SegmentSelect value={draft.segmentId ?? ''} onChange={(v) => setDraft({ ...draft, segmentId: v })} placeholder="All segments" />
        </Field>
        <button type="submit" className="btn btn-primary" disabled={!draftValid || loading}>
          Run
        </button>
      </form>

      {loading && <Spinner label="Running the trial balance…" />}
      <ErrorAlert error={error} onRetry={reload} />
      {data && !loading && (
        <>
          {!data.balanced && (
            <p className="alert alert-error" role="alert">
              The trial balance does not balance. This means the books are inconsistent: run the integrity check and contact support.
            </p>
          )}
          {data.lines.length === 0 ? (
            <EmptyState>No balances in this range.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="report">
                <thead>
                  <tr>
                    <th scope="col" rowSpan={2}>
                      Account
                    </th>
                    <th scope="colgroup" colSpan={2} className="num">
                      Opening
                    </th>
                    <th scope="colgroup" colSpan={2} className="num">
                      Movement
                    </th>
                    <th scope="colgroup" colSpan={2} className="num">
                      Closing
                    </th>
                  </tr>
                  <tr>
                    {['Opening', 'Movement', 'Closing'].flatMap((g) => [
                      <th key={`${g}-d`} scope="col" className="num">
                        Debit
                      </th>,
                      <th key={`${g}-c`} scope="col" className="num">
                        Credit
                      </th>,
                    ])}
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l) => (
                    <tr key={l.account.id}>
                      <td>
                        <Link to={`/accounts/${l.account.id}`}>
                          {l.account.code} · {l.account.name}
                        </Link>
                      </td>
                      <td className="num">{formatNonZero(l.openingDebit, scale)}</td>
                      <td className="num">{formatNonZero(l.openingCredit, scale)}</td>
                      <td className="num">{formatNonZero(l.periodDebit, scale)}</td>
                      <td className="num">{formatNonZero(l.periodCredit, scale)}</td>
                      <td className="num">{formatNonZero(l.closingDebit, scale)}</td>
                      <td className="num">{formatNonZero(l.closingCredit, scale)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="row-total">
                    <td>Total</td>
                    <td className="num">{formatAmount(data.totals.openingDebit, scale)}</td>
                    <td className="num">{formatAmount(data.totals.openingCredit, scale)}</td>
                    <td className="num">{formatAmount(data.totals.periodDebit, scale)}</td>
                    <td className="num">{formatAmount(data.totals.periodCredit, scale)}</td>
                    <td className="num">{formatAmount(data.totals.closingDebit, scale)}</td>
                    <td className="num">{formatAmount(data.totals.closingCredit, scale)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
