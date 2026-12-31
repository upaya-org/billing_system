import { useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { NumberDefaultsInput, NumberDefaultsPreview } from '../../api/types';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Alert, ErrorAlert } from '../../components/Feedback';
import { Card, Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useMutation } from '../../hooks/useMutation';
import { voucherTypeLabel } from '../../lib/voucherTypes';
import { useReference } from '../reference/ReferenceProvider';

/**
 * "Create all series" (setup spec step 9): every document type for every active branch in the
 * country's style. The user sees the first number of each, then confirms; existing series stay.
 */
export function NumberDefaultsPanel({ onCreated }: { onCreated: () => void }) {
  const notify = useToast();
  const { book, reference } = useReference();
  const nepal = book?.baseCurrency === 'NPR';
  const branches = reference.branches.filter((b) => b.active);
  const [companyCode, setCompanyCode] = useState('');
  const [codes, setCodes] = useState<Record<string, string>>(() => Object.fromEntries(branches.map((b) => [b.id, b.code])));
  const [startAt, setStartAt] = useState('');
  const [preview, setPreview] = useState<NumberDefaultsPreview | null>(null);

  const input = (): NumberDefaultsInput => ({
    ...(nepal ? { companyCode: companyCode.trim() } : {}),
    branchCodes: nepal ? {} : Object.fromEntries(Object.entries(codes).map(([b, c]) => [b, c.trim()])),
    startAt: Number(startAt || '1'),
  });
  const show = useMutation((body: NumberDefaultsInput) => ledgerApi.previewNumberDefaults(body));
  const create = useMutation((body: NumberDefaultsInput, key: string) => ledgerApi.createNumberDefaults(body, key));
  const fe = { ...show.error?.fieldErrors, ...create.error?.fieldErrors };

  const onPreview = async (e: FormEvent) => {
    e.preventDefault();
    const p = await show.run(input());
    if (p) setPreview(p);
  };
  const onConfirm = async () => {
    const r = await create.run(input());
    if (r) {
      notify(r.created ? `${r.created} series created; ${r.kept} kept as they were.` : 'Every series already exists.');
      setPreview(null);
      onCreated();
    }
  };
  const missing = preview?.items.filter((i) => !i.exists).length ?? 0;
  const badRows = preview?.items.some((i) => i.problem) ?? false;

  return (
    <Card title="Create all series">
      <p className="muted">
        One series for every document in every active branch, {nepal ? 'restarting each fiscal year' : 'never restarting'}. Existing series are kept.
        The format can't change after the first number is used.
      </p>
      <form className="form" onSubmit={onPreview} noValidate>
        <div className="grid-2">
          {nepal ? (
            <Field label="Company short code *" hint="Letters and digits, printed on every number: UCC-SI/0000001/83-84" error={fe.companyCode}>
              <input value={companyCode} maxLength={15} placeholder="UCC" required data-setup="company-code" onChange={(e) => setCompanyCode(e.target.value)} />
            </Field>
          ) : (
            branches.map((b) => (
              <Field key={b.id} label={`Invoice code, ${b.name} *`} hint="Letters and digits, at most 14: 26DEC_CMBT_00001" error={fe[`branchCodes.${b.id}`]}>
                <input
                  value={codes[b.id] ?? ''}
                  maxLength={14}
                  placeholder="CMB"
                  required
                  data-setup="invoice-code"
                  onChange={(e) => setCodes({ ...codes, [b.id]: e.target.value })}
                />
              </Field>
            ))
          )}
          <Field label="Next invoice number" hint="Only when moving from another system. Empty starts at 1." error={fe.startAt}>
            <input inputMode="numeric" pattern="[0-9]*" value={startAt} placeholder="1" onChange={(e) => setStartAt(e.target.value.replace(/\D/g, ''))} />
          </Field>
        </div>
        <ErrorAlert error={show.error} />
        <div className="actions">
          <Button type="submit" disabled={show.pending || branches.length === 0}>
            {show.pending ? 'Working…' : 'Show the first numbers'}
          </Button>
        </div>
      </form>
      {branches.length === 0 && <Alert tone="info">Add a branch first.</Alert>}
      {preview && (
        <>
          {preview.problem && <Alert tone="warning">{preview.problem}</Alert>}
          <Table>
            <thead>
              <tr>
                <th scope="col">Branch</th>
                <th scope="col">Document</th>
                <th scope="col">First Number</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {preview.items.map((i) => (
                <tr key={`${i.branchId}-${i.voucherType}-${i.variant}`}>
                  <td>{i.branchCode}</td>
                  <td>{i.document || voucherTypeLabel(i.voucherType)}</td>
                  <td>
                    <code>{i.firstNumber ?? '—'}</code>
                    {i.problem && <div className="field-error small">{i.problem}</div>}
                  </td>
                  <td>{i.exists ? 'Exists, kept' : 'New'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <ErrorAlert error={create.error} />
          <div className="actions">
            <Button variant="primary" disabled={create.pending || badRows} onClick={() => void onConfirm()}>
              {create.pending ? 'Creating…' : missing ? `Confirm and create ${missing} series` : 'Confirm'}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
