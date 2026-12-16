import { memo, useCallback, useEffect, useMemo, useReducer, useState, type Dispatch, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import type { Account, Dimension, PostJournalInput } from '../../api/types';
import { Field } from '../../components/Field';
import { ErrorAlert, PageHeader } from '../../components/Feedback';
import { AccountSelect, BranchSelect, SegmentSelect, SubLedgerSelect } from '../../components/Pickers';
import { useToast } from '../../components/Toast';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { isIsoDate, todayIso } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import { isBlank, linesReducer, newLine, toPostingLines, totals, validateLines, type LineAction, type LineDraft } from './journalLines';

type JournalType = PostJournalInput['type'];

/**
 * Manual journal or contra (FR-JV-1, FR-JV-3), posted directly by POST /v1/ledger/journals.
 * Drafts and approval arrive with the Documents module (PROGRESS.md). One branch and one
 * business segment per voucher (FR-GL-4): every line inherits them.
 */
export default function JournalFormPage() {
  useDocumentTitle('New journal voucher');
  const navigate = useNavigate();
  const notify = useToast();
  const { accountById, branchById, reference, scale } = useReference();

  const [type, setType] = useState<JournalType>('JOURNAL');
  const [postingDate, setPostingDate] = useState(todayIso());
  const [branchId, setBranchId] = useState('');
  const [segmentId, setSegmentId] = useState('');
  const [narration, setNarration] = useState('');
  const [externalReference, setExternalReference] = useState('');
  const [lines, dispatch] = useReducer(linesReducer, undefined, () => [newLine(), newLine()]);
  const [showErrors, setShowErrors] = useState(false);

  // A branch's default segment pre-fills the segment (PR-2); the user can change it.
  const onBranch = (id: string) => {
    setBranchId(id);
    const fallback = branchById.get(id)?.defaultSegmentId;
    if (fallback && !segmentId) setSegmentId(fallback);
  };

  const accountFilter = useCallback(
    (a: Account) => (type === 'CONTRA' ? a.isCash || a.isBank : a.manualPostingAllowed),
    [type],
  );
  const dimensions = useMemo(() => reference.dimensions.filter((d) => d.active), [reference.dimensions]);

  const sum = useMemo(() => totals(lines), [lines]);
  const lineErrors = useMemo(() => {
    const errors = validateLines(lines, accountById, scale);
    // A segment-tied value picked before the segment changed no longer fits (FR-GL-7).
    for (const l of lines) {
      if (errors[l.key]) continue;
      const wrong = dimensions.find((d) => d.tiedToSegment && l.dimensions[d.id] && d.values.find((v) => v.id === l.dimensions[d.id])?.segmentId !== segmentId);
      if (wrong) errors[l.key] = `The ${wrong.name} value belongs to another business segment.`;
    }
    return errors;
  }, [lines, accountById, scale, dimensions, segmentId]);
  const filled = lines.filter((l) => !isBlank(l));
  const headerErrors = {
    postingDate: isIsoDate(postingDate) ? undefined : 'Pick a date',
    branchId: branchId ? undefined : 'Pick a branch',
    segmentId: segmentId ? undefined : 'Pick a business segment',
  };
  const formErrors = [
    ...(filled.length < 2 ? ['A voucher needs at least two lines.'] : []),
    ...(!sum.balanced ? ['Debits and credits must be equal and more than zero.'] : []),
  ];
  const valid = Object.values(headerErrors).every((e) => !e) && Object.keys(lineErrors).length === 0 && formErrors.length === 0;
  const dirty = filled.length > 0 || narration.trim() !== '';

  // Warn before closing the tab with unsaved work.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const post = useMutation(useCallback((body: PostJournalInput, key: string) => ledgerApi.postJournal(body, key), []));
  const [sentKeys, setSentKeys] = useState<string[]>([]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return;
    const { keys, lines: postingLines } = toPostingLines(lines, accountById);
    setSentKeys(keys);
    const posted = await post.run({
      type,
      postingDate,
      branchId,
      segmentId,
      narration: narration.trim() || null,
      externalReference: externalReference.trim() || null,
      lines: postingLines,
    });
    if (posted) {
      notify(`Voucher ${posted.number} posted.`);
      navigate(`/journals/${posted.voucherId}`, { replace: true });
    }
  };

  // Server field errors such as "lines.2.amount" mapped back to the row that was sent as line 2.
  const serverLineErrors = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [path, message] of Object.entries(post.error?.fieldErrors ?? {})) {
      const m = /^lines\.(\d+)/.exec(path);
      const key = m ? sentKeys[Number(m[1])] : undefined;
      if (key && !out[key]) out[key] = message;
    }
    return out;
  }, [post.error, sentKeys]);

  return (
    <>
      <PageHeader title="New journal voucher" actions={<Link to="/journals">Back to vouchers</Link>}>
        Posts immediately and takes the next number of the branch&apos;s series. A posted voucher cannot be edited; it can only be reversed.
      </PageHeader>
      <form className="journal-form" onSubmit={submit} noValidate>
        <section className="card">
          <div className="grid-3">
            <Field label="Type">
              <select value={type} onChange={(e) => setType(e.target.value as JournalType)}>
                <option value="JOURNAL">Journal</option>
                <option value="CONTRA">Contra (cash and bank transfer)</option>
              </select>
            </Field>
            <Field label="Posting date" error={showErrors ? headerErrors.postingDate : undefined}>
              <input type="date" value={postingDate} required onChange={(e) => setPostingDate(e.target.value)} />
            </Field>
            <Field label="External reference">
              <input value={externalReference} maxLength={100} onChange={(e) => setExternalReference(e.target.value)} />
            </Field>
            <Field label="Branch" error={showErrors ? headerErrors.branchId : undefined}>
              <BranchSelect value={branchId} onChange={onBranch} required />
            </Field>
            <Field label="Business segment" error={showErrors ? headerErrors.segmentId : undefined}>
              <SegmentSelect value={segmentId} onChange={setSegmentId} required />
            </Field>
            <Field label="Narration">
              <input value={narration} maxLength={1000} onChange={(e) => setNarration(e.target.value)} />
            </Field>
          </div>
        </section>

        <section className="card">
          <h2>Lines</h2>
          <div className="table-wrap">
            <table className="lines-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Account</th>
                  <th scope="col">Sub-ledger</th>
                  <th scope="col" className="num">
                    Debit
                  </th>
                  <th scope="col" className="num">
                    Credit
                  </th>
                  <th scope="col">Narration</th>
                  <th scope="col">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, i) => (
                  <LineRow
                    key={line.key}
                    index={i}
                    line={line}
                    account={accountById.get(line.accountId)}
                    accountFilter={accountFilter}
                    dimensions={dimensions}
                    segmentId={segmentId}
                    error={serverLineErrors[line.key] ?? (showErrors ? lineErrors[line.key] : undefined)}
                    dispatch={dispatch}
                  />
                ))}
              </tbody>
              <tfoot>
                <tr className="row-total">
                  <td colSpan={3}>
                    <button type="button" className="btn btn-small" onClick={() => dispatch({ type: 'add' })}>
                      Add line
                    </button>
                  </td>
                  <td className="num">{formatAmount(sum.debit, scale)}</td>
                  <td className="num">{formatAmount(sum.credit, scale)}</td>
                  <td colSpan={2} className={sum.balanced ? 'good' : 'bad'} aria-live="polite">
                    {sum.balanced ? 'Balanced' : `Difference ${formatAmount(sum.difference.abs(), scale)}`}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        {showErrors && formErrors.length > 0 && (
          <div className="alert alert-error" role="alert">
            {formErrors.map((m) => (
              <p key={m}>{m}</p>
            ))}
          </div>
        )}
        <ErrorAlert error={post.error} />
        <div className="actions sticky-actions">
          <button type="submit" className="btn btn-primary" disabled={post.pending}>
            {post.pending ? 'Posting…' : 'Post voucher'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={post.pending}
            onClick={() => {
              dispatch({ type: 'reset' });
              setShowErrors(false);
              post.reset();
            }}
          >
            Clear lines
          </button>
        </div>
      </form>
    </>
  );
}

