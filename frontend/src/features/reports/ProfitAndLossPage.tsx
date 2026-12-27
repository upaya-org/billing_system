import { useCallback, useState } from 'react';
import { ledgerApi } from '../../api/ledger';
import { Button } from '../../components/Button';
import { EmptyState, ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { downloadCsv } from '../../lib/csv';
import { formatDate } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import { ReportToolbar, SectionRows, sectionCsv, type ReportFilter } from './ReportParts';

/** Profit and loss (FR-RE-4): income and expense movement for a range, by group and account. */
export default function ProfitAndLossPage() {
  useDocumentTitle('Profit and loss');
  const { scale } = useReference();
  const [query, setQuery] = useState<ReportFilter | null>(null);
  const { data, error, loading, reload } = useAsync(useCallback((s: AbortSignal) => ledgerApi.profitAndLoss(query!, s), [query]), query !== null);
  const empty = data && data.income.groups.length === 0 && data.expenses.groups.length === 0;

  const exportCsv = () =>
    data &&
    downloadCsv(`profit-and-loss_${query!.from}_${query!.to}.csv`, ['Section', 'Group', 'Code', 'Account', 'Amount'], [
      ...sectionCsv('Income', data.income),
      ...sectionCsv('Expenses', data.expenses),
      ['', '', '', 'Net profit', data.netProfit],
    ]);

  return (
    <>
      <PageHeader
        title="Profit and loss"
        actions={
          data && (
            <>
              <Button onClick={exportCsv}>Export CSV</Button>
              <Button onClick={() => window.print()}>Print</Button>
            </>
          )
        }
      >
        {query && `${formatDate(query.from)} to ${formatDate(query.to)}`}
      </PageHeader>
      <ReportToolbar onRun={setQuery} busy={loading} />
      {loading && <Loading label="Running the profit and loss…" />}
      <ErrorAlert error={error} onRetry={reload} />
      {data && !loading && empty && <EmptyState>No income or expense in this range.</EmptyState>}
      {data && !loading && !empty && (
        <Table className="report">
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col" className="num">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            <SectionRows title="Income" section={data.income} scale={scale} />
            <SectionRows title="Expenses" section={data.expenses} scale={scale} />
          </tbody>
          <tfoot>
            <tr className="row-total">
              <td>{data.netProfit.startsWith('-') ? 'Net loss' : 'Net profit'}</td>
              <td className="num">{formatAmount(data.netProfit, scale)}</td>
            </tr>
          </tfoot>
        </Table>
      )}
    </>
  );
}
