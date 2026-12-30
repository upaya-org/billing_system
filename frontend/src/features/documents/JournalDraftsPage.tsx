import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { documentsApi, JOURNAL_STATUSES, type JournalSummary } from '../../api/documents';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { ButtonLink } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { EmptyState, ErrorAlert, LoadMore, PageHeader, StatusBadge, statusLabel } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useCursorList } from '../../hooks/useCursorList';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { formatDate, formatDateTime } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';

/** Journal documents in the caller's data scope, newest change first (GET /v1/documents/journals). */
export default function JournalDraftsPage() {
  useDocumentTitle('Journal Drafts');
  const { can } = useAuth();
  const { scale } = useReference();
  const labels = useLabels();
  const [status, setStatus] = useState('');
  const [mine, setMine] = useState(false);

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) => documentsApi.listJournals({ status: status || undefined, mine, cursor, limit: 100 }, signal),
    [status, mine],
  );
  const list = useCursorList<JournalSummary>(fetchPage);

  return (
    <>
      <PageHeader
        title="Journal Drafts"
        actions={
          can(P.DocJournalsDraft) && (
            <ButtonLink variant="primary" to="/journals/new">
              Create Journal Voucher
            </ButtonLink>
          )
        }
      >
        Journals before they are posted: drafts, those waiting for approval, and rejected ones. Issued journals are posted vouchers.
      </PageHeader>
      <div className="toolbar">
        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {JOURNAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </Field>
        <Checkbox label="Only Mine" checked={mine} onChange={setMine} />
      </div>

      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.items.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Document Date</th>
              <th scope="col">Document Number</th>
              <th scope="col">Branch</th>
              <th scope="col">Narration</th>
              <th scope="col" className="num">
                Amount
              </th>
              <th scope="col">Status</th>
              <th scope="col">Last Change</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((d) => (
              <tr key={d.id}>
                <td>{formatDate(d.documentDate)}</td>
                <td>
                  <Link to={`/journals/drafts/${d.id}`} className={d.number ? 'id' : undefined}>
                    {d.number ?? (d.type === 'CONTRA' ? 'Contra Entry Draft' : 'Journal Draft')}
                  </Link>
                </td>
                <td>{labels.branch(d.branchId)}</td>
                <td className="truncate">{d.narration}</td>
                <td className="num">{formatAmount(d.total, scale)}</td>
                <td>
                  <StatusBadge status={d.status} />
                </td>
                <td className="muted small">{formatDateTime(d.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!list.loading && !list.error && list.items.length === 0 && (
        <EmptyState action={can(P.DocJournalsDraft) && <ButtonLink to="/journals/new">Create Journal Voucher</ButtonLink>}>
          No journals match these filters.
        </EmptyState>
      )}
      <LoadMore loading={list.loading} hasMore={list.hasMore} onLoadMore={list.loadMore} />
    </>
  );
}
