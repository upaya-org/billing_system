import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import { VOUCHER_TYPES, type VoucherSummary } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { BranchSelect, SegmentSelect } from '../../components/Pickers';
import { useCursorList } from '../../hooks/useCursorList';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { formatDate, isIsoDate, startOfMonthIso, todayIso } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';

/** Every voucher in a date range, any type; keyset-paged by posting date (GET /v1/ledger/vouchers). */
export default function VouchersPage() {
  useDocumentTitle('Journal vouchers');
  const { can } = useAuth();
  const { scale } = useReference();
  const labels = useLabels();
  const [from, setFrom] = useState(startOfMonthIso());
  const [to, setTo] = useState(todayIso());
  const [voucherType, setVoucherType] = useState('');
  const [branchId, setBranchId] = useState('');
  const [segmentId, setSegmentId] = useState('');
  const valid = isIsoDate(from) && isIsoDate(to) && to >= from;

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      ledgerApi.listVouchers(
        { from, to, voucherType: voucherType || undefined, branchId: branchId || undefined, segmentId: segmentId || undefined, cursor, limit: 100 },
        signal,
      ),
    [from, to, voucherType, branchId, segmentId],
  );
  const list = useCursorList<VoucherSummary>(fetchPage, valid);

  return (
    <>
      <PageHeader
        title="Journal vouchers"
        actions={
          can(P.JournalsPost) && (
            <Link className="btn btn-primary" to="/journals/new">
              New journal voucher
            </Link>
          )
        }
      />
      <div className="toolbar">
        <Field label="From">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To" error={valid ? undefined : 'Pick a valid range'}>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Type">
          <select value={voucherType} onChange={(e) => setVoucherType(e.target.value)}>
            <option value="">All types</option>
            {VOUCHER_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Branch">
          <BranchSelect value={branchId} onChange={setBranchId} placeholder="All branches" />
        </Field>
        <Field label="Segment">
          <SegmentSelect value={segmentId} onChange={setSegmentId} placeholder="All segments" />
        </Field>
      </div>

      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Number</th>
                <th scope="col">Type</th>
                <th scope="col">Branch</th>
                <th scope="col">Narration</th>
                <th scope="col" className="num">
                  Total
                </th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((v) => (
                <tr key={v.id}>
                  <td>{formatDate(v.postingDate)}</td>
                  <td>
                    <Link to={`/journals/${v.id}`} className="mono">
                      {v.number}
                    </Link>
                  </td>
                  <td>{v.voucherType}</td>
                  <td>{labels.branch(v.branchId)}</td>
                  <td className="truncate">{v.narration}</td>
                  <td className="num">{formatAmount(v.total, scale)}</td>
                  <td>
                    {v.reversedBy && <Badge tone="warn">Reversed by {v.reversedBy.number}</Badge>}
                    {v.reversesVoucherId && <Badge>Reversal</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {valid && !list.loading && !list.error && list.items.length === 0 && <EmptyState>No vouchers in this range.</EmptyState>}
      {list.loading && <Spinner />}
      {list.hasMore && !list.loading && (
        <button type="button" className="btn" onClick={list.loadMore}>
          Load more
        </button>
      )}
    </>
  );
}
