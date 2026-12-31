import { useCallback, useState } from 'react';
import { documentsApi } from '../../api/documents';
import type { OpeningApproval, SetupStatus } from '../../api/setup';
import { useAuth } from '../../auth/AuthProvider';
import { AuthShell } from '../../components/Brand';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { ErrorAlert } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDate } from '../../lib/dates';
import { formatAmount } from '../../lib/money';

const TYPE: Record<OpeningApproval['type'], string> = {
  OPENING_BALANCE: 'Other opening balances',
  OPENING_RECEIVABLE: 'Unpaid invoice',
  OPENING_PAYABLE: 'Unpaid bill',
};

/**
 * What someone who can't do setup sees until it is complete (spec 3.2): who to contact and, for
 * the approver of the opening balances, the ones waiting for them, so step 13 can finish.
 */
export function SetupWaiting({ status }: { status: SetupStatus }) {
  useDocumentTitle('Setup is in progress');
  const { signOut } = useAuth();
  const contacts = status.contacts.map((c) => (c.name && c.email ? `${c.name} (${c.email})` : (c.name ?? c.email))).filter(Boolean);
  return (
    <AuthShell title="Setup is in progress" intro="Billing opens once setup is finished.">
      <p>{contacts.length ? `Contact ${contacts.join(' or ')} for anything you need before then.` : 'Contact your administrator for anything you need before then.'}</p>
      {status.openingApprovals.length > 0 && <OpeningApprovals items={status.openingApprovals} />}
      <Button onClick={() => signOut()}>Sign out</Button>
    </AuthShell>
  );
}

function OpeningApprovals({ items }: { items: OpeningApproval[] }) {
  const notify = useToast();
  const [rejecting, setRejecting] = useState<OpeningApproval | null>(null);
  const [reason, setReason] = useState('');
  const decide = useMutation(
    useCallback(
      (input: { id: string; decision: 'Approve' | 'Reject'; reason: string | null }, key: string) =>
        documentsApi.decide(input.id, { decision: input.decision, reason: input.reason }, key),
      [],
    ),
  );
  const run = async (a: OpeningApproval, decision: 'Approve' | 'Reject') => {
    const r = await decide.run({ id: a.requestId, decision, reason: decision === 'Reject' ? reason.trim() : null });
    if (r) {
      notify(decision === 'Approve' ? `${TYPE[a.type]} approved${r.document.number ? `: ${r.document.number}` : ''}.` : `${TYPE[a.type]} sent back.`);
      setRejecting(null);
      setReason('');
    }
  };
  return (
    <section aria-labelledby="opening-approvals">
      <h2 id="opening-approvals">Opening balances waiting for you · {items.length}</h2>
      <Table>
        <thead>
          <tr>
            <th scope="col">What</th>
            <th scope="col">Date</th>
            <th scope="col" className="num">
              Amount
            </th>
            <th scope="col">Asked by</th>
            <th scope="col">
              <span className="sr-only">Decision</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.requestId}>
              <td>{TYPE[a.type]}</td>
              <td>{formatDate(a.documentDate)}</td>
              <td className="num">{formatAmount(a.total)}</td>
              <td>{a.requestedBy ?? '–'}</td>
              <td className="row-actions">
                <Button size="sm" variant="primary" disabled={decide.pending} onClick={() => void run(a, 'Approve')}>
                  Approve
                </Button>
                <Button size="sm" variant="danger" disabled={decide.pending} onClick={() => setRejecting(a)}>
                  Reject
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      <ErrorAlert error={rejecting ? undefined : decide.error} />
      <Modal open={rejecting !== null} title="Reject this opening balance?" onClose={() => setRejecting(null)}>
        <p>It goes back to the person who entered it.</p>
        <Field label="Reason *">
          <textarea value={reason} maxLength={500} rows={2} required onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorAlert error={decide.error} />
        <ModalActions>
          <Button variant="danger" disabled={!reason.trim() || decide.pending} onClick={() => rejecting && void run(rejecting, 'Reject')}>
            Reject
          </Button>
        </ModalActions>
      </Modal>
    </section>
  );
}
