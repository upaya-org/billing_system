import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import type { AccountStatement, StatementEntry, SubLedger } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { SubLedgerSelect } from '../../components/Pickers';
import { useAsync } from '../../hooks/useAsync';
import { useCursorList } from '../../hooks/useCursorList';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { formatDate, isIsoDate, startOfMonthIso, todayIso } from '../../lib/dates';
import { formatBalance, formatNonZero } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';

/** One account: its settings, balance today, and statement with running balance (FR-RE-1, drill-down FR-RE-3). */
export default function AccountDetailPage() {
  const { accountId = '' } = useParams();
  const { accountById, subLedgerTypeById, scale } = useReference();
  const { can } = useAuth();
  const account = accountById.get(accountId);
  useDocumentTitle(account ? `${account.code} ${account.name}` : 'Account');

  if (!account) {
    return (
      <div className="card">
        <h1>Account not found</h1>
        <p>
          It may not exist or you may not see it. <Link to="/accounts">Back to the chart of accounts</Link>.
        </p>
      </div>
    );
  }

  return (
    <>
      <PageHeader title={`${account.code} · ${account.name}`}>
        {account.nature}
        {account.subLedgerTypeId && ` · sub-ledger type ${subLedgerTypeById.get(account.subLedgerTypeId)?.name ?? ''}`}
        {!account.active && (
          <>
            {' '}
            <Badge tone="bad">Inactive</Badge>
          </>
        )}
      </PageHeader>
      {can(P.ReportsView) ? (
        <>
          <BalanceToday accountId={account.id} scale={scale} />
          <Statement accountId={account.id} subLedgerTypeId={account.subLedgerTypeId} scale={scale} />
        </>
      ) : (
        <p className="muted">Balances and the statement need the {P.ReportsView} permission.</p>
      )}
    </>
  );
}

function BalanceToday({ accountId, scale }: { accountId: string; scale: number }) {
  const loader = useCallback((s: AbortSignal) => ledgerApi.accountBalance(accountId, { asOf: todayIso() }, s), [accountId]);
  const { data, error, loading, reload } = useAsync(loader);
  return (
    <section className="tiles">
      <div className="card tile">
        <h2>Balance today</h2>
        {loading && <Spinner />}
        <ErrorAlert error={error} onRetry={reload} />
        {data && (
          <>
            <p className="tile-value">{formatBalance(data.balance, scale)}</p>
            <p className="muted small">
              Debits {formatNonZero(data.debit, scale) || '0'} · Credits {formatNonZero(data.credit, scale) || '0'}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function Statement({ accountId, subLedgerTypeId, scale }: { accountId: string; subLedgerTypeId: string | null; scale: number }) {
  const [from, setFrom] = useState(startOfMonthIso());
  const [to, setTo] = useState(todayIso());
  const [subLedger, setSubLedger] = useState<SubLedger | null>(null);
  const valid = isIsoDate(from) && isIsoDate(to) && to >= from;

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      ledgerApi.accountEntries(accountId, { from, to, subLedgerId: subLedger?.id, cursor, limit: 100 }, signal),
    [accountId, from, to, subLedger],
  );
  const list = useCursorList<StatementEntry, AccountStatement>(fetchPage, valid);

  return (
    <section className="card">
      <h2>Statement</h2>
      <div className="toolbar">
        <Field label="From">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To" error={valid ? undefined : 'Pick a valid range'}>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        {subLedgerTypeId && (
          <Field label="Sub-ledger">
            <SubLedgerSelect typeId={subLedgerTypeId} value={subLedger} onChange={setSubLedger} />
          </Field>
        )}
      </div>
      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.firstPage && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Voucher</th>
                <th scope="col">Narration</th>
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
              <tr className="row-subtotal">
                <td>{formatDate(from)}</td>
                <td colSpan={4}>Opening balance</td>
                <td className="num">{formatBalance(list.firstPage.openingBalance, scale)}</td>
              </tr>
              {list.items.map((e) => (
                <tr key={`${e.voucher.id}-${e.lineNo}`}>
                  <td>{formatDate(e.postingDate)}</td>
                  <td>
                    <Link to={`/journals/${e.voucher.id}`}>{e.voucher.number}</Link> <span className="muted small">{e.voucher.type}</span>
                  </td>
                  <td>{e.narration}</td>
                  <td className="num">{formatNonZero(e.debit, scale)}</td>
                  <td className="num">{formatNonZero(e.credit, scale)}</td>
                  <td className="num">{formatBalance(e.balance, scale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.firstPage && list.items.length === 0 && <EmptyState>No entries in this range.</EmptyState>}
      {list.loading && <Spinner />}
      {list.hasMore && !list.loading && (
        <button type="button" className="btn" onClick={list.loadMore}>
          Load more
        </button>
      )}
    </section>
  );
}
