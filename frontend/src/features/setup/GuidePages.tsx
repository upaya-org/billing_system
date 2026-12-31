import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import { setupApi, type BillingLists } from '../../api/setup';
import { Button, ButtonLink } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Alert, ErrorAlert, Loading, PageHeader } from '../../components/Feedback';
import { Card } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { useReference } from '../reference/ReferenceProvider';
import { useSetup } from './context';

type Node = { code: string; name: string };
const blank = (): Node => ({ code: '', name: '' });

/** Step 4: "Do you group your lines of business under divisions?", then the segments (POST /v1/setup/segments). */
export function SegmentsStep() {
  useDocumentTitle('Business segments');
  const { reference, refresh } = useReference();
  const notify = useToast();
  const navigate = useNavigate();
  const existing = reference.segments;
  const [divisions, setDivisions] = useState(false);
  const [division, setDivision] = useState<Node>(blank);
  const [segments, setSegments] = useState<Node[]>([blank()]);
  const save = useMutation(
    useCallback((body: Parameters<typeof setupApi.segments>[0], key: string) => setupApi.segments(body, key), []),
  );
  const fe = save.error?.fieldErrors ?? {};

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const rows = segments.map((s) => ({ code: s.code.trim(), name: s.name.trim() })).filter((s) => s.code || s.name);
    const done = await save.run({ divisions, division: divisions ? { code: division.code.trim(), name: division.name.trim() } : undefined, segments: rows });
    if (done) {
      notify(rows.length === 1 ? 'Business segment saved.' : `${rows.length} business segments saved.`);
      refresh();
      setSegments([blank()]);
      navigate('/setup/branches');
    }
  };
  const set = (i: number, patch: Partial<Node>) => setSegments((all) => all.map((s, n) => (n === i ? { ...s, ...patch } : s)));

  return (
    <>
      <PageHeader title="Business segments">Your lines of business. Every invoice belongs to one.</PageHeader>
      {existing.length > 0 && (
        <Alert tone="success" title="Already set up">
          {existing.map((s) => `${s.code} · ${s.name}`).join(', ')}. Add more below, or rename and switch them off on Hierarchy Nodes.
        </Alert>
      )}
      <form className="form" onSubmit={submit} noValidate>
        <Card>
          <fieldset className="choices" data-setup="segments.divisions">
            <legend className="field-label">Do you group your lines of business under divisions?</legend>
            <label className="choice">
              <input type="radio" name="divisions" checked={!divisions} onChange={() => setDivisions(false)} />
              <span>No (suggested). One level: Business Segment.</span>
            </label>
            <label className="choice">
              <input type="radio" name="divisions" checked={divisions} onChange={() => setDivisions(true)} />
              <span>Yes. Two levels: Division, then Business Segment.</span>
            </label>
          </fieldset>
          {divisions && (
            <div className="grid-2">
              <Field label="Division code *" setup="segments.division-code" error={fe['division.code']}>
                <input value={division.code} maxLength={20} required onChange={(e) => setDivision({ ...division, code: e.target.value })} />
              </Field>
              <Field label="Division name *" setup="segments.division-name" error={fe['division.name']}>
                <input value={division.name} maxLength={200} required onChange={(e) => setDivision({ ...division, name: e.target.value })} />
              </Field>
            </div>
          )}
          {segments.map((s, i) => (
            <div className="grid-2" key={i}>
              <Field label={i === 0 ? 'Segment code *' : 'Segment code'} setup={i === 0 ? 'segments.code' : undefined} example={i === 1 ? 'e.g. CONTRACT' : i === 2 ? 'e.g. ONDEMAND' : undefined} error={fe[`segments.${i}.code`]}>
                <input value={s.code} maxLength={20} required={i === 0} onChange={(e) => set(i, { code: e.target.value })} />
              </Field>
              <Field label={i === 0 ? 'Segment name *' : 'Segment name'} setup={i === 0 ? 'segments.name' : undefined} example={i === 1 ? 'e.g. Contractual' : i === 2 ? 'e.g. On-demand' : undefined} error={fe[`segments.${i}.name`]}>
                <input value={s.name} maxLength={200} required={i === 0} onChange={(e) => set(i, { name: e.target.value })} />
              </Field>
            </div>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setSegments((all) => [...all, blank()])} disabled={segments.length >= 20}>
            Add another segment
          </Button>
        </Card>
        <Alert tone="warning">Divisions can't be added above segments after the first posting. Segments can be renamed or switched off, not deleted.</Alert>
        <ErrorAlert error={save.error} />
        <div className="actions">
          <Button type="submit" variant="primary" data-setup="segments.save" disabled={save.pending}>
            {save.pending ? 'Saving…' : 'Save segments'}
          </Button>
        </div>
      </form>
    </>
  );
}

/** Step 7: VAT (always) and, in Sri Lanka, SSCL; the codes, rates and ledgers follow (POST /v1/setup/taxes). */
export function TaxesStep() {
  useDocumentTitle('Taxes');
  const { status } = useSetup();
  const notify = useToast();
  const navigate = useNavigate();
  const lk = status?.country === 'LK';
  const years = useAsync(useCallback((s: AbortSignal) => ledgerApi.listFiscalYears(s), []));
  const [sscl, setSscl] = useState<boolean | null>(null);
  const [from, setFrom] = useState('');
  const save = useMutation(useCallback((body: { sscl: boolean; effectiveFrom: string }, key: string) => setupApi.taxes(body, key), []));

  // The rates apply from the start of the fiscal year that contains today.
  useEffect(() => {
    if (from || !years.data) return;
    const today = new Date().toISOString().slice(0, 10);
    const fy = years.data.find((y) => !y.isOpening && y.startDate <= today && today <= y.endDate) ?? years.data.find((y) => !y.isOpening);
    if (fy) setFrom(fy.startDate);
  }, [years.data, from]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save.run({ sscl: lk && sscl === true, effectiveFrom: from })) {
      notify('Taxes set up.');
      navigate('/setup/services');
    }
  };
  const ready = !!from && (!lk || sscl !== null);
  return (
    <>
      <PageHeader title="Taxes">Setup supports VAT-registered businesses only. VAT can't be left out.</PageHeader>
      <form className="form" onSubmit={submit} noValidate>
        <Card>
          <dl className="details">
            <dt>VAT rate</dt>
            <dd>{lk ? '18%' : '13%'}</dd>
            <dt>Name on bills</dt>
            <dd>{lk ? 'VAT, and SSCL when registered' : 'VAT'}</dd>
          </dl>
          {lk && (
            <fieldset className="choices" data-setup="taxes.sscl">
              <legend className="field-label">Are you registered for SSCL (Social Security Contribution Levy)? *</legend>
              <label className="choice">
                <input type="radio" name="sscl" checked={sscl === true} onChange={() => setSscl(true)} />
                <span>Yes, 2.5%. VAT is then charged on the amount including SSCL.</span>
              </label>
              <label className="choice">
                <input type="radio" name="sscl" checked={sscl === false} onChange={() => setSscl(false)} />
                <span>No</span>
              </label>
            </fieldset>
          )}
          <Field label="Rates apply from *" setup="taxes.from" error={save.error?.fieldErrors.effectiveFrom}>
            <input type="date" value={from} required onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <p className="muted small">Also made: an exempt and a zero-rated VAT code at 0%, and the links to the tax ledgers.</p>
        </Card>
        <Alert tone="warning">A saved rate can't be edited or deleted. A new rate is added with a new start date.</Alert>
        <ErrorAlert error={save.error ?? years.error} />
        <div className="actions">
          <Button type="submit" variant="primary" data-setup="taxes.save" disabled={!ready || save.pending}>
            {save.pending ? 'Saving…' : 'Set up taxes'}
          </Button>
        </div>
      </form>
    </>
  );
}

