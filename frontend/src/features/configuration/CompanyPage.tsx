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
  { key: 'name', label: 'Legal Name', kind: 'text', required: true, maxLength: 200 },
  { key: 'registrationNo', label: 'Registration Number', kind: 'text', maxLength: 50 },
  { key: 'taxRegistrationNo', label: 'Tax Registration Number', kind: 'text', required: true, maxLength: 50 },
  { key: 'exciseNo', label: 'Excise Number', kind: 'text', maxLength: 50 },
  { key: 'address', label: 'Address', kind: 'textarea', required: true },
  { key: 'phone', label: 'Mobile', kind: 'text', maxLength: 30 },
  { key: 'landline', label: 'Landline', kind: 'text', maxLength: 30 },
  { key: 'email', label: 'Email', kind: 'text', maxLength: 200 },
  { key: 'country', label: 'Country', kind: 'text', required: true, maxLength: 2, hint: 'Two letters, such as LK or NP.' },
  { key: 'baseCurrency', label: 'Base Currency', kind: 'text', required: true, maxLength: 3, hint: 'Three letters, such as LKR.' },
  { key: 'timezone', label: 'Time Zone', kind: 'text', required: true, maxLength: 60, hint: 'Such as Asia/Colombo.' },
  { key: 'calendar', label: 'Calendar', kind: 'enum', options: ['GREGORIAN', 'BIKRAM_SAMBAT'] },
  { key: 'qtyDecimals', label: 'Quantity Decimals', kind: 'int' },
  { key: 'rateDecimals', label: 'Rate Decimals', kind: 'int' },
  { key: 'openingDays', label: 'Opening Days', kind: 'int', hint: 'Days of the week as a bit mask (127: every day).' },
  // Bill Number Prefix and "More than one branch" are gone (spec steps 1, 5): a second branch turns multi_branch on.
  { key: 'branchWiseCustomer', label: 'Customers per branch', kind: 'bool' },
  { key: 'businessWiseCustomer', label: 'Customers per business', kind: 'bool' },
  { key: 'ledgerSubLedgers', label: 'Sub ledgers on ledgers', kind: 'bool' },
];

const PLACEHOLDERS = new Set(['New company', 'New company address', '000000000']);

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
    Object.fromEntries(
      FIELDS.map((f) => {
        const v = company?.[f.key];
        // The install's placeholders (install.ts) show as empty boxes, so the examples show instead.
        return [f.key, toFormValue(f, PLACEHOLDERS.has(String(v)) ? undefined : (v ?? (f.kind === 'bool' ? false : undefined)))];
      }),
    ),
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
                  setup={`company.${f.key}`}
                  onChange={(v) => setValues((prev) => ({ ...prev, [f.key]: v }))}
                />
              ))}
            </div>
          </Card>
          <ErrorAlert error={save.error} />
          <div className="actions sticky-actions">
            <Button type="submit" variant="primary" data-setup="company.save" disabled={save.pending}>
              {save.pending ? 'Saving…' : company ? 'Save' : 'Create company profile'}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
