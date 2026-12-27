import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import { Button } from '../../components/Button';
import { EmptyState, ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { downloadCsv } from '../../lib/csv';
import { formatDate } from '../../lib/dates';
import { formatAmount, formatBalance } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import { ReportToolbar, type ReportFilter } from './ReportParts';

/**
 * Cash book or bank book (FR-RE-7): opening, receipts, payments and closing per cash (or
 * bank) account. The entries with a running balance are on the account's page.
 */
export default function CashBookPage({ kind }: { kind: 'cash' | 'bank' }) {
  const title = kind === 'cash' ? 'Cash book' : 'Bank book';
  useDocumentTitle(title);
  const { scale } = useReference();
  const [query, setQuery] = useState<ReportFilter | null>(null);
  const { data, error, loading, reload } = useAsync(useCallback((s: AbortSignal) => ledgerApi.book(kind, query!, s), [kind, query]), query !== null);

  const exportCsv = () =>
    data &&
    downloadCsv(`${kind}-book_${query!.from}_${query!.to}.csv`, ['Code', 'Account', 'Opening', 'Receipts', 'Payments', 'Closing'], [
      ...data.items.map((r) => [r.account.code, r.account.name, r.opening, r.receipts, r.payments, r.closing]),
      ['', 'Total', data.totals.opening, data.totals.receipts, data.totals.payments, data.totals.closing],
    ]);

  return (
    <>
      <PageHeader
        title={title}
        actions={
          data && (
            <>
              <Button onClick={exportCsv}>Export CSV</Button>
              <Button onClick={() => window.print()}>Print</Button>
            </>
          )
        }
      >
        {query ? `${formatDate(query.from)} to ${formatDate(query.to)}` : 'Open an account for its entries with a running balance.'}
      </PageHeader>
      <ReportToolbar onRun={setQuery} busy={loading} />
      {loading && <Loading />}
      <ErrorAlert error={error} onRetry={reload} />
      {data && !loading && data.items.length === 0 && <EmptyState>No {kind} accounts in the chart of accounts.</EmptyState>}
      {data && !loading && data.items.length > 0 && (
        <Table className="report">
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col" className="num">
                Opening
              </th>
              <th scope="col" className="num">
                Receipts
              </th>
              <th scope="col" className="num">
                Payments
              </th>
              <th scope="col" className="num">
                Closing
              </th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((r) => (
              <tr key={r.account.id}>
                <td>
                  <Link to={`/accounts/${r.account.id}`}>
                    {r.account.code} · {r.account.name}
                  </Link>
                </td>
                <td className="num">{formatBalance(r.opening, scale)}</td>
                <td className="num">{formatAmount(r.receipts, scale)}</td>
                <td className="num">{formatAmount(r.payments, scale)}</td>
                <td className="num">{formatBalance(r.closing, scale)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="row-total">
              <td>Total</td>
              <td className="num">{formatBalance(data.totals.opening, scale)}</td>
              <td className="num">{formatAmount(data.totals.receipts, scale)}</td>
              <td className="num">{formatAmount(data.totals.payments, scale)}</td>
              <td className="num">{formatBalance(data.totals.closing, scale)}</td>
            </tr>
          </tfoot>
        </Table>
      )}
    </>
  );
}
