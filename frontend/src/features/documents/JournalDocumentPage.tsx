import { useCallback, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { documentsApi, type JournalDocument } from '../../api/documents';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button, ButtonLink } from '../../components/Button';
import { Alert, Badge, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { Card, Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDate, formatDateTime } from '../../lib/dates';
import { formatAmount, toDecimal } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';
import { journalStatusTone } from './journalStatus';

type Action = 'submit' | 'withdraw' | 'discard' | 'issue';
const DONE: Record<Action, string> = {
  submit: 'Submitted for approval.',
  withdraw: 'Withdrawn to draft.',
  discard: 'Draft discarded.',
  issue: 'Issued and posted.',
};

/** One journal document and the next steps its status allows (maker-checker, FR-JV-2). */
export default function JournalDocumentPage() {
  const { docId = '' } = useParams();
  const { data, error, loading, reload, setData } = useAsync(useCallback((s: AbortSignal) => documentsApi.getJournal(docId, s), [docId]));
  useDocumentTitle(data?.number ?? 'Journal draft');
  if (loading && !data) return <Spinner />;
  if (error && !data) {
    return (
      <>
        <PageHeader title="Journal draft" actions={<Link to="/journals/drafts">Back to journal drafts</Link>} />
        <ErrorAlert error={error} onRetry={error.status === 404 ? undefined : reload} />
      </>
    );
  }
  return data ? <DocumentView doc={data} onChange={setData} /> : null;
}

function DocumentView({ doc, onChange }: { doc: JournalDocument; onChange: (d: JournalDocument) => void }) {
  const { can } = useAuth();
  const notify = useToast();
  const { scale, reference } = useReference();
  const labels = useLabels();
  const [discarding, setDiscarding] = useState(false);

  const dimensionLabel = useMemo(() => {
    const values = new Map(reference.dimensions.flatMap((d) => d.values.map((v) => [v.id, `${d.name}: ${v.name}`] as const)));
    return (valueId: string) => values.get(valueId) ?? valueId;
  }, [reference.dimensions]);

  const change = useMutation(
    useCallback((action: Action, key: string) => documentsApi.changeJournal(doc.id, action, doc.rowVersion, key), [doc.id, doc.rowVersion]),
  );
  const run = async (action: Action) => {
    const updated = await change.run(action);
    if (updated) {
      setDiscarding(false);
      onChange(updated);
      notify(action === 'issue' && updated.number ? `Voucher ${updated.number} posted.` : DONE[action]);
    }
  };

  const draft = can(P.DocJournalsDraft);
  const balanced = toDecimal(doc.totals.difference).isZero();
  const approved = doc.approval?.status === 'Approved';
  const canEdit = draft && (doc.status === 'Draft' || doc.status === 'Rejected');
  const canSubmit = draft && doc.status === 'Draft';
  const canWithdraw = draft && (doc.status === 'Submitted' || doc.status === 'Rejected');
  const canIssue = can(P.DocJournalsIssue) && (doc.status === 'Draft' || (doc.status === 'Submitted' && approved));
  const pending = change.pending;

  return (
    <>
      <PageHeader
        title={doc.number ?? (doc.type === 'CONTRA' ? 'Contra draft' : 'Journal draft')}
        actions={
          <>
            <Link to="/journals/drafts">Back to journal drafts</Link>
            {canEdit && <ButtonLink to={`/journals/drafts/${doc.id}/edit`}>Edit</ButtonLink>}
            {canSubmit && (
              <Button variant="primary" disabled={pending || !balanced} onClick={() => void run('submit')}>
                {pending ? 'Working…' : 'Submit for approval'}
              </Button>
            )}
            {canIssue && (
              <Button variant={canSubmit ? 'secondary' : 'primary'} disabled={pending || !balanced} onClick={() => void run('issue')}>
                Issue and post
              </Button>
            )}
            {canWithdraw && (
              <Button disabled={pending} onClick={() => void run('withdraw')}>
                Withdraw to draft
              </Button>
            )}
            {canSubmit && (
              <Button disabled={pending} onClick={() => setDiscarding(true)}>
                Discard
              </Button>
            )}
          </>
        }
      >
        <Badge tone={journalStatusTone(doc.status)}>{doc.status}</Badge> {doc.type === 'CONTRA' ? 'Contra' : 'Journal'} · total{' '}
        {formatAmount(doc.total, scale)}
      </PageHeader>

      <ErrorAlert error={change.error} />
      {change.error?.code === 'APPROVAL_REQUIRED' && canIssue && (
        <Alert tone="info">No approval rule applies to this journal, so it does not need approval: issue it directly.</Alert>
      )}
      {!balanced && (doc.status === 'Draft' || doc.status === 'Rejected') && (
        <Alert tone="warning">
          Debits and credits differ by {formatAmount(toDecimal(doc.totals.difference).abs(), scale)}. Edit the draft to balance it before it can be
          submitted or issued.
        </Alert>
      )}
      {doc.status === 'Issued' && doc.voucherId && (
        <Alert tone="success">
          Posted as voucher <Link to={`/journals/${doc.voucherId}`}>{doc.number}</Link>.
        </Alert>
      )}
      {doc.status === 'Submitted' && !approved && <Alert tone="info">Waiting for approval. It can be issued once approved.</Alert>}

      <Card>
        <dl className="details">
          <dt>Document date</dt>
          <dd>{formatDate(doc.documentDate)}</dd>
          <dt>Branch</dt>
          <dd>{labels.branch(doc.branchId)}</dd>
          <dt>Business segment</dt>
          <dd>{labels.segment(doc.segmentId)}</dd>
          {doc.externalReference && (
            <>
              <dt>External reference</dt>
              <dd>{doc.externalReference}</dd>
            </>
          )}
          {doc.narration && (
            <>
              <dt>Narration</dt>
              <dd>{doc.narration}</dd>
            </>
          )}
          <dt>Created</dt>
          <dd>{formatDateTime(doc.createdAt)}</dd>
          <dt>Last change</dt>
          <dd>{formatDateTime(doc.updatedAt)}</dd>
        </dl>
      </Card>

      <Card title="Lines">
        <Table>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Account</th>
              <th scope="col">Sub-ledger</th>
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
            {doc.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>
                  {l.account.code} · {l.account.name}
                  {l.dimensionValueIds.length > 0 && (
                    <div className="flags">
                      {l.dimensionValueIds.map((v) => (
                        <Badge key={v}>{dimensionLabel(v)}</Badge>
                      ))}
                    </div>
                  )}
                </td>
                <td>{l.subLedger ? `${l.subLedger.code} · ${l.subLedger.name}` : ''}</td>
                <td>{l.narration}</td>
                <td className="num">{l.side === 'D' ? formatAmount(l.amount, scale) : ''}</td>
                <td className="num">{l.side === 'C' ? formatAmount(l.amount, scale) : ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="row-total">
              <td colSpan={4}>Total</td>
              <td className="num">{formatAmount(doc.totals.debit, scale)}</td>
              <td className="num">{formatAmount(doc.totals.credit, scale)}</td>
            </tr>
          </tfoot>
        </Table>
      </Card>

      {doc.approval && (
        <Card title="Approval">
          <p>
            <Badge tone={doc.approval.status === 'Approved' ? 'good' : doc.approval.status === 'Rejected' ? 'bad' : 'info'}>{doc.approval.status}</Badge>{' '}
            Level {doc.approval.level} of {doc.approval.levels} · requested {formatDateTime(doc.approval.requestedAt)}
          </p>
          {doc.approval.actions.length > 0 && (
            <Table>
              <thead>
                <tr>
                  <th scope="col">Level</th>
                  <th scope="col">Decision</th>
                  <th scope="col">By</th>
                  <th scope="col">Reason</th>
                  <th scope="col">When</th>
                </tr>
              </thead>
              <tbody>
                {doc.approval.actions.map((a) => (
                  <tr key={`${a.level}-${a.at}`}>
                    <td>{a.level}</td>
                    <td>{a.decision}</td>
                    <td>{a.by.name ?? a.by.id}</td>
                    <td>{a.reason}</td>
                    <td>{formatDateTime(a.at)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      <Modal open={discarding} title="Discard this draft?" onClose={() => setDiscarding(false)}>
        <p>A discarded draft stays on record but can no longer be edited, submitted or issued.</p>
        <ErrorAlert error={change.error} />
        <div className="actions">
          <Button variant="danger" disabled={pending} onClick={() => void run('discard')}>
            {pending ? 'Discarding…' : 'Discard draft'}
          </Button>
          <Button onClick={() => setDiscarding(false)}>Keep it</Button>
        </div>
      </Modal>
    </>
  );
}
