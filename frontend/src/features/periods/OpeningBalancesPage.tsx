import { useCallback, useEffect, useMemo, useReducer, useState, type FormEvent } from 'react';
import { configurationApi } from '../../api/configuration';
import { documentsApi } from '../../api/documents';
import { ledgerApi } from '../../api/ledger';
import type { Account, BalancesAnswer, OpeningDefaults, OpeningItem, OpeningItemInput, SubLedger } from '../../api/types';
import { Button, ButtonLink } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Alert, ErrorAlert, Loading, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { BranchSelect, SegmentSelect, SubLedgerSelect } from '../../components/Pickers';
import { Card, StatTile, Table, Tiles } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { EMPTY, formatDate, isIsoDate } from '../../lib/dates';
import { cleanAmountInput, formatAmount, isValidAmount, toDecimal } from '../../lib/money';
import { linesReducer, newLine, toLineDrafts, toPostingLines, totals, validateLines, isBlank } from '../journals/journalLines';
import { LinesCard } from '../journals/LinesCard';
import { useLabels, useReference } from '../reference/ReferenceProvider';

const ANSWERS: { value: BalancesAnswer; label: string; hint: string }[] = [
  {
    value: 'No',
    label: 'No, the company is new',
    hint: 'Nothing to bring in.',
  },
  {
    value: 'Yes',
    label: 'Yes, I will enter them here',
    hint: 'Unpaid invoices and bills, then the other balances.',
  },
  {
    value: 'Migrated',
    label: 'They come by data migration',
    hint: 'A migration script posts them.',
  },
  {
    value: 'Later',
    label: 'Later',
    hint: 'Come back to this screen when they are ready.',
  },
];
const OPEN = ['Draft', 'Rejected'];
type ItemKind = 'opening-receivables' | 'opening-payables';

/**
 * Opening balances (setup spec step 13, tech plan phase 5). Everything is dated the day before the
 * first day on this system, in the opening period. Unpaid old invoices and bills are one document
 * each, keeping their old number and dates for ageing; the other balances are one journal per branch
 * and segment. The whole set is submitted together and must balance, unless the difference is put
 * in Opening Balance Equity. An approver approves them, unless the company works alone.
 */
