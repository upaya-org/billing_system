import { useCallback, useMemo, useReducer, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import type { OpeningBalancesInput } from '../../api/types';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Alert, ErrorAlert, PageHeader } from '../../components/Feedback';
import { BranchSelect, SegmentSelect } from '../../components/Pickers';
import { Card } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { isIsoDate, todayIso } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { isBlank, linesReducer, newLine, toPostingLines, totals, validateLines } from '../journals/journalLines';
import { LinesCard } from '../journals/LinesCard';
import { useReference } from '../reference/ReferenceProvider';

const anyAccount = () => true;

/**
 * Opening balances (FR-PC-4): one OPENING_BALANCE voucher per branch and segment, usually
 * dated the day before the first fiscal year. A difference goes to the account mapped to
 * OPENING_BALANCE_EQUITY unless that is switched off, in which case the lines must balance.
 */
export default function OpeningBalancesPage() {
  useDocumentTitle('Opening balances');
  const navigate = useNavigate();
  const notify = useToast();
  const { accountById, branchById, reference, scale } = useReference();
  const [postingDate, setPostingDate] = useState(todayIso());
  const [branchId, setBranchId] = useState('');
  const [segmentId, setSegmentId] = useState('');
  const [narration, setNarration] = useState('Opening balances');
  const [balanceToEquity, setBalanceToEquity] = useState(true);
  const [lines, dispatch] = useReducer(linesReducer, undefined, () => [newLine(), newLine()]);
  const [showErrors, setShowErrors] = useState(false);

  const dimensions = useMemo(() => reference.dimensions.filter((d) => d.active), [reference.dimensions]);
  const sum = useMemo(() => totals(lines), [lines]);
  const lineErrors = useMemo(() => validateLines(lines, accountById, scale), [lines, accountById, scale]);
  const filled = lines.filter((l) => !isBlank(l));
  const headerErrors = {
    postingDate: isIsoDate(postingDate) ? undefined : 'Pick a date',
    branchId: branchId ? undefined : 'Pick a branch',
    segmentId: segmentId ? undefined : 'Pick a business segment',
  };
  const formErrors = [
    ...(filled.length < 1 ? ['Enter at least one balance.'] : []),
    ...(!balanceToEquity && !sum.balanced ? ['Debits and credits must be equal, or let the difference go to opening balance equity.'] : []),
  ];
  const valid = Object.values(headerErrors).every((e) => !e) && Object.keys(lineErrors).length === 0 && formErrors.length === 0;

  const post = useMutation(useCallback((body: OpeningBalancesInput, key: string) => ledgerApi.postOpeningBalances(body, key), []));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return;
    const posted = await post.run({
      postingDate,
      branchId,
      segmentId,
      narration: narration.trim() || null,
      lines: toPostingLines(lines, accountById).lines,
      balanceToEquity,
    });
    if (posted) {
      notify(`Opening balances posted as ${posted.number}.`);
      navigate(`/journals/${posted.voucherId}`);
    }
  };

  return (
    <>
      <PageHeader title="Opening balances" actions={<Link to="/periods">Back to periods</Link>}>
        Balances brought forward from the previous system, for one branch and business segment at a time.
      </PageHeader>
      <form className="journal-form" onSubmit={submit} noValidate>
        <Card>
          <div className="grid-3">
            <Field label="Posting date" error={showErrors ? headerErrors.postingDate : undefined} hint="Usually the day before the first fiscal year starts.">
              <input type="date" value={postingDate} onChange={(e) => setPostingDate(e.target.value)} />
            </Field>
            <Field label="Branch" error={showErrors ? headerErrors.branchId : undefined}>
              <BranchSelect
                value={branchId}
                onChange={(id) => {
                  setBranchId(id);
                  const fallback = branchById.get(id)?.defaultSegmentId;
                  if (fallback && !segmentId) setSegmentId(fallback);
                }}
              />
            </Field>
            <Field label="Business segment" error={showErrors ? headerErrors.segmentId : undefined}>
              <SegmentSelect value={segmentId} onChange={setSegmentId} />
            </Field>
            <Field label="Narration">
              <input value={narration} maxLength={1000} onChange={(e) => setNarration(e.target.value)} />
            </Field>
          </div>
          <Checkbox label="Post any difference to opening balance equity" checked={balanceToEquity} onChange={setBalanceToEquity} />
        </Card>

        <LinesCard
          lines={lines}
          dispatch={dispatch}
          accountFilter={anyAccount}
          dimensions={dimensions}
          segmentId={segmentId}
          errors={(key) => (showErrors ? lineErrors[key] : undefined)}
          sum={sum}
        />

        {balanceToEquity && !sum.difference.isZero() && (
          <Alert tone="info">
            {formatAmount(sum.difference.abs(), scale)} will be {sum.difference.isNegative() ? 'debited' : 'credited'} to opening balance equity.
          </Alert>
        )}
        {showErrors && formErrors.length > 0 && (
          <Alert tone="error">
            {formErrors.map((m) => (
              <p key={m}>{m}</p>
            ))}
          </Alert>
        )}
        <ErrorAlert error={post.error} />
        <div className="actions sticky-actions">
          <Button type="submit" variant="primary" disabled={post.pending}>
            {post.pending ? 'Posting…' : 'Post opening balances'}
          </Button>
        </div>
      </form>
    </>
  );
}
