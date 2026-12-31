import { useCallback, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { documentsApi, type ApprovalTask } from '../../api/documents';
import { documentPath, KINDS } from '../trade/kinds';

const TYPE_LABEL: Record<string, string> = {
  CONTRA: 'Contra Entry',
  JOURNAL: 'Journal Voucher',
  OPENING_BALANCE: 'Opening Balances',
  OPENING_RECEIVABLE: 'Opening Unpaid Invoice',
  OPENING_PAYABLE: 'Opening Unpaid Bill',
  RECEIPT: 'Receipt',
  PAYMENT: 'Payment',
  ...Object.fromEntries(Object.values(KINDS).map((k) => [k.type, k.singular])),
};
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { EmptyState, ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDate, formatDateTime } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';

type Decision = 'Approve' | 'Reject';

/**
 * My tasks (FR-JV-2): pending approval requests whose approver role I hold and did not raise.
 * The database refuses self-approval and decides who may approve; this list only shows the work.
 */
export default function ApprovalsPage() {
  useDocumentTitle('Approvals');
  const { scale } = useReference();
  const labels = useLabels();
  const tasks = useAsync(useCallback((s: AbortSignal) => documentsApi.approvals(s), []));
  const [deciding, setDeciding] = useState<{ task: ApprovalTask; decision: Decision } | null>(null);

  const done = (requestId: string) => {
    tasks.setData((prev) => ({ items: (prev?.items ?? []).filter((t) => t.id !== requestId) }));
    setDeciding(null);
  };

  return (
    <>
      <PageHeader title="Approvals">Journals waiting for your decision. The final approval also posts the journal when you may issue it.</PageHeader>
      {tasks.loading && <Loading />}
      <ErrorAlert error={tasks.error} onRetry={tasks.reload} />
      {tasks.data && tasks.data.items.length === 0 && <EmptyState>Nothing is waiting for you.</EmptyState>}
      {tasks.data && tasks.data.items.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Journal</th>
              <th scope="col">Branch</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">Requested</th>
              <th scope="col">Level</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {tasks.data.items.map((t) => (
              <tr key={t.id}>
                <td>{formatDate(t.document.documentDate)}</td>
                <td>
                  <Link to={documentPath(t.document.type, t.document.id)}>{t.document.narration || TYPE_LABEL[t.document.type] || 'Journal'}</Link>
                </td>
                <td>{labels.branch(t.document.branchId)}</td>
                <td className="num">{formatAmount(t.document.total, scale)}</td>
                <td>
                  {t.requestedBy.name ?? t.requestedBy.id} <span className="muted small">{formatDateTime(t.requestedAt)}</span>
                </td>
                <td>
                  {t.level} of {t.levels}
                </td>
                <td className="row-actions">
                  <Button size="sm" onClick={() => setDeciding({ task: t, decision: 'Approve' })}>
                    Approve
                  </Button>
                  <Button size="sm" onClick={() => setDeciding({ task: t, decision: 'Reject' })}>
                    Reject
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Modal open={deciding !== null} title={deciding?.decision === 'Reject' ? 'Reject journal' : 'Approve journal'} onClose={() => setDeciding(null)}>
        {deciding && <DecisionForm task={deciding.task} decision={deciding.decision} onDone={() => done(deciding.task.id)} />}
      </Modal>
    </>
  );
}

function DecisionForm({ task, decision, onDone }: { task: ApprovalTask; decision: Decision; onDone: () => void }) {
  const notify = useToast();
  const [reason, setReason] = useState('');
  const decide = useMutation(
    useCallback((body: { decision: Decision; reason: string | null }, key: string) => documentsApi.decide(task.id, body, key), [task.id]),
  );
  const needsReason = decision === 'Reject';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (needsReason && !reason.trim()) return;
    const result = await decide.run({ decision, reason: reason.trim() || null });
    if (result) {
      const posted = result.document.status === 'Issued' && result.document.number;
      notify(decision === 'Reject' ? 'Rejected.' : posted ? `Approved and posted as ${result.document.number}.` : 'Approved.');
      onDone();
    }
  };
  return (
    <form className="form" onSubmit={submit}>
      <Field label={needsReason ? 'Reason' : 'Note (optional)'} error={decide.error?.fieldErrors?.reason} hint={needsReason ? 'The preparer sees this.' : undefined}>
        <textarea value={reason} maxLength={2000} rows={3} required={needsReason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorAlert error={decide.error} />
      <ModalActions>
        <Button type="submit" variant={needsReason ? 'danger' : 'primary'} disabled={decide.pending || (needsReason && !reason.trim())}>
          {decide.pending ? 'Saving…' : decision}
        </Button>
      </ModalActions>
    </form>
  );
}
