import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import type { CreateFiscalYearInput, Period, PeriodState, YearEndResult } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button, ButtonLink } from '../../components/Button';
import { Field } from '../../components/Field';
import { Alert, EmptyState, ErrorAlert, Loading, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { addDaysIso, formatDate, formatDateTime, isIsoDate, monthlyPeriodEnds } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import { transitionsFrom, type Transition } from './periodState';
import { count } from '../../lib/text';

/** Fiscal years and monthly periods; soft close, hard close and reopen (FR-PC-0..3). */
export default function PeriodsPage() {
  useDocumentTitle('Periods and Close');
  const { can } = useAuth();
  const years = useAsync(useCallback((s: AbortSignal) => ledgerApi.listFiscalYears(s), []));
  const [yearId, setYearId] = useState('');
  const [creating, setCreating] = useState(false);
  const [change, setChange] = useState<{ period: Period; transition: Transition } | null>(null);
  const [historyOf, setHistoryOf] = useState<Period | null>(null);
  const [closingYear, setClosingYear] = useState(false);

  // Default to the latest year once years arrive.
  useEffect(() => {
    const list = years.data;
    // Not the opening year (0035): it holds the opening balances only.
    const ordinary = list?.filter((y) => !y.isOpening) ?? [];
    if (!yearId && list && list.length > 0) setYearId((ordinary[ordinary.length - 1] ?? list[0]!).id);
  }, [years.data, yearId]);

  const selectedIsOpening = years.data?.find((y) => y.id === yearId)?.isOpening ?? false;
  const periodsLoader = useCallback((s: AbortSignal) => ledgerApi.listPeriods(yearId, s), [yearId]);
  const periods = useAsync(periodsLoader, Boolean(yearId));

  const onStateChanged = (updated: Period) => {
    periods.setData((prev) => (prev ?? []).map((p) => (p.id === updated.id ? updated : p)));
    setChange(null);
  };

  return (
    <>
      <PageHeader
        title="Periods and Close"
        actions={
          can(P.FiscalYearsManage) && (
            <Button variant="primary" data-setup="fiscal-year.new" onClick={() => setCreating(true)}>
              Create Fiscal Year
            </Button>
          )
        }
      >
        A Soft-closed period takes postings only from roles allowed to; a Closed period takes none.
      </PageHeader>

      {years.loading && <Loading />}
      <ErrorAlert error={years.error} onRetry={years.reload} />
      {years.data && years.data.length === 0 && <EmptyState>No fiscal years yet. Create one to start posting.</EmptyState>}

      {years.data && years.data.length > 0 && (
        <div className="toolbar">
          <Field label="Fiscal Year">
            <select value={yearId} onChange={(e) => setYearId(e.target.value)}>
              {years.data.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.isOpening ? 'Opening balances' : y.code} ({formatDate(y.startDate)} to {formatDate(y.endDate)})
                </option>
              ))}
            </select>
          </Field>
          {can(P.YearEndClose) && yearId && !selectedIsOpening && <Button onClick={() => setClosingYear(true)}>Close FY</Button>}
          {can(P.OpeningBalancesPost) && <ButtonLink to="/periods/opening-balances">Opening Balances</ButtonLink>}
        </div>
      )}

      {selectedIsOpening && (
        <Alert tone="info">This is the opening period: it takes opening balances only, dated the day before the first fiscal year, and is never closed.</Alert>
      )}
      {periods.loading && <Loading />}
      <ErrorAlert error={periods.error} onRetry={periods.reload} />
      {periods.data && periods.data.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">No.</th>
              <th scope="col">From</th>
              <th scope="col">To</th>
              <th scope="col">State</th>
              <th scope="col">Last Change</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {periods.data.map((p) => (
              <tr key={p.id}>
                <td>{p.periodNo}</td>
                <td>{formatDate(p.startDate)}</td>
                <td>{formatDate(p.endDate)}</td>
                <td>
                  <StatusBadge status={p.state} />
                </td>
                <td className="muted small">{formatDateTime(p.stateChangedAt)}</td>
                <td className="row-actions">
                  {transitionsFrom(p.state)
                    .filter((t) => can(t.permission))
                    .map((t) => (
                      <Button key={t.to} size="sm" onClick={() => setChange({ period: p, transition: t })}>
                        {t.label}
                      </Button>
                    ))}
                  <Button variant="ghost" size="sm" onClick={() => setHistoryOf(p)}>
                    History
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <Modal open={creating} title="Create Fiscal Year" onClose={() => setCreating(false)}>
        <CreateYearForm
          onCreated={(id) => {
            setCreating(false);
            years.reload();
            setYearId(id);
          }}
        />
      </Modal>
      <Modal open={change !== null} title={change ? `${change.transition.label}: period ${change.period.periodNo}` : ''} onClose={() => setChange(null)}>
        {change && <ChangeStateForm period={change.period} transition={change.transition} onDone={onStateChanged} />}
      </Modal>
      <Modal open={closingYear} title="Close FY" onClose={() => setClosingYear(false)}>
        {closingYear && <CloseYearForm fiscalYearId={yearId} />}
      </Modal>
      <Modal open={historyOf !== null} title={historyOf ? `History: period ${historyOf.periodNo}` : ''} onClose={() => setHistoryOf(null)}>
        {historyOf && <PeriodHistory periodId={historyOf.id} />}
      </Modal>
    </>
  );
}

/**
 * Year-end close (FR-PC-5): posts one YEAR_END_CLOSE voucher per branch and segment that
 * moves the year's income and expense to retained earnings. Safe to repeat: a second run
 * posts only what changed since.
 */
function CloseYearForm({ fiscalYearId }: { fiscalYearId: string }) {
  const notify = useToast();
  const { scale } = useReference();
  const close = useMutation(useCallback((id: string, key: string) => ledgerApi.closeFiscalYear(id, key), []));
  const [result, setResult] = useState<YearEndResult | null>(null);
  const run = async () => {
    const r = await close.run(fiscalYearId);
    if (r) {
      setResult(r);
      notify(r.vouchers.length ? `Year closed with ${count(r.vouchers.length, 'voucher')}.` : 'Nothing left to close.');
    }
  };
  if (result) {
    return result.vouchers.length === 0 ? (
      <p>Nothing to close: income and expense for this year are already in retained earnings.</p>
    ) : (
      <>
        <p>Result moved to retained earnings: {formatAmount(result.result, scale)}.</p>
        <ul>
          {result.vouchers.map((v) => (
            <li key={v.voucherId}>
              <Link to={`/journals/${v.voucherId}`} className="id">
                {v.number}
              </Link>{' '}
              {formatAmount(v.result, scale)}
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <>
      <p>
        Moves this year&apos;s income and expense to the account mapped to RETAINED_EARNINGS, one voucher per branch and business segment.
        Close the last period first. Running it again posts only what changed since.
      </p>
      <ErrorAlert error={close.error} />
      <ModalActions>
        <Button variant="danger" disabled={close.pending} onClick={() => void run()}>
          {close.pending ? 'Closing…' : 'Close FY'}
        </Button>
      </ModalActions>
    </>
  );
}

const MAX_PERIODS = 13; // the API's limit

function CreateYearForm({ onCreated }: { onCreated: (id: string) => void }) {
  const notify = useToast();
  const [form, setForm] = useState({ code: '', startDate: '', endDate: '' });
  // Period end dates, prefilled monthly from the start date; each can be moved (Bikram Sambat months).
  const [ends, setEnds] = useState<string[]>([]);
  const create = useMutation(useCallback((input: CreateFiscalYearInput, key: string) => ledgerApi.createFiscalYear(input, key), []));
  const datesOk = isIsoDate(form.startDate) && isIsoDate(form.endDate) && form.endDate > form.startDate;

  useEffect(() => {
    setEnds(datesOk ? monthlyPeriodEnds(form.startDate, form.endDate) : []);
  }, [datesOk, form.startDate, form.endDate]);

  const periods = useMemo(
    () => ends.map((end, i) => ({ startDate: i === 0 ? form.startDate : addDaysIso(ends[i - 1]!, 1), endDate: end })),
    [ends, form.startDate],
  );
  const periodError =
    periods.length > MAX_PERIODS
      ? `A year can have at most ${MAX_PERIODS} periods; shorten the year.`
      : periods.some((p) => !isIsoDate(p.endDate) || p.endDate < p.startDate)
        ? 'Each period must end on or after the day it starts.'
        : null;

  const setEnd = (i: number, value: string) => setEnds((prev) => prev.map((e, j) => (j === i ? value : e)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!datesOk || periodError) return;
    const year = await create.run({ ...form, code: form.code.trim(), periods });
    if (year) {
      notify(`Fiscal year ${year.code} created with ${count(year.periods.length, 'period')}.`);
      onCreated(year.id);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <Field label="Code" hint="Printed in invoice numbers in Nepal: 83-84, not 2083/84" error={create.error?.fieldErrors.code} setup="fiscal-year.code">
        <input value={form.code} maxLength={20} pattern="\S+" required onChange={(e) => setForm({ ...form, code: e.target.value })} />
      </Field>
      <div className="grid-2">
        <Field label="Start Date" setup="fiscal-year.start">
          <input type="date" value={form.startDate} required onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
        </Field>
        <Field label="End Date" setup="fiscal-year.end" error={form.startDate && form.endDate && !datesOk ? 'End date must be after the start date' : undefined}>
          <input type="date" value={form.endDate} required onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
        </Field>
      </div>
      {periods.length > 0 && (
        <>
          <p className="muted small">
            Periods are split monthly from the start date, all Open. Change an end date to move a boundary (for example to
            Bikram Sambat months); the next period starts the day after.
          </p>
          <Table>
            <thead>
              <tr>
                <th scope="col">SN</th>
                <th scope="col">Start</th>
                <th scope="col">End</th>
              </tr>
            </thead>
            <tbody>
              {periods.map((p, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>{formatDate(p.startDate)}</td>
                  <td>
                    {i === periods.length - 1 ? (
                      formatDate(p.endDate)
                    ) : (
                      <input
                        type="date"
                        aria-label={`End of period ${i + 1}`}
                        value={p.endDate}
                        min={p.startDate}
                        max={form.endDate}
                        onChange={(e) => setEnd(i, e.target.value)}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          {periodError && <Alert tone="error">{periodError}</Alert>}
        </>
      )}
      <ErrorAlert error={create.error} />
      <ModalActions>
        <Button type="submit" variant="primary" data-setup="fiscal-year.save" disabled={create.pending || !datesOk || Boolean(periodError)}>
          {create.pending ? 'Creating…' : 'Create'}
        </Button>
      </ModalActions>
    </form>
  );
}

function ChangeStateForm({ period, transition, onDone }: { period: Period; transition: Transition; onDone: (p: Period) => void }) {
  const notify = useToast();
  const [reason, setReason] = useState('');
  const change = useMutation(
    useCallback(
      (input: { state: PeriodState; reason?: string }, key: string) => ledgerApi.changePeriodState(period.id, input, key),
      [period.id],
    ),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = reason.trim();
    const updated = await change.run({ state: transition.to, ...(trimmed ? { reason: trimmed } : {}) });
    if (updated) {
      notify(`Period ${updated.periodNo} is now ${updated.state}.`);
      onDone(updated);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <p>
        Move period {period.periodNo} ({formatDate(period.startDate)} to {formatDate(period.endDate)}) from <strong>{period.state}</strong> to{' '}
        <strong>{transition.to}</strong>.
      </p>
      {transition.to === 'Closed' && <Alert tone="warning">A Closed period accepts no postings. Every earlier period must already be Closed.</Alert>}
      <Field label={transition.needsReason ? 'Reason (Required)' : 'Reason (Optional)'}>
        <textarea value={reason} maxLength={500} required={transition.needsReason} rows={3} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorAlert error={change.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={change.pending}>
          {change.pending ? 'Saving…' : transition.label}
        </Button>
      </ModalActions>
    </form>
  );
}

function PeriodHistory({ periodId }: { periodId: string }) {
  const loader = useCallback((s: AbortSignal) => ledgerApi.getPeriod(periodId, s), [periodId]);
  const { data, error, loading, reload } = useAsync(loader);
  if (loading) return <Loading />;
  if (error) return <ErrorAlert error={error} onRetry={reload} />;
  if (!data || data.history.length === 0) return <EmptyState>No state changes yet.</EmptyState>;
  return (
    <ol className="history">
      {data.history.map((h, i) => (
        <li key={i}>
          <strong>
            {h.from ?? 'Created'} → {h.to}
          </strong>{' '}
          <span className="muted small">
            {formatDateTime(h.at)} · by {h.by}
          </span>
          {h.reason && <p>{h.reason}</p>}
        </li>
      ))}
    </ol>
  );
}
