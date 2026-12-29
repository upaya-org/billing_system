import { Fragment, useCallback, useState, type FormEvent } from 'react';
import { configurationApi, type Company } from '../../api/configuration';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button } from '../../components/Button';
import { Alert, ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { Card } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { displayValue, FieldControl, toApiValue, toFormValue, useRefOptions, type FormValues } from './masterFields';
import type { MasterField } from './masterSpecs';

const FIELDS: MasterField[] = [
  { key: 'name', label: 'Legal name', kind: 'text', required: true, maxLength: 200 },
  { key: 'registrationNo', label: 'Registration number', kind: 'text', maxLength: 50 },
  { key: 'taxRegistrationNo', label: 'Tax registration number', kind: 'text', required: true, maxLength: 50 },
  { key: 'exciseNo', label: 'Excise number', kind: 'text', maxLength: 50 },
  { key: 'address', label: 'Address', kind: 'textarea', required: true },
  { key: 'phone', label: 'Mobile', kind: 'text', maxLength: 30 },
  { key: 'landline', label: 'Landline', kind: 'text', maxLength: 30 },
  { key: 'email', label: 'Email', kind: 'text', maxLength: 200 },
  { key: 'billPrefix', label: 'Bill number prefix', kind: 'text', required: true, maxLength: 40 },
  { key: 'country', label: 'Country', kind: 'text', required: true, maxLength: 2, hint: 'Two letters, such as LK or NP.' },
  { key: 'baseCurrency', label: 'Base currency', kind: 'text', required: true, maxLength: 3, hint: 'Three letters, such as LKR.' },
  { key: 'timezone', label: 'Time zone', kind: 'text', required: true, maxLength: 60, hint: 'Such as Asia/Colombo.' },
  { key: 'calendar', label: 'Calendar', kind: 'enum', options: ['GREGORIAN', 'BIKRAM_SAMBAT'] },
  { key: 'qtyDecimals', label: 'Quantity decimals', kind: 'int' },
  { key: 'rateDecimals', label: 'Rate decimals', kind: 'int' },
  { key: 'openingDays', label: 'Opening days', kind: 'int', hint: 'Days of the week as a bit mask (127: every day).' },
  { key: 'multiBranch', label: 'More than one branch', kind: 'bool' },
  { key: 'branchWiseCustomer', label: 'Customers per branch', kind: 'bool' },
  { key: 'businessWiseCustomer', label: 'Customers per business', kind: 'bool' },
  { key: 'ledgerSubLedgers', label: 'Sub-ledgers on ledger accounts', kind: 'bool' },
];

/** Setup > Company: the one company profile (GET/PUT /v1/configuration/company). */
export default function CompanyPage() {
  useDocumentTitle('Company');
  const company = useAsync(
    useCallback(
      (s: AbortSignal) =>
        configurationApi.getCompany(s).catch((e: { status?: number }) => {
          if (e.status === 404) return null; // not created yet
          throw e;
        }),
      [],
    ),
  );
  if (company.loading) return <Loading />;
  if (company.error) return <ErrorAlert error={company.error} onRetry={company.reload} />;
  return <CompanyForm key={String(company.data?.rowVersion ?? 0)} company={company.data ?? null} onSaved={company.setData} />;
}

function CompanyForm({ company, onSaved }: { company: Company | null; onSaved: (c: Company) => void }) {
  const { can } = useAuth();
  const notify = useToast();
  const refs = useRefOptions([]);
  const readOnly = !can(P.CompanyManage);
  const [values, setValues] = useState<FormValues>(() =>
    Object.fromEntries(FIELDS.map((f) => [f.key, toFormValue(f, company?.[f.key] ?? (f.kind === 'bool' ? false : undefined))])),
  );
  const save = useMutation(useCallback((body: Company) => configurationApi.putCompany(body), []));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = {};
    for (const f of FIELDS) {
      const v = toApiValue(f, values[f.key]!);
      if (v !== null || company) body[f.key] = v;
    }
    if (company) body.rowVersion = company.rowVersion;
    const saved = await save.run(body);
    if (saved) {
      notify('Company profile saved.');
      onSaved(saved);
    }
  };

  const fe = save.error?.fieldErrors ?? {};
  return (
    <>
      <PageHeader title="Company">Printed on every bill and tax return.</PageHeader>
      {!company && <Alert tone="info">{readOnly ? 'No company profile yet.' : 'No company profile yet. Fill this in to create it.'}</Alert>}
      {readOnly ? (
        // People who can only view see plain text, not disabled inputs (UI rules, Settings pattern).
        company && (
          <Card>
            <dl className="details">
              {FIELDS.map((f) => (
                <Fragment key={f.key}>
                  <dt>{f.label}</dt>
                  <dd>{displayValue(f, company[f.key], refs, 2)}</dd>
                </Fragment>
              ))}
            </dl>
          </Card>
        )
      ) : (
        <form className="form" onSubmit={submit}>
          <Card>
            <div className="form-grid">
              {FIELDS.map((f) => (
                <FieldControl
                  key={f.key}
                  field={f}
                  value={values[f.key]!}
                  refs={refs}
                  error={fe[f.key]}
                  onChange={(v) => setValues((prev) => ({ ...prev, [f.key]: v }))}
                />
              ))}
            </div>
          </Card>
          <ErrorAlert error={save.error} />
          <div className="actions sticky-actions">
            <Button type="submit" variant="primary" disabled={save.pending}>
              {save.pending ? 'Saving…' : company ? 'Save' : 'Create company profile'}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
