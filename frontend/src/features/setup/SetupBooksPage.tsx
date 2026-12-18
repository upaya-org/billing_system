import { useCallback, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { SetupBooksInput } from '../../api/types';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { AuthShell } from '../../components/Brand';
import { ErrorAlert } from '../../components/Feedback';
import { useToast } from '../../components/Toast';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { useReference } from '../reference/ReferenceProvider';
import { count } from '../../lib/text';

/** Open the books, once per tenant (POST /v1/ledger/setup). Currency and precision lock at the first posting. */
export default function SetupBooksPage() {
  useDocumentTitle('Open the books');
  const { refresh } = useReference();
  const notify = useToast();
  const [form, setForm] = useState<SetupBooksInput>({ name: '', baseCurrency: 'LKR', loadBaseChart: true });
  const setup = useMutation(useCallback((input: SetupBooksInput, key: string) => ledgerApi.setupBooks(input, key), []));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const result = await setup.run({ ...form, name: form.name.trim() });
    if (result) {
      notify(`Books opened in ${result.baseCurrency} with ${count(result.accounts, 'account')}.`);
      refresh();
    }
  };

  return (
    <AuthShell
      title="Open the books"
      intro="One-time set-up for this company. The base currency and decimal places cannot change after the first posting."
    >
      <form className="form" onSubmit={submit}>
        <Field label="Company name in the books" error={setup.error?.fieldErrors.name}>
          <input value={form.name} maxLength={200} required onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Base currency" hint="LKR for the Sri Lanka pilot, NPR for Nepal. Two decimals for both.">
          <select
            value={form.baseCurrency}
            onChange={(e) => setForm({ ...form, baseCurrency: e.target.value as SetupBooksInput['baseCurrency'] })}
          >
            <option value="LKR">LKR · Sri Lankan rupee</option>
            <option value="NPR">NPR · Nepalese rupee</option>
          </select>
        </Field>
        <Checkbox
          label="Load the base chart of accounts and account roles (recommended)"
          checked={form.loadBaseChart}
          onChange={(v) => setForm({ ...form, loadBaseChart: v })}
        />
        <ErrorAlert error={setup.error} />
        <Button type="submit" variant="primary" block disabled={setup.pending}>
          {setup.pending ? 'Opening…' : 'Open the books'}
        </Button>
      </form>
    </AuthShell>
  );
}