export default function OpeningBalancesPage() {
  useDocumentTitle('Opening Balances');
  const defaults = useAsync(useCallback((s: AbortSignal) => ledgerApi.openingDefaults(s), []));
  const [answer, setAnswer] = useState<BalancesAnswer | null>(null);
  useEffect(() => {
    if (defaults.data) setAnswer(defaults.data.answer);
  }, [defaults.data]);
  const saveAnswer = useMutation(useCallback((a: BalancesAnswer) => ledgerApi.putOpeningAnswer(a), []));
  const choose = async (a: BalancesAnswer) => {
    setAnswer(a);
    const d = await saveAnswer.run(a);
    if (d) defaults.setData(d);
  };

  return (
    <>
      <PageHeader title="Opening Balances" back={{ to: '/periods', label: 'Periods and Close' }}>
        What the company was owed, owed and held on the day before its first day on this system.
      </PageHeader>
      {defaults.loading && <Loading />}
      <ErrorAlert error={defaults.error} onRetry={defaults.reload} />
      {defaults.data && (
        <>
          <Card title="Do you have balances from before?">
            <fieldset className="choices" aria-label="Opening balances answer" data-setup="opening.answer">
              {ANSWERS.map((a) => (
                <label key={a.value} className="choice">
                  <input type="radio" name="balances-answer" checked={answer === a.value} onChange={() => void choose(a.value)} />
                  <span>
                    <strong>{a.label}</strong>
                    <span className="muted small"> · {a.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <ErrorAlert error={saveAnswer.error} />
          </Card>
          {answer === 'Yes' && <OpeningWork defaults={defaults.data} onDefaults={defaults.setData} />}
        </>
      )}
    </>
  );
}

function OpeningWork({ defaults, onDefaults }: { defaults: OpeningDefaults; onDefaults: (d: OpeningDefaults) => void }) {
  const notify = useToast();
  const { accountById, branchById, scale } = useReference();
  const list = useAsync(useCallback((s: AbortSignal) => ledgerApi.openingBalances(s), []));
  const roles = useAsync(useCallback((s: AbortSignal) => ledgerApi.listAccountRoles(s), []));
  const approvals = useAsync(useCallback((s: AbortSignal) => configurationApi.approvals(s), []));
  const [branchId, setBranchId] = useState('');
  const [segmentId, setSegmentId] = useState('');
  const [toEquity, setToEquity] = useState(defaults.balanceToEquity);
  const [live, setLive] = useState<{
    docId: string | null;
    debit: string;
    credit: string;
  }>({ docId: null, debit: '0', credit: '0' });

  const createYear = useMutation(useCallback((firstDay: string, key: string) => ledgerApi.createOpeningYear(firstDay, key), []));
  const date = defaults.suggestedDate;
  const roleAccount = (role: string) => roles.data?.find((r) => r.role === role)?.accountId;
  const typeOf = (role: string) => accountById.get(roleAccount(role) ?? '')?.subLedgerTypeId ?? '';
  const items = useMemo(() => list.data?.items ?? [], [list.data]);

  // Running totals: the saved set, with the other balances being typed in place of their saved copy.
  const running = useMemo(() => {
    const t = list.data?.totals;
    if (!t) return null;
    const saved = items.find((i) => i.id === live.docId);
    const debit = toDecimal(t.debit)
      .minus(saved?.debit ?? '0')
      .plus(live.debit);
    const credit = toDecimal(t.credit)
      .minus(saved?.credit ?? '0')
      .plus(live.credit);
    return { debit, credit, difference: debit.minus(credit) };
  }, [list.data, items, live]);

  const submitAll = useMutation(
    useCallback(async (input: { balanceToEquity: boolean; worksAlone: boolean }) => {
      await ledgerApi.checkOpeningBalances(input.balanceToEquity, crypto.randomUUID());
      let sent = 0;
      for (const item of (await ledgerApi.openingBalances()).items.filter((i) => OPEN.includes(i.status))) {
        let rowVersion = item.rowVersion;
        if (item.status === 'Rejected') rowVersion = (await documentsApi.changeJournal(item.id, 'withdraw', rowVersion, crypto.randomUUID())).rowVersion;
        await documentsApi.changeJournal(item.id, input.worksAlone ? 'issue' : 'submit', rowVersion, crypto.randomUUID());
        sent += 1;
      }
      return sent;
    }, []),
  );
  const submit = async () => {
    const worksAlone = approvals.data?.worksAlone ?? false;
    const sent = await submitAll.run({ balanceToEquity: toEquity, worksAlone });
    list.reload();
    if (sent !== undefined)
      notify(sent === 0 ? 'Nothing new to submit.' : worksAlone ? `${sent} opening balances posted.` : `${sent} opening balances sent for approval.`);
  };

  if (!defaults.firstDay) {
    return (
      <Alert tone="warning" title="Create the first fiscal year first">
        <p>Opening balances are dated the day before the first fiscal year starts.</p>
        <ButtonLink to="/periods">Go to Periods and Close</ButtonLink>
      </Alert>
    );
  }
  const pending = items.filter((i) => OPEN.includes(i.status)).length;

  return (
    <>
      <Card title="First Day on This System">
        <p>
          Your first fiscal year starts on <strong>{formatDate(defaults.firstDay)}</strong>, so the balances are dated <strong>{formatDate(date)}</strong>, in
          an opening period that takes opening balances only.
        </p>
        {!defaults.openingYear && (
          <>
            <Button
              variant="primary"
              disabled={createYear.pending}
              onClick={async () => {
                const d = await createYear.run(defaults.firstDay!);
                if (d) onDefaults(d);
              }}
            >
              {createYear.pending ? 'Creating…' : 'Create Opening Period'}
            </Button>
            <ErrorAlert error={createYear.error} />
          </>
        )}
        {defaults.openingYear && (
          <div className="form-grid">
            <Field label="Branch *" hint="New rows and the other balances below are for this branch.">
              <BranchSelect
                value={branchId}
                onChange={(id) => {
                  setBranchId(id);
                  const fallback = branchById.get(id)?.defaultSegmentId;
                  if (fallback && !segmentId) setSegmentId(fallback);
                }}
              />
            </Field>
            <Field label="Business Segment *">
              <SegmentSelect value={segmentId} onChange={setSegmentId} />
            </Field>
          </div>
        )}
      </Card>

      {defaults.openingYear && date && (
        <>
          {(list.loading || roles.loading) && <Loading />}
          <ErrorAlert error={list.error ?? roles.error} onRetry={list.reload} />
          {list.data && roles.data && (
            <>
              <PartyItems
                kind="opening-receivables"
                title="Unpaid Invoices"
                party="Customer"
                typeId={typeOf('TRADE_RECEIVABLES')}
                items={items.filter((i) => i.type === 'OPENING_RECEIVABLE')}
                date={date}
                branchId={branchId}
                segmentId={segmentId}
                onChanged={list.reload}
              />
              <PartyItems
                kind="opening-payables"
                title="Unpaid Bills"
                party="Vendor"
                typeId={typeOf('TRADE_PAYABLES')}
                items={items.filter((i) => i.type === 'OPENING_PAYABLE')}
                date={date}
                branchId={branchId}
                segmentId={segmentId}
                onChanged={list.reload}
              />
              <OtherBalances
                key={`${branchId}:${segmentId}`}
                items={items.filter((i) => i.type === 'OPENING_BALANCE')}
                date={date}
                branchId={branchId}
                segmentId={segmentId}
                excluded={[roleAccount('TRADE_RECEIVABLES'), roleAccount('TRADE_PAYABLES')]}
                onLive={setLive}
                onSaved={list.reload}
              />
              {running && (
                <Card title="Totals">
                  <Tiles>
                    <StatTile label="Debits" value={formatAmount(running.debit, scale)} />
                    <StatTile label="Credits" value={formatAmount(running.credit, scale)} />
                    <StatTile
                      label="Difference"
                      value={formatAmount(running.difference.abs(), scale)}
                      meta={
                        running.difference.isZero() ? 'Balanced' : running.difference.isPositive() ? 'More debits than credits' : 'More credits than debits'
                      }
                    />
                  </Tiles>
                  <Checkbox
                    label="Put the difference in Opening Balance Equity"
                    hint="Leave this off unless you know why the old books do not balance."
                    checked={toEquity}
                    onChange={setToEquity}
                  />
                  {!running.difference.isZero() && !toEquity && (
                    <Alert tone="warning">Debits and credits must be equal before you submit, or tick the box above.</Alert>
                  )}
                  <ErrorAlert error={submitAll.error} />
                  <div className="actions">
                    <Button variant="primary" disabled={submitAll.pending || pending === 0} onClick={() => void submit()}>
                      {submitAll.pending ? 'Submitting…' : approvals.data?.worksAlone ? 'Post Opening Balances' : 'Submit for Approval'}
                    </Button>
                  </div>
                </Card>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

interface PartyItemsProps {
  kind: ItemKind;
  title: string;
  party: 'Customer' | 'Vendor';
  typeId: string;
  items: OpeningItem[];
  date: string;
  branchId: string;
  segmentId: string;
  onChanged: () => void;
}

/** Unpaid old invoices or bills: one row each, with the old number and dates for ageing. */
function PartyItems({ kind, title, party, typeId, items, date, branchId, segmentId, onChanged }: PartyItemsProps) {
  const { scale } = useReference();
  const labels = useLabels();
  const [partyRef, setPartyRef] = useState<SubLedger | null>(null);
  const [oldNumber, setOldNumber] = useState('');
  const [oldDate, setOldDate] = useState('');
  const [oldDueDate, setOldDueDate] = useState('');
  const [amount, setAmount] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [removing, setRemoving] = useState<OpeningItem | null>(null);
  const noun = party === 'Customer' ? 'invoice' : 'bill';

  const errors = {
    branch: branchId && segmentId ? undefined : 'Pick the branch and business segment above',
    party: partyRef ? undefined : `Pick a ${party.toLowerCase()}`,
    oldNumber: oldNumber.trim() ? undefined : `Enter the old ${noun} number`,
    oldDate: !isIsoDate(oldDate) ? `Pick the ${noun} date` : oldDate > date ? `The ${noun} date must be on or before ${formatDate(date)}` : undefined,
    oldDueDate: oldDueDate && oldDueDate < oldDate ? `The due date must be on or after the ${noun} date` : undefined,
    amount: isValidAmount(amount, scale) && toDecimal(cleanAmountInput(amount)).greaterThan(0) ? undefined : 'Enter the unpaid amount',
  };
  const valid = Object.values(errors).every((e) => !e);
  const add = useMutation(useCallback((body: OpeningItemInput, key: string) => documentsApi.createOpeningItem(kind, body, key), [kind]));
  const discard = useMutation(useCallback((i: OpeningItem, key: string) => documentsApi.changeJournal(i.id, 'discard', i.rowVersion, key), []));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid || !partyRef) return;
    const saved = await add.run({
      documentDate: date,
      branchId,
      segmentId,
      partyId: partyRef.id,
      oldNumber: oldNumber.trim(),
      oldDate,
      oldDueDate: oldDueDate || null,
      amount: cleanAmountInput(amount),
      narration: null,
    });
    if (saved) {
      setPartyRef(null);
      setOldNumber('');
      setOldDate('');
      setOldDueDate('');
      setAmount('');
      setShowErrors(false);
      onChanged();
    }
  };
  const err = (k: keyof typeof errors) => (showErrors ? errors[k] : undefined);

  return (
    <Card title={title}>
      <p className="muted small">Amounts include tax: the tax was charged on the old {noun}, so none is added here. Each keeps its old number and dates.</p>
      <Table>
        <thead>
          <tr>
            <th scope="col">{party}</th>
            <th scope="col">Old {noun === 'invoice' ? 'Invoice' : 'Bill'} No.</th>
            <th scope="col">Date</th>
            <th scope="col">Due Date</th>
            <th scope="col">Branch</th>
            <th scope="col" className="num">
              Unpaid Amount
            </th>
            <th scope="col">Status</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td>{i.party ? `${i.party.code} · ${i.party.name}` : EMPTY}</td>
              <td>{i.oldNumber}</td>
              <td>{formatDate(i.oldDate)}</td>
              <td>{i.oldDueDate ? formatDate(i.oldDueDate) : EMPTY}</td>
              <td>{labels.branch(i.branchId)}</td>
              <td className="num">{formatAmount(i.amount, scale)}</td>
              <td>
                <StatusBadge status={i.status} />
              </td>
              <td className="row-actions">
                {OPEN.includes(i.status) && (
                  <Button variant="ghost" size="sm" onClick={() => setRemoving(i)} aria-label={`Remove ${i.oldNumber}`}>
                    Remove
                  </Button>
                )}
              </td>
            </tr>
          ))}
          {items.length === 0 && (
            <tr>
              <td colSpan={8} className="muted">
                No unpaid {noun}s yet.
              </td>
            </tr>
          )}
        </tbody>
      </Table>
      <form onSubmit={submit} noValidate aria-label={`Add unpaid ${noun}`}>
        <div className="form-grid">
          <Field label={`${party} *`} error={err('party') ?? err('branch')}>
            <SubLedgerSelect typeId={typeId} value={partyRef} onChange={setPartyRef} aria-label={party} />
          </Field>
          <Field label={`Old ${noun === 'invoice' ? 'Invoice' : 'Bill'} No. *`} error={err('oldNumber')}>
            <input value={oldNumber} maxLength={100} onChange={(e) => setOldNumber(e.target.value)} />
          </Field>
          <Field label={`${noun === 'invoice' ? 'Invoice' : 'Bill'} Date *`} error={err('oldDate')}>
            <input type="date" value={oldDate} max={date} onChange={(e) => setOldDate(e.target.value)} />
          </Field>
          <Field label="Due Date" error={err('oldDueDate')} hint="Keeps an overdue one overdue.">
            <input type="date" value={oldDueDate} onChange={(e) => setOldDueDate(e.target.value)} />
          </Field>
          <Field label="Unpaid Amount *" error={err('amount')} hint="Including tax.">
            <input className="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        </div>
        <ErrorAlert error={add.error} />
        <div className="actions">
          <Button type="submit" disabled={add.pending}>
            {add.pending ? 'Adding…' : `Add ${noun === 'invoice' ? 'Invoice' : 'Bill'}`}
          </Button>
        </div>
      </form>
      <Modal open={removing !== null} title={`Remove ${removing?.oldNumber ?? ''}`} onClose={() => setRemoving(null)}>
        <p>The unpaid {noun} is taken out of the opening balances.</p>
        <ErrorAlert error={discard.error} />
        <ModalActions>
          <Button
            variant="danger"
            disabled={discard.pending}
            onClick={async () => {
              if (removing && (await discard.run(removing))) {
                setRemoving(null);
                onChanged();
              }
            }}
          >
            Remove
          </Button>
        </ModalActions>
      </Modal>
    </Card>
  );
}

interface OtherBalancesProps {
  items: OpeningItem[];
  date: string;
  branchId: string;
  segmentId: string;
  excluded: (string | undefined)[];
  onLive: (v: { docId: string | null; debit: string; credit: string }) => void;
  onSaved: () => void;
}

/** The other balances of one branch and segment: one OPENING_BALANCE journal, saved as a draft. */
function OtherBalances({ items, date, branchId, segmentId, excluded, onLive, onSaved }: OtherBalancesProps) {
  const { accountById, reference, scale } = useReference();
  const current = items.find((i) => i.branchId === branchId && i.segmentId === segmentId && i.status !== 'Reversed');
  const editable = !current || OPEN.includes(current.status);
  const [lines, dispatch] = useReducer(linesReducer, undefined, () => [newLine(), newLine()]);
  const [loaded, setLoaded] = useState(!current);
  const [showErrors, setShowErrors] = useState(false);
  const dimensions = useMemo(() => reference.dimensions.filter((d) => d.active), [reference.dimensions]);
  const dimensionOf = useCallback((v: string) => reference.dimensions.find((d) => d.values.some((x) => x.id === v))?.id, [reference.dimensions]);
  const accountFilter = useCallback((a: Account) => !excluded.includes(a.id), [excluded]);

  useEffect(() => {
    if (!current || loaded) return;
    const ctl = new AbortController();
    documentsApi.getJournal(current.id, ctl.signal).then(
      (doc) => {
        dispatch({
          type: 'load',
          lines: toLineDrafts(
            doc.lines.map((l) => ({ ...l, accountId: l.account.id })),
            accountById,
            dimensionOf,
          ),
        });
        setLoaded(true);
      },
      () => undefined,
    );
    return () => ctl.abort();
  }, [current, loaded, accountById, dimensionOf]);

  const sum = useMemo(() => totals(lines), [lines]);
  useEffect(() => {
    onLive({
      docId: current?.id ?? null,
      debit: sum.debit.toFixed(),
      credit: sum.credit.toFixed(),
    });
  }, [current?.id, sum, onLive]);
  const lineErrors = useMemo(() => validateLines(lines, accountById, scale), [lines, accountById, scale]);
  const filled = lines.filter((l) => !isBlank(l));
  const save = useMutation(
    useCallback(
      async (_: null, key: string) => {
        const body = {
          type: 'OPENING_BALANCE' as const,
          documentDate: date,
          branchId,
          segmentId,
          narration: 'Opening balances',
          externalReference: null,
          lines: toPostingLines(lines, accountById).lines,
        };
        return current
          ? documentsApi.updateJournal(current.id, {
              ...body,
              rowVersion: current.rowVersion,
            })
          : documentsApi.createJournal(body, key);
      },
      [current, date, branchId, segmentId, lines, accountById],
    ),
  );

  if (!branchId || !segmentId) {
    return (
      <Card title="Other Balances">
        <p className="muted">
          Pick the branch and business segment above to enter its bank, cash, assets, loans, capital and, part way through a year, its income and expenses so
          far.
        </p>
      </Card>
    );
  }
  if (!editable) {
    return (
      <Card title="Other Balances">
        <p>
          The other balances of this branch and segment are <StatusBadge status={current!.status} />
          {current!.number ? ` as ${current!.number}` : ''}.
        </p>
      </Card>
    );
  }
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setShowErrors(true);
        if (filled.length < 1 || Object.keys(lineErrors).length > 0) return;
        if (await save.run(null)) {
          setShowErrors(false);
          onSaved();
        }
      }}
      noValidate
    >
      <p className="muted small">
        Other balances: bank, cash, assets, loans, capital and, part way through a year, income and expenses so far. Trade Receivables and Trade Payables come
        from the unpaid invoices and bills above.
      </p>
      {loaded ? (
        <LinesCard
          lines={lines}
          dispatch={dispatch}
          accountFilter={accountFilter}
          dimensions={dimensions}
          segmentId={segmentId}
          errors={(key) => (showErrors ? lineErrors[key] : undefined)}
          sum={sum}
        />
      ) : (
        <Loading />
      )}
      {showErrors && filled.length < 1 && <Alert tone="error">Enter at least one balance.</Alert>}
      <ErrorAlert error={save.error} />
      <div className="actions">
        <Button type="submit" disabled={save.pending || !loaded}>
          {save.pending ? 'Saving…' : 'Save Other Balances'}
        </Button>
      </div>
    </form>
  );
}
