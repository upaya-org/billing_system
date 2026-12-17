import { useCallback, useState } from 'react';
import { ledgerApi } from '../../api/ledger';
import { Button } from '../../components/Button';
import { Alert, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { downloadCsv } from '../../lib/csv';
import { formatDate } from '../../lib/dates';
import { formatAmount, formatNonZero } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import { ReportToolbar, type ReportFilter } from './ReportParts';

/** Cash flow (FR-RE-6), direct method: money in and out of cash and bank accounts by voucher type. */
export default function CashFlowPage() {
  useDocumentTitle('Cash flow');
  const { scale } = useReference();
  const [query, setQuery] = useState<ReportFilter | null>(null);
  const { data, error, loading, reload } = useAsync(useCallback((s: AbortSignal) => ledgerApi.cashFlow(query!, s), [query]), query !== null);

  const exportCsv = () =>
    data &&
    downloadCsv(`cash-flow_${query!.from}_${query!.to}.csv`, ['Voucher type', 'Transfer', 'Inflow', 'Outflow', 'Net'], [
      ['Opening cash', '', '', '', data.openingCash],
      ...data.lines.map((l) => [l.name, l.transfer ? 'yes' : '', l.inflow, l.outflow, l.net]),
      ['Total', '', data.totalInflow, data.totalOutflow, data.netChange],
      ['Closing cash', '', '', '', data.closingCash],
    ]);

  return (
    <>
      <PageHeader
        title="Cash flow"
        actions={
          data && (
            <>
              <Button onClick={exportCsv}>Export CSV</Button>
              <Button onClick={() => window.print()}>Print</Button>
            </>
          )
        }
      >
        {query ? `${formatDate(query.from)} to ${formatDate(query.to)}` : 'Transfers between cash and bank accounts are shown apart; they net to zero.'}
      </PageHeader>
      <ReportToolbar onRun={setQuery} busy={loading} />
      {loading && <Spinner label="Running the cash flow…" />}
      <ErrorAlert error={error} onRetry={reload} />
      {data && !loading && (
        <>
          {!data.reconciles && <Alert tone="error">Opening cash plus the movement does not equal closing cash. Run the integrity check.</Alert>}
          <Table className="report">
            <thead>
              <tr>
                <th scope="col">Voucher type</th>
                <th scope="col" className="num">
                  In
                </th>
                <th scope="col" className="num">
                  Out
                </th>
                <th scope="col" className="num">
                  Net
                </th>
              </tr>
            </thead>
            <tbody>
              <tr className="row-subtotal">
                <td colSpan={3}>Opening cash and bank</td>
                <td className="num">{formatAmount(data.openingCash, scale)}</td>
              </tr>
              {data.lines.map((l) => (
                <tr key={`${l.voucherType}-${l.transfer}`}>
                  <td>
                    {l.name}
                    {l.transfer && <span className="muted small"> · transfer between cash and bank</span>}
                  </td>
                  <td className="num">{formatNonZero(l.inflow, scale)}</td>
                  <td className="num">{formatNonZero(l.outflow, scale)}</td>
                  <td className="num">{formatAmount(l.net, scale)}</td>
                </tr>
              ))}
              <tr className="row-subtotal">
                <td>Net change</td>
                <td className="num">{formatAmount(data.totalInflow, scale)}</td>
                <td className="num">{formatAmount(data.totalOutflow, scale)}</td>
                <td className="num">{formatAmount(data.netChange, scale)}</td>
              </tr>
            </tbody>
            <tfoot>
              <tr className="row-total">
                <td colSpan={3}>Closing cash and bank</td>
                <td className="num">{formatAmount(data.closingCash, scale)}</td>
              </tr>
            </tfoot>
          </Table>
        </>
      )}
    </>
  );
}
