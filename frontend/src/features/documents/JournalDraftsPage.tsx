import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { documentsApi, JOURNAL_STATUSES, type JournalSummary } from '../../api/documents';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { ButtonLink } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, LoadMore, PageHeader } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useCursorList } from '../../hooks/useCursorList';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { formatDate, formatDateTime } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';
import { journalStatusTone } from './journalStatus';

/** Journal documents in the caller's data scope, newest change first (GET /v1/documents/journals). */
export default function JournalDraftsPage() {
  useDocumentTitle('Journal drafts');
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
        title="Journal drafts"
        actions={
          can(P.DocJournalsDraft) && (
            <ButtonLink variant="primary" to="/journals/new">
              New journal voucher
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
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Checkbox label="Only mine" checked={mine} onChange={setMine} />
      </div>

      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.items.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Journal</th>
              <th scope="col">Branch</th>
              <th scope="col">Narration</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">Status</th>
              <th scope="col">Last change</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((d) => (
              <tr key={d.id}>
                <td>{formatDate(d.documentDate)}</td>
                <td>
                  <Link to={`/journals/drafts/${d.id}`} className={d.number ? 'mono' : undefined}>
                    {d.number ?? (d.type === 'CONTRA' ? 'Contra draft' : 'Journal draft')}
                  </Link>
                </td>
                <td>{labels.branch(d.branchId)}</td>
                <td className="truncate">{d.narration}</td>
                <td className="num">{formatAmount(d.total, scale)}</td>
                <td>
                  <Badge tone={journalStatusTone(d.status)}>{d.status}</Badge>
                </td>
                <td className="muted small">{formatDateTime(d.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!list.loading && !list.error && list.items.length === 0 && (
        <EmptyState action={can(P.DocJournalsDraft) && <ButtonLink to="/journals/new">New journal voucher</ButtonLink>}>
          No journals match these filters.
        </EmptyState>
      )}
      <LoadMore loading={list.loading} hasMore={list.hasMore} onLoadMore={list.loadMore} />
    </>
  );
}
