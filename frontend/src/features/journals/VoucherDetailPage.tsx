import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import type { ReverseVoucherInput, Voucher } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Field } from '../../components/Field';
import { Badge, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDate, formatDateTime, isIsoDate, todayIso } from '../../lib/dates';
import { formatAmount, formatNonZero } from '../../lib/money';
import { useLabels, useReference } from '../reference/ReferenceProvider';

/** Voucher types the ledger itself owns and may reverse (openapi /vouchers/{id}/reverse). */
const LEDGER_REVERSIBLE = new Set(['JOURNAL', 'CONTRA', 'OPENING_BALANCE', 'YEAR_END_CLOSE']);

/** A posted voucher, read-only (no edit after issue, PRD 4.1). */
export default function VoucherDetailPage() {
  const { voucherId = '' } = useParams();
  const loader = useCallback((s: AbortSignal) => ledgerApi.getVoucher(voucherId, s), [voucherId]);
  const { data: voucher, error, loading, reload } = useAsync(loader);
  useDocumentTitle(voucher ? voucher.number : 'Voucher');

  if (loading) return <Spinner />;
  if (error) {
    return (
      <>
        <PageHeader title="Voucher" actions={<Link to="/journals">Back to vouchers</Link>} />
        <ErrorAlert error={error} onRetry={error.status === 404 ? undefined : reload} />
      </>
    );
  }
  if (!voucher) return null;
  return <VoucherView key={voucher.id} voucher={voucher} />;
}

function VoucherView({ voucher }: { voucher: Voucher }) {
  const { can } = useAuth();
  const { scale, reference } = useReference();
  const labels = useLabels();
  const [reversing, setReversing] = useState(false);

  const dimensionLabel = useMemo(() => {
    const values = new Map(reference.dimensions.flatMap((d) => d.values.map((v) => [v.id, `${d.name}: ${v.name}`] as const)));
    return (valueId: string) => values.get(valueId) ?? valueId;
  }, [reference.dimensions]);

  const canReverse =
    can(P.VouchersReverse) &&
    voucher.source.module === 'ledger' &&
    LEDGER_REVERSIBLE.has(voucher.voucherType) &&
    !voucher.reversedBy &&
    !voucher.reversesVoucherId;

  return (
    <>
      <PageHeader
        title={voucher.number}
        actions={
          <>
            <Link to="/journals">Back to vouchers</Link>
            {canReverse && (
              <button type="button" className="btn" onClick={() => setReversing(true)}>
                Reverse
              </button>
            )}
            <button type="button" className="btn" onClick={() => window.print()}>
              Print
            </button>
          </>
        }
      >
        {voucher.voucherType} · {voucher.kind}
      </PageHeader>

      {voucher.reversedBy && (
        <p className="alert alert-warning">
          Reversed by <Link to={`/journals/${voucher.reversedBy.id}`}>{voucher.reversedBy.number}</Link>.
        </p>
      )}
      {voucher.reversesVoucherId && (
        <p className="alert alert-info">
          This voucher reverses <Link to={`/journals/${voucher.reversesVoucherId}`}>the original voucher</Link>
          {voucher.reason ? `: ${voucher.reason}` : '.'}
        </p>
      )}

      <section className="card">
        <dl className="details">
          <dt>Posting date</dt>
          <dd>{formatDate(voucher.postingDate)}</dd>
          <dt>Branch</dt>
          <dd>{labels.branch(voucher.branchId)}</dd>
          <dt>Business segment</dt>
          <dd>{labels.segment(voucher.segmentId)}</dd>
          <dt>Source</dt>
          <dd>
            {voucher.source.module} / {voucher.source.type}
          </dd>
          {voucher.externalReference && (
            <>
              <dt>External reference</dt>
              <dd>{voucher.externalReference}</dd>
            </>
          )}
          {voucher.narration && (
            <>
              <dt>Narration</dt>
              <dd>{voucher.narration}</dd>
            </>
          )}
          <dt>Created</dt>
          <dd>
            {formatDateTime(voucher.createdAt)} <span className="muted small">by {voucher.createdBy}</span>
          </dd>
        </dl>
      </section>

      <section className="card">
        <h2>Lines</h2>
        <div className="table-wrap">
          <table>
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
              {voucher.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.lineNo}</td>
                  <td>
                    <Link to={`/accounts/${l.account.id}`}>
                      {l.account.code} · {l.account.name}
                    </Link>
                    {l.dimensions.length > 0 && (
                      <div className="flags">
                        {l.dimensions.map((d) => (
                          <Badge key={d.valueId}>{dimensionLabel(d.valueId)}</Badge>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>{l.subLedger ? `${l.subLedger.code} · ${l.subLedger.name}` : ''}</td>
                  <td>{l.narration}</td>
                  <td className="num">{formatNonZero(l.debit, scale)}</td>
                  <td className="num">{formatNonZero(l.credit, scale)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="row-total">
                <td colSpan={4}>Total</td>
                <td className="num">{formatAmount(voucher.totalDebit, scale)}</td>
                <td className="num">{formatAmount(voucher.totalCredit, scale)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <Modal open={reversing} title={`Reverse ${voucher.number}`} onClose={() => setReversing(false)}>
        {reversing && <ReverseForm voucher={voucher} />}
      </Modal>
    </>
  );
}

function ReverseForm({ voucher }: { voucher: Voucher }) {
  const navigate = useNavigate();
  const notify = useToast();
  const [postingDate, setPostingDate] = useState(todayIso());
  const [reason, setReason] = useState('');
  const reverse = useMutation(useCallback((body: ReverseVoucherInput, key: string) => ledgerApi.reverseVoucher(voucher.id, body, key), [voucher.id]));
  const valid = isIsoDate(postingDate) && reason.trim().length > 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const posted = await reverse.run({ postingDate, reason: reason.trim() });
    if (posted) {
      notify(`Reversal ${posted.number} posted.`);
      navigate(`/journals/${posted.voucherId}`);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <p>Posts a mirror voucher with debits and credits swapped. A voucher can be reversed once.</p>
      <Field label="Reversal date" error={reverse.error?.fieldErrors.postingDate}>
        <input type="date" value={postingDate} required onChange={(e) => setPostingDate(e.target.value)} />
      </Field>
      <Field label="Reason (required)" error={reverse.error?.fieldErrors.reason}>
        <textarea value={reason} maxLength={500} rows={3} required onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorAlert error={reverse.error} />
      <div className="actions">
        <button type="submit" className="btn btn-danger" disabled={!valid || reverse.pending}>
          {reverse.pending ? 'Reversing…' : 'Reverse voucher'}
        </button>
      </div>
    </form>
  );
}
