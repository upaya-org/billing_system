import { useCallback, useState } from 'react';
import { ledgerApi } from '../../api/ledger';
import { Button } from '../../components/Button';
import { Alert, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { downloadCsv } from '../../lib/csv';
import { formatDate } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import { ReportToolbar, SectionRows, sectionCsv, type ReportFilter } from './ReportParts';

/**
 * Balance sheet (FR-RE-5) as of a date. Income and expense not yet closed to retained
 * earnings show as one equity line, so it balances before the year-end close.
 */
export default function BalanceSheetPage() {
  useDocumentTitle('Balance sheet');
  const { scale } = useReference();
  const [query, setQuery] = useState<ReportFilter | null>(null);
  const loader = useCallback(
    (s: AbortSignal) => ledgerApi.balanceSheet({ asOf: query!.to, branchId: query!.branchId, segmentId: query!.segmentId }, s),
    [query],
  );
  const { data, error, loading, reload } = useAsync(loader, query !== null);
  const unclosed = data ? { label: 'Profit and loss not yet closed', amount: data.equity.unclosedProfitAndLoss } : undefined;

  const exportCsv = () =>
    data &&
    downloadCsv(`balance-sheet_${query!.to}.csv`, ['Section', 'Group', 'Code', 'Account', 'Amount'], [
      ...sectionCsv('Assets', data.assets),
      ...sectionCsv('Liabilities', data.liabilities),
      ...sectionCsv('Equity', data.equity),
      ['Equity', '', '', unclosed!.label, unclosed!.amount],
      ['', '', '', 'Total liabilities and equity', data.totalLiabilitiesAndEquity],
    ]);

  return (
    <>
      <PageHeader
        title="Balance sheet"
        actions={
          data && (
            <>
              <Button onClick={exportCsv}>Export CSV</Button>
              <Button onClick={() => window.print()}>Print</Button>
            </>
          )
        }
      >
        {query && `As of ${formatDate(query.to)}`}
      </PageHeader>
      <ReportToolbar asOf onRun={setQuery} busy={loading} />
      {loading && <Spinner label="Running the balance sheet…" />}
      <ErrorAlert error={error} onRetry={reload} />
      {data && !loading && (
        <>
          {!data.balanced && (
            <Alert tone="error">The balance sheet does not balance. The books are inconsistent: run the integrity check and contact support.</Alert>
          )}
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
              <SectionRows title="Assets" section={data.assets} scale={scale} />
              <SectionRows title="Liabilities" section={data.liabilities} scale={scale} />
              <SectionRows title="Equity" section={data.equity} scale={scale} extra={unclosed} />
            </tbody>
            <tfoot>
              <tr className="row-total">
                <td>Total liabilities and equity</td>
                <td className="num">{formatAmount(data.totalLiabilitiesAndEquity, scale)}</td>
              </tr>
            </tfoot>
          </Table>
        </>
      )}
    </>
  );
}