/** Step 10: the seeded reasons and payment modes; untick what isn't needed, then confirm. */
export function BillingListsStep() {
  useDocumentTitle('Reason codes and payment modes');
  const notify = useToast();
  const navigate = useNavigate();
  // Loading seeds the lists when missing (cfg.seed_billing_lists); it does not confirm them.
  const lists = useAsync(useCallback(() => setupApi.billingLists({}, crypto.randomUUID()), []));
  const [active, setActive] = useState<Record<string, boolean>>({});
  const save = useMutation(useCallback((body: Parameters<typeof setupApi.billingLists>[0], key: string) => setupApi.billingLists(body, key), []));

  if (lists.loading) return <Loading />;
  if (lists.error || !lists.data) return <ErrorAlert error={lists.error} onRetry={lists.reload} />;
  const data: BillingLists = lists.data;
  const on = (id: string, was: boolean) => active[id] ?? was;
  const changed = <T extends { id: string; active: boolean }>(rows: T[]) => rows.filter((r) => on(r.id, r.active) !== r.active).map((r) => ({ id: r.id, active: on(r.id, r.active) }));

  const confirm = async () => {
    const r = await save.run({ reasons: changed(data.reasons), paymentModes: changed(data.paymentModes), confirm: true });
    if (r) {
      notify('Reason codes and payment modes confirmed.');
      navigate('/admin/approval-rules');
    }
  };
  return (
    <>
      <PageHeader title="Reason codes and payment modes">Both lists come filled in. Untick what you don't need, add your own, then confirm.</PageHeader>
      <div className="grid-2">
        <Card title="Reasons" actions={<ButtonLink size="sm" variant="ghost" to="/setup/reason-codes">Add a reason</ButtonLink>}>
          <fieldset className="choices" data-setup="lists.reasons" aria-label="Reasons">
            {data.reasons.map((r) => (
              <Checkbox key={r.id} label={r.name} hint={r.appliesTo.map((a) => a.toLowerCase().replace(/_/g, ' ')).join(', ')} checked={on(r.id, r.active)} onChange={(v) => setActive({ ...active, [r.id]: v })} />
            ))}
          </fieldset>
        </Card>
        <Card title="Payment modes" actions={<ButtonLink size="sm" variant="ghost" to="/setup/payment-modes">Add a payment mode</ButtonLink>}>
          <fieldset className="choices" data-setup="lists.modes" aria-label="Payment modes">
            {data.paymentModes.map((m) => (
              <Checkbox key={m.id} label={m.name} checked={on(m.id, m.active)} onChange={(v) => setActive({ ...active, [m.id]: v })} />
            ))}
          </fieldset>
        </Card>
      </div>
      <ErrorAlert error={save.error} />
      <div className="actions">
        <Button variant="primary" data-setup="lists.save" disabled={save.pending} onClick={() => void confirm()}>
          {save.pending ? 'Saving…' : 'These are right'}
        </Button>
      </div>
    </>
  );
}
