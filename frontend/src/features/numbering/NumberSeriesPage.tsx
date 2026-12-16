import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import { VOUCHER_TYPES, type CreateNumberSeriesInput, type NumberSeries, type RestartCycle, type UpdateNumberSeriesInput } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Checkbox, Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { BranchSelect } from '../../components/Pickers';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { isIsoDate, todayIso } from '../../lib/dates';
import { useLabels } from '../reference/ReferenceProvider';

const RESTART_CYCLES: RestartCycle[] = ['Never', 'Monthly', 'Yearly', 'FiscalYear'];
const TOKENS = /\{(YYYY|YY|MMM|MM|FY|BRANCH|SEQ)\}/g;

/** Same checks as the API's CreateNumberSeries.pattern. Returns an error message or undefined. */
export function patternError(pattern: string): string | undefined {
  if (!pattern) return undefined;
  if (/\s/.test(pattern)) return 'No spaces';
  if (!pattern.includes('{SEQ}')) return 'The pattern must contain {SEQ}';
  if (/[{}]/.test(pattern.replace(TOKENS, ''))) return 'Unknown token in the pattern';
  return undefined;
}

/** Gap-free number series per voucher type, branch and fiscal year (PRD 3.8). */
export default function NumberSeriesPage() {
  useDocumentTitle('Numbering series');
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
        title="Numbering series"
        actions={
          canManage && (
            <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
              New series
            </button>
          )
        }
      >
        Numbers are taken when a voucher posts, so there are no gaps. Pattern, padding, cycle and scope freeze after the first number.
      </PageHeader>
      {series.loading && <Spinner />}
      <ErrorAlert error={series.error} onRetry={series.reload} />
      {series.data && series.data.length === 0 && <EmptyState>No series yet. Posting needs one per voucher type and branch.</EmptyState>}
      {sorted.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Voucher type</th>
                <th scope="col">Branch</th>
                <th scope="col">Fiscal year</th>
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
                  <td>{s.voucherType}</td>
                  <td>{labels.branch(s.branchId)}</td>
                  <td>{s.fiscalYearId ? yearCode.get(s.fiscalYearId) ?? '' : 'All years'}</td>
                  <td>{s.name}</td>
                  <td>
                    <code>{s.pattern}</code>
                    {s.seqPadding > 0 && <span className="muted small"> · pad {s.seqPadding}</span>}
                  </td>
                  <td>{s.restartCycle}</td>
                  <td>{s.active ? <Badge tone="good">Active</Badge> : <Badge tone="bad">Inactive</Badge>}</td>
                  <td className="row-actions">
                    <button type="button" className="btn btn-small" onClick={() => setPreviewOf(s)}>
                      Next number
                    </button>
                    {canManage && (
                      <button type="button" className="btn btn-small" onClick={() => setEditing(s)}>
                        Edit
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={editing !== null} title={editing === 'new' ? 'New number series' : `Edit ${editing?.name ?? ''}`} onClose={() => setEditing(null)} wide>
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
    seqPadding: 0,
    restartCycle: 'Monthly',
    maxLength: 40,
  });
  const set = <K extends keyof CreateNumberSeriesInput>(k: K, v: CreateNumberSeriesInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const create = useMutation(useCallback((body: CreateNumberSeriesInput, key: string) => ledgerApi.createNumberSeries(body, key), []));
  const pError = patternError(form.pattern);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pError) return;
    const saved = await create.run({ ...form, name: form.name.trim() });
    if (saved) {
      notify(`Series ${saved.name} created.`);
      onDone(saved);
    }
  };

  const fe = create.error?.fieldErrors ?? {};
  return (
    <form className="form" onSubmit={submit}>
      <div className="grid-2">
        <Field label="Voucher type" error={fe.voucherType}>
          <select value={form.voucherType} onChange={(e) => set('voucherType', e.target.value)}>
            {VOUCHER_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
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
              Tokens: <code>{'{YYYY} {YY} {MMM} {MM} {FY} {BRANCH} {SEQ}'}</code>. Sri Lanka: <code>{'{YY}{MMM}_{BRANCH}_{SEQ}'}</code> gives 26OCT_BR03_1.
            </>
          }
        >
          <input value={form.pattern} maxLength={100} required onChange={(e) => set('pattern', e.target.value)} />
        </Field>
        <Field label="Restart cycle" error={fe.restartCycle}>
          <select value={form.restartCycle} onChange={(e) => set('restartCycle', e.target.value as RestartCycle)}>
            {RESTART_CYCLES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Running number padding" hint="0 for none; 5 gives 00001" error={fe.seqPadding}>
          <input type="number" min={0} max={12} value={form.seqPadding} onChange={(e) => set('seqPadding', clampInt(e.target.value, 0, 12))} />
        </Field>
        <Field label="Maximum length" hint="40 for Sri Lanka" error={fe.maxLength}>
          <input type="number" min={8} max={100} value={form.maxLength} onChange={(e) => set('maxLength', clampInt(e.target.value, 8, 100))} />
        </Field>
      </div>
      <ErrorAlert error={create.error} />
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={create.pending || Boolean(pError)}>
          {create.pending ? 'Creating…' : 'Create'}
        </button>
      </div>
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
        Pattern <code>{series.pattern}</code>, padding {series.seqPadding} and restart cycle {series.restartCycle} cannot change once a number is issued.
      </p>
      <Field label="Name">
        <input value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Maximum length">
        <input type="number" min={8} max={100} value={maxLength} onChange={(e) => setMaxLength(clampInt(e.target.value, 8, 100))} />
      </Field>
      <Checkbox label="Active" checked={active} onChange={setActive} />
      <ErrorAlert error={save.error} />
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : 'Save'}
        </button>
      </div>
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
      {loading && <Spinner />}
      <ErrorAlert error={error} />
      {data && !loading && (
        <p>
          Next number: <strong className="mono">{data.nextNumber}</strong> <span className="muted small">(not reserved)</span>
        </p>
      )}
    </div>
  );
}

function clampInt(raw: string, min: number, max: number): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min;
}
