import { useCallback, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { documentsApi, type JournalDocument } from '../../api/documents';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button, ButtonLink } from '../../components/Button';
import { Alert, Badge, ErrorAlert, Loading, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { Card, Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDate, formatDateTime } from '../../lib/dates';
import { formatAmount, toDecimal } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';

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
  useDocumentTitle(data?.number ?? 'Journal Draft');
  if (loading && !data) return <Loading />;
  if (error && !data) {
    return (
      <>
        <PageHeader title="Journal Draft" back={{ to: '/journals/drafts', label: 'Journal Drafts' }} />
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

  // Opening balances (0035) are entered and submitted together on their own screen.
  const opening = OPENING_LABEL[doc.type];
  const draft = can(P.DocJournalsDraft) && !opening;
  const balanced = toDecimal(doc.totals.difference).isZero();
  const approved = doc.approval?.status === 'Approved';
  const canEdit = draft && (doc.status === 'Draft' || doc.status === 'Rejected');
  const canSubmit = draft && doc.status === 'Draft';
  const canWithdraw = draft && (doc.status === 'Submitted' || doc.status === 'Rejected');
  const canIssue = !opening && can(P.DocJournalsIssue) && (doc.status === 'Draft' || (doc.status === 'Submitted' && approved));
  const pending = change.pending;

  return (
    <>
      <PageHeader
        title={doc.number ?? (opening ? `${opening} Draft` : doc.type === 'CONTRA' ? 'Contra Entry Draft' : 'Journal Draft')}
        back={{ to: '/journals/drafts', label: 'Journal Drafts' }}
        actions={
          <>
            {canSubmit && (
              <Button disabled={pending} onClick={() => setDiscarding(true)}>
                Discard
              </Button>
            )}
            {canWithdraw && (
              <Button disabled={pending} onClick={() => void run('withdraw')}>
                Withdraw to draft
              </Button>
            )}
            {opening && can(P.OpeningBalancesPost) && (doc.status === 'Draft' || doc.status === 'Rejected') && (
              <ButtonLink to="/periods/opening-balances">Open Opening Balances</ButtonLink>
            )}
            {canEdit && <ButtonLink to={`/journals/drafts/${doc.id}/edit`}>Edit</ButtonLink>}
            {canIssue && (
              <Button variant={canSubmit ? 'secondary' : 'primary'} disabled={pending || !balanced} onClick={() => void run('issue')}>
                Issue and Post
              </Button>
            )}
            {canSubmit && (
              <Button variant="primary" disabled={pending || !balanced} onClick={() => void run('submit')}>
                {pending ? 'Working…' : 'Submit for Approval'}
              </Button>
            )}
          </>
        }
      >
        <StatusBadge status={doc.status} /> {opening ?? (doc.type === 'CONTRA' ? 'Contra Entry' : 'Journal Voucher')} · total{' '}
        {formatAmount(doc.total, scale)}
      </PageHeader>

      <ErrorAlert error={change.error} />
      {change.error?.code === 'APPROVAL_REQUIRED' && canIssue && (
        <Alert tone="info">No approval rule applies to this journal, so it does not need approval: issue it directly.</Alert>
      )}
      {opening && doc.status !== 'Issued' && (
        <Alert tone="info">The difference of each opening balance goes to Opening Balance Equity when it posts; the whole set balances.</Alert>
      )}
      {!opening && !balanced && (doc.status === 'Draft' || doc.status === 'Rejected') && (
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
          <dt>Document Date</dt>
          <dd>{formatDate(doc.documentDate)}</dd>
          <dt>Branch</dt>
          <dd>{labels.branch(doc.branchId)}</dd>
          <dt>Business Segment</dt>
          <dd>{labels.segment(doc.segmentId)}</dd>
          {doc.externalReference && (
            <>
              <dt>Reference Number</dt>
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
          <dt>Last Change</dt>
          <dd>{formatDateTime(doc.updatedAt)}</dd>
        </dl>
      </Card>

      <Card title="Lines">
        <Table>
          <thead>
            <tr>
              <th scope="col">SN</th>
              <th scope="col">Ledger</th>
              <th scope="col">Sub Ledger</th>
              <th scope="col">Remarks</th>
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
            <StatusBadge status={doc.approval.status} />{' '}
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
          <Button onClick={() => setDiscarding(false)}>Keep it</Button>
          <Button variant="danger" disabled={pending} onClick={() => void run('discard')}>
            {pending ? 'Discarding…' : 'Discard Draft'}
          </Button>
        </div>
      </Modal>
    </>
  );
}

const OPENING_LABEL: Record<string, string | undefined> = {
  OPENING_BALANCE: 'Opening Balances',
  OPENING_RECEIVABLE: 'Opening Unpaid Invoice',
  OPENING_PAYABLE: 'Opening Unpaid Bill',
};
