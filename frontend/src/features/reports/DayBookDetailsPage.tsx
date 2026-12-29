import { Fragment, useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import { VOUCHER_TYPES, type DayBookEntry } from '../../api/types';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { EmptyState, ErrorAlert, LoadMore, PageHeader } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useCursorList } from '../../hooks/useCursorList';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { voucherTypeLabel } from '../../lib/voucherTypes';
import { formatDate } from '../../lib/dates';
import { formatNonZero } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';
import { ReportToolbar, type ReportFilter } from './ReportParts';

/** Day book (FR-RE-7): every voucher in date order with its lines, 50 vouchers at a time. */
export default function DayBookDetailsPage() {
  useDocumentTitle('Day Book Details');
  const { scale } = useReference();
  const labels = useLabels();
  const [query, setQuery] = useState<ReportFilter | null>(null);
  const [voucherType, setVoucherType] = useState('');
  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) => ledgerApi.dayBook({ ...query!, voucherType: voucherType || undefined, cursor, limit: 50 }, signal),
    [query, voucherType],
  );
  const list = useCursorList<DayBookEntry>(fetchPage, query !== null);

  return (
    <>
      <PageHeader title="Day Book Details" actions={list.items.length > 0 && <Button onClick={() => window.print()}>Print</Button>}>
        {query && `${formatDate(query.from)} to ${formatDate(query.to)}`}
      </PageHeader>
      <ReportToolbar onRun={setQuery} busy={list.loading}>
        <Field label="Voucher Type">
          <select value={voucherType} onChange={(e) => setVoucherType(e.target.value)}>
            <option value="">All Types</option>
            {VOUCHER_TYPES.map((t) => (
              <option key={t} value={t}>
                {voucherTypeLabel(t)}
              </option>
            ))}
          </select>
        </Field>
      </ReportToolbar>
      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.items.length > 0 && (
        <Table className="report">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Voucher Number</th>
              <th scope="col">Particulars</th>
              <th scope="col">Narration</th>
              <th scope="col" className="num">
                Debit
              </th>
              <th scope="col" className="num">
                Credit
              </th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((v) => (
              <Fragment key={v.id}>
                <tr className="row-subtotal">
                  <td>{formatDate(v.postingDate)}</td>
                  <td>
                    <Link to={`/journals/${v.id}`} className="id">
                      {v.number}
                    </Link>{' '}
                    <span className="muted small">{voucherTypeLabel(v.type)}</span>
                  </td>
                  <td>{labels.branch(v.branchId)}</td>
                  <td colSpan={3} className="truncate">
                    {v.narration}
                  </td>
                </tr>
                {v.lines.map((l) => (
                  <tr key={l.lineNo}>
                    <td />
                    <td />
                    <td>
                      {l.account.code} · {l.account.name}
                    </td>
                    <td>{l.narration}</td>
                    <td className="num">{formatNonZero(l.debit, scale)}</td>
                    <td className="num">{formatNonZero(l.credit, scale)}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </Table>
      )}
      {query && !list.loading && !list.error && list.items.length === 0 && <EmptyState>No vouchers in this range.</EmptyState>}
      <LoadMore loading={list.loading} hasMore={list.hasMore} onLoadMore={list.loadMore} />
    </>
  );
}