interface LineRowProps {
  index: number;
  line: LineDraft;
  account: Account | undefined;
  accountFilter: (a: Account) => boolean;
  dimensions: Dimension[];
  segmentId: string;
  error: string | undefined;
  dispatch: Dispatch<LineAction>;
}

/** Memoised: typing in one line re-renders that line only, which keeps long vouchers fast. */
const LineRow = memo(function LineRow({ index, line, account, accountFilter, dimensions, segmentId, error, dispatch }: LineRowProps) {
  const update = (patch: Partial<Omit<LineDraft, 'key'>>) => dispatch({ type: 'update', key: line.key, patch });
  const n = index + 1;
  return (
    <>
      <tr className={error ? 'row-invalid' : undefined}>
        <td>{n}</td>
        <td>
          <AccountSelect
            value={line.accountId}
            filter={accountFilter}
            aria-label={`Line ${n} account`}
            onChange={(accountId) => update({ accountId, subLedger: null })}
          />
        </td>
        <td>
          {account?.subLedgerTypeId ? (
            <SubLedgerSelect
              typeId={account.subLedgerTypeId}
              value={line.subLedger}
              aria-label={`Line ${n} sub-ledger`}
              onChange={(subLedger) => update({ subLedger })}
            />
          ) : (
            <span className="muted small">None</span>
          )}
        </td>
        <td className="num">
          <input
            inputMode="decimal"
            className="amount"
            value={line.debit}
            aria-label={`Line ${n} debit`}
            onChange={(e) => update({ debit: e.target.value, ...(e.target.value ? { credit: '' } : {}) })}
          />
        </td>
        <td className="num">
          <input
            inputMode="decimal"
            className="amount"
            value={line.credit}
            aria-label={`Line ${n} credit`}
            onChange={(e) => update({ credit: e.target.value, ...(e.target.value ? { debit: '' } : {}) })}
          />
        </td>
        <td>
          <input value={line.narration} maxLength={500} aria-label={`Line ${n} narration`} onChange={(e) => update({ narration: e.target.value })} />
        </td>
        <td>
          <button type="button" className="btn btn-icon" aria-label={`Remove line ${n}`} onClick={() => dispatch({ type: 'remove', key: line.key })}>
            ×
          </button>
        </td>
      </tr>
      {dimensions.length > 0 && (
        <tr className="row-dimensions">
          <td />
          <td colSpan={6}>
            <div className="dimension-pickers">
              {dimensions.map((d) => (
                <label key={d.id} className="inline-field">
                  <span>{d.name}</span>
                  <select
                    value={line.dimensions[d.id] ?? ''}
                    onChange={(e) => update({ dimensions: { ...line.dimensions, [d.id]: e.target.value } })}
                  >
                    <option value="">None</option>
                    {d.values
                      // Segment-tied values only from this voucher's segment (FR-GL-7).
                      .filter((v) => (v.active && (!d.tiedToSegment || v.segmentId === segmentId)) || v.id === line.dimensions[d.id])
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.code} · {v.name}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
          </td>
        </tr>
      )}
      {error && (
        <tr className="row-error">
          <td />
          <td colSpan={6} role="alert">
            {error}
          </td>
        </tr>
      )}
    </>
  );
});
