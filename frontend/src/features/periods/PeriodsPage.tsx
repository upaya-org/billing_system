import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { CreateFiscalYearInput, Period, PeriodState } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDate, formatDateTime, isIsoDate } from '../../lib/dates';
import { periodTone, transitionsFrom, type Transition } from './periodState';

/** Fiscal years and monthly periods; soft close, hard close and reopen (FR-PC-0..3). */
export default function PeriodsPage() {
  useDocumentTitle('Periods and close');
  const { can } = useAuth();
  const years = useAsync(useCallback((s: AbortSignal) => ledgerApi.listFiscalYears(s), []));
  const [yearId, setYearId] = useState('');
  const [creating, setCreating] = useState(false);
  const [change, setChange] = useState<{ period: Period; transition: Transition } | null>(null);
  const [historyOf, setHistoryOf] = useState<Period | null>(null);

  // Default to the latest year once years arrive.
  useEffect(() => {
    const list = years.data;
    if (!yearId && list && list.length > 0) setYearId(list[list.length - 1]!.id);
  }, [years.data, yearId]);

  const periodsLoader = useCallback((s: AbortSignal) => ledgerApi.listPeriods(yearId, s), [yearId]);
  const periods = useAsync(periodsLoader, Boolean(yearId));

  const onStateChanged = (updated: Period) => {
    periods.setData((prev) => (prev ?? []).map((p) => (p.id === updated.id ? updated : p)));
    setChange(null);
  };

  return (
    <>
      <PageHeader
        title="Periods and close"
        actions={
          can(P.FiscalYearsManage) && (
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              New fiscal year
            </button>
          )
        }
      >
        A Soft-closed period takes postings only from roles allowed to; a Closed period takes none.
      </PageHeader>

      {years.loading && <Spinner />}
      <ErrorAlert error={years.error} onRetry={years.reload} />
      {years.data && years.data.length === 0 && <EmptyState>No fiscal years yet. Create one to start posting.</EmptyState>}

      {years.data && years.data.length > 0 && (
        <div className="toolbar">
          <Field label="Fiscal year">
            <select value={yearId} onChange={(e) => setYearId(e.target.value)}>
              {years.data.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.code} ({formatDate(y.startDate)} to {formatDate(y.endDate)})
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}

      {periods.loading && <Spinner />}
      <ErrorAlert error={periods.error} onRetry={periods.reload} />
      {periods.data && periods.data.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">No.</th>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">State</th>
                <th scope="col">Last change</th>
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
                    <Badge tone={periodTone(p.state)}>{p.state}</Badge>
                  </td>
                  <td className="muted small">{formatDateTime(p.stateChangedAt)}</td>
                  <td className="row-actions">
                    {transitionsFrom(p.state)
                      .filter((t) => can(t.permission))
                      .map((t) => (
                        <button key={t.to} type="button" className="btn btn-small" onClick={() => setChange({ period: p, transition: t })}>
                          {t.label}
                        </button>
                      ))}
                    <button type="button" className="btn btn-small btn-link" onClick={() => setHistoryOf(p)}>
                      History
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={creating} title="New fiscal year" onClose={() => setCreating(false)}>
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
      <Modal open={historyOf !== null} title={historyOf ? `History: period ${historyOf.periodNo}` : ''} onClose={() => setHistoryOf(null)}>
        {historyOf && <PeriodHistory periodId={historyOf.id} />}
      </Modal>
    </>
  );
}

function CreateYearForm({ onCreated }: { onCreated: (id: string) => void }) {
  const notify = useToast();
  const [form, setForm] = useState<CreateFiscalYearInput>({ code: '', startDate: '', endDate: '' });
  const create = useMutation(useCallback((input: CreateFiscalYearInput, key: string) => ledgerApi.createFiscalYear(input, key), []));
  const datesOk = isIsoDate(form.startDate) && isIsoDate(form.endDate) && form.endDate > form.startDate;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!datesOk) return;
    const year = await create.run({ ...form, code: form.code.trim() });
    if (year) {
      notify(`Fiscal year ${year.code} created with ${year.periods.length} periods.`);
      onCreated(year.id);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <Field label="Code" hint="For example 2026/27" error={create.error?.fieldErrors.code}>
        <input value={form.code} maxLength={20} pattern="\S+" required onChange={(e) => setForm({ ...form, code: e.target.value })} />
      </Field>
      <div className="grid-2">
        <Field label="Start date" hint="The 1st of a month">
          <input type="date" value={form.startDate} required onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
        </Field>
        <Field label="End date" error={form.startDate && form.endDate && !datesOk ? 'End date must be after the start date' : undefined}>
          <input type="date" value={form.endDate} required onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
        </Field>
      </div>
      <p className="muted small">Calendar-month periods are created, all Open. Bikram Sambat months come with the Nepal pack.</p>
      <ErrorAlert error={create.error} />
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={create.pending || !datesOk}>
          {create.pending ? 'Creating…' : 'Create'}
        </button>
      </div>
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
      {transition.to === 'Closed' && <p className="alert alert-warning">A Closed period accepts no postings. Every earlier period must already be Closed.</p>}
      <Field label={transition.needsReason ? 'Reason (required)' : 'Reason (optional)'}>
        <textarea value={reason} maxLength={500} required={transition.needsReason} rows={3} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorAlert error={change.error} />
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={change.pending}>
          {change.pending ? 'Saving…' : transition.label}
        </button>
      </div>
    </form>
  );
}

function PeriodHistory({ periodId }: { periodId: string }) {
  const loader = useCallback((s: AbortSignal) => ledgerApi.getPeriod(periodId, s), [periodId]);
  const { data, error, loading, reload } = useAsync(loader);
  if (loading) return <Spinner />;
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
