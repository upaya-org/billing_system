import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import { VOUCHER_TYPES, type CreateNumberSeriesInput, type NumberSeries, type RestartCycle, type UpdateNumberSeriesInput } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { EmptyState, ErrorAlert, Loading, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { BranchSelect } from '../../components/Pickers';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { voucherTypeLabel } from '../../lib/voucherTypes';
import { useMutation } from '../../hooks/useMutation';
import { EMPTY, isIsoDate, todayIso } from '../../lib/dates';
import { useLabels } from '../reference/ReferenceProvider';
import { NumberDefaultsPanel } from './NumberDefaultsPanel';

const RESTART_CYCLES: RestartCycle[] = ['Never', 'CalendarMonth', 'Monthly', 'Yearly', 'FiscalYear'];
const CYCLE_LABEL: Record<RestartCycle, string> = {
  Never: 'Never (continues every month)',
  CalendarMonth: 'Each calendar month',
  Monthly: 'Each fiscal period',
  Yearly: 'Each calendar year',
  FiscalYear: 'Each fiscal year',
};
const TOKENS = /\{(YYYY|YY|MMM|MM|FY|BRANCH|CODE|SEQ)\}/g;

/** Same checks as the API's CreateNumberSeries.pattern. Returns an error message or undefined. */
export function patternError(pattern: string): string | undefined {
  if (!pattern) return undefined;
  if (/\s/.test(pattern)) return 'No spaces';
  if (!pattern.includes('{SEQ}')) return 'The pattern must contain {SEQ}';
  if (/[{}]/.test(pattern.replace(TOKENS, ''))) return 'Unknown token in the pattern';
  return undefined;
}

/** Same rule as the API's restartCycleError: after a restart the pattern must print what changed, or numbers repeat. */
export function restartError(pattern: string, cycle: RestartCycle): string | undefined {
  const year = /\{(YYYY|YY)\}/.test(pattern);
  const month = /\{(MMM|MM)\}/.test(pattern);
  const fy = pattern.includes('{FY}');
  if (cycle === 'Yearly' && !year) return 'A yearly restart needs {YY} or {YYYY} in the pattern';
  if (cycle === 'CalendarMonth' && !(year && month)) return 'A calendar-month restart needs a year ({YY} or {YYYY}) and a month ({MM} or {MMM}) in the pattern';
  if (cycle === 'Monthly' && !((year || fy) && month)) return 'A monthly restart needs a year ({YY}, {YYYY} or {FY}) and a month ({MM} or {MMM}) in the pattern';
  if (cycle === 'FiscalYear' && !fy) return 'A fiscal-year restart needs {FY} in the pattern';
  return undefined;
}

/** Gap-free number series per voucher type, branch and fiscal year (PRD 3.8). */
export default function NumberSeriesPage() {
  useDocumentTitle('Numbering Series');
  const { can } = useAuth();
  const labels = useLabels();
  const series = useAsync(useCallback((s: AbortSignal) => ledgerApi.listNumberSeries(s), []));
  const years = useAsync(useCallback((s: AbortSignal) => ledgerApi.listFiscalYears(s), []));
  const yearCode = useMemo(() => new Map((years.data ?? []).map((y) => [y.id, y.code])), [years.data]);
  const [editing, setEditing] = useState<NumberSeries | 'new' | null>(null);
  const [previewOf, setPreviewOf] = useState<NumberSeries | null>(null);
  const canManage = can(P.NumberingManage);

  const sorted = useMemo(
    () => [...(series.data ?? [])].sort((a, b) => a.voucherType.localeCompare(b.voucherType) || labels.branch(a.branchId).localeCompare(labels.branch(b.branchId))),
    [series.data, labels],
  );

  return (
    <>
      <PageHeader
        title="Numbering Series"
        actions={
          canManage && (
            <Button variant="primary" onClick={() => setEditing('new')}>
              Create Series
            </Button>
          )
        }
      >
        Numbers are taken when a voucher posts, so there are no gaps. Pattern, padding, cycle and scope freeze after the first number.
      </PageHeader>
      {canManage && <NumberDefaultsPanel onCreated={series.reload} />}
      {series.loading && <Loading />}
      <ErrorAlert error={series.error} onRetry={series.reload} />
      {series.data && series.data.length === 0 && <EmptyState>No series yet. Posting needs one per voucher type and branch.</EmptyState>}
      {sorted.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Voucher Type</th>
              <th scope="col">Branch</th>
              <th scope="col">Fiscal Year</th>
              <th scope="col">Name</th>
              <th scope="col">Pattern</th>
              <th scope="col">Restart</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s) => (
              <tr key={s.id} className={s.active ? undefined : 'row-inactive'}>
                <td>{voucherTypeLabel(s.voucherType)}</td>
                <td>{labels.branch(s.branchId)}</td>
                <td>{s.fiscalYearId ? yearCode.get(s.fiscalYearId) ?? EMPTY : 'All years'}</td>
                <td>{s.name}</td>
                <td>
                  <code>{s.pattern}</code>
                  {s.code && <span className="muted small"> · code {s.code}</span>}
                  {s.variant && <span className="muted small"> · {s.variant}</span>}
                  {s.seqPadding > 0 && <span className="muted small"> · pad {s.seqPadding}</span>}
                </td>
                <td>{CYCLE_LABEL[s.restartCycle]}</td>
                <td><StatusBadge status={s.active ? "Active" : "Inactive"} /></td>
                <td className="row-actions">
                  <Button size="sm" onClick={() => setPreviewOf(s)}>
                    Next number
                  </Button>
                  {canManage && (
                    <Button size="sm" onClick={() => setEditing(s)}>
                      Edit
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <Modal open={editing !== null} title={editing === 'new' ? 'Create Number Series' : `Edit ${editing?.name ?? ''}`} onClose={() => setEditing(null)} wide>
        {editing === 'new' && (
          <CreateSeriesForm
            years={years.data ?? []}
            onDone={(created) => {
              series.setData((prev) => [...(prev ?? []), created]);
              setEditing(null);
            }}
          />
        )}
        {editing && editing !== 'new' && (
          <EditSeriesForm
            series={editing}
            onDone={(updated) => {
              series.setData((prev) => (prev ?? []).map((s) => (s.id === updated.id ? updated : s)));
              setEditing(null);
            }}
          />
        )}
      </Modal>
      <Modal open={previewOf !== null} title={`Next number: ${previewOf?.name ?? ''}`} onClose={() => setPreviewOf(null)}>
        {previewOf && <Preview seriesId={previewOf.id} />}
      </Modal>
    </>
  );
}

function CreateSeriesForm({ years, onDone }: { years: { id: string; code: string }[]; onDone: (s: NumberSeries) => void }) {
  const notify = useToast();
  const [form, setForm] = useState<CreateNumberSeriesInput>({
    voucherType: 'JOURNAL',
    branchId: '',
    fiscalYearId: null,
    name: '',
    pattern: 'JV_{YY}{MMM}_{BRANCH}_{SEQ}',
    code: null,
    variant: '',
    seqPadding: 0,
    restartCycle: 'Monthly',
    maxLength: 40,
  });
  const set = <K extends keyof CreateNumberSeriesInput>(k: K, v: CreateNumberSeriesInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const create = useMutation(useCallback((body: CreateNumberSeriesInput, key: string) => ledgerApi.createNumberSeries(body, key), []));
  const pError = patternError(form.pattern) ?? restartError(form.pattern, form.restartCycle);
  const codeError = form.pattern.includes('{CODE}') && !form.code ? 'A pattern with {CODE} needs a code' : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pError || codeError) return;
    const saved = await create.run({ ...form, name: form.name.trim(), code: form.code?.trim() || null });
    if (saved) {
      notify(`Series ${saved.name} created.`);
      onDone(saved);
    }
  };

  const fe = create.error?.fieldErrors ?? {};
  return (
    <form className="form" onSubmit={submit}>
      <div className="grid-2">
        <Field label="Voucher Type" error={fe.voucherType}>
          <select value={form.voucherType} onChange={(e) => set('voucherType', e.target.value)}>
            {VOUCHER_TYPES.map((t) => (
              <option key={t} value={t}>
                {voucherTypeLabel(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Branch" error={fe.branchId}>
          <BranchSelect value={form.branchId} onChange={(v) => set('branchId', v)} required />
        </Field>
        <Field label="Fiscal year" error={fe.fiscalYearId}>
          <select value={form.fiscalYearId ?? ''} onChange={(e) => set('fiscalYearId', e.target.value || null)}>
            <option value="">One series for all years</option>
            {years.map((y) => (
              <option key={y.id} value={y.id}>
                {y.code}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Name" error={fe.name}>
          <input value={form.name} maxLength={200} required onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field
          label="Pattern"
          error={pError ?? fe.pattern}
          hint={
            <>
              Tokens: <code>{'{YYYY} {YY} {MMM} {MM} {FY} {BRANCH} {CODE} {SEQ}'}</code>. Sri Lanka: <code>{'{YY}{MMM}_{CODE}_{SEQ}'}</code> with
              code ADET gives 26JUN_ADET_1. Nepal: <code>{'UCC-SI/{SEQ}/{FY}'}</code>, padding 7 and fiscal year 83-84 gives UCC-SI/0187821/83-84.
            </>
          }
        >
          <input value={form.pattern} maxLength={100} required onChange={(e) => set('pattern', e.target.value)} />
        </Field>
        <Field label="Code" hint="The QQQQ part printed by {CODE}: 1 to 15 letters or digits, such as a branch, unit or project" error={codeError ?? fe.code}>
          <input
            value={form.code ?? ''}
            maxLength={15}
            pattern="[A-Za-z0-9]{1,15}"
            required={form.pattern.includes('{CODE}')}
            onChange={(e) => set('code', e.target.value || null)}
          />
        </Field>
        <Field
          label="Variant"
          hint="Sales invoices only: once a branch has TAX and NON_TAX series, invoices with VAT take the TAX counter and the rest NON_TAX"
          error={fe.variant}
        >
          <select value={form.variant} onChange={(e) => set('variant', e.target.value)}>
            <option value="">None (ordinary series)</option>
            <option value="TAX">TAX: tax invoices</option>
            <option value="NON_TAX">NON_TAX: invoices without VAT</option>
          </select>
        </Field>
        <Field label="Restart cycle" error={fe.restartCycle}>
          <select value={form.restartCycle} onChange={(e) => set('restartCycle', e.target.value as RestartCycle)}>
            {RESTART_CYCLES.map((c) => (
              <option key={c} value={c}>
                {CYCLE_LABEL[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Running number padding" hint="0 for none; 5 gives 00001" error={fe.seqPadding}>
          <input type="number" min={0} max={12} value={form.seqPadding} onChange={(e) => set('seqPadding', clampInt(e.target.value, 0, 12))} />
        </Field>
        <Field label="Maximum length" hint="40 for Sri Lanka tax invoices" error={fe.maxLength}>
          <input type="number" min={8} max={100} value={form.maxLength} onChange={(e) => set('maxLength', clampInt(e.target.value, 8, 100))} />
        </Field>
      </div>
      <ErrorAlert error={create.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={create.pending || Boolean(pError) || Boolean(codeError)}>
          {create.pending ? 'Creating…' : 'Create'}
        </Button>
      </ModalActions>
    </form>
  );
}

function EditSeriesForm({ series, onDone }: { series: NumberSeries; onDone: (s: NumberSeries) => void }) {
  const notify = useToast();
  const [name, setName] = useState(series.name);
  const [active, setActive] = useState(series.active);
  const [maxLength, setMaxLength] = useState(series.maxLength);
  const save = useMutation(useCallback((body: UpdateNumberSeriesInput) => ledgerApi.updateNumberSeries(series.id, body), [series.id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: UpdateNumberSeriesInput = { rowVersion: series.rowVersion };
    if (name.trim() !== series.name) body.name = name.trim();
    if (active !== series.active) body.active = active;
    if (maxLength !== series.maxLength) body.maxLength = maxLength;
    const saved = await save.run(body);
    if (saved) {
      notify(`Series ${saved.name} saved.`);
      onDone(saved);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <p className="muted">
        Pattern <code>{series.pattern}</code>, code, variant, padding {series.seqPadding} and restart cycle ({CYCLE_LABEL[series.restartCycle]}) cannot change
        once a number is issued.
      </p>
      <Field label="Name">
        <input value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Maximum length">
        <input type="number" min={8} max={100} value={maxLength} onChange={(e) => setMaxLength(clampInt(e.target.value, 8, 100))} />
      </Field>
      <Checkbox label="Active" checked={active} onChange={setActive} />
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : 'Save'}
        </Button>
      </ModalActions>
    </form>
  );
}

function Preview({ seriesId }: { seriesId: string }) {
  const [date, setDate] = useState(todayIso());
  const valid = isIsoDate(date);
  const loader = useCallback((s: AbortSignal) => ledgerApi.previewNumber(seriesId, date, s), [seriesId, date]);
  const { data, error, loading } = useAsync(loader, valid);
  return (
    <div className="form">
      <Field label="Posting date">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      {loading && <Loading />}
      <ErrorAlert error={error} />
      {data && !loading && (
        <p>
          Next number: <strong className="id">{data.nextNumber}</strong> <span className="muted small">(not reserved)</span>
        </p>
      )}
    </div>
  );
}

function clampInt(raw: string, min: number, max: number): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min;
}
