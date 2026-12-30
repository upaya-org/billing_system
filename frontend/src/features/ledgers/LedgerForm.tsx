import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { Account, CreateAccountInput, UpdateAccountInput } from '../../api/types';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Alert, ErrorAlert } from '../../components/Feedback';
import { useToast } from '../../components/Toast';
import { useMutation } from '../../hooks/useMutation';
import { useReference } from '../reference/ReferenceProvider';
import { flattenGroups } from './groupTree';
import { ModalActions } from '../../components/Modal';

interface FormState {
  code: string;
  name: string;
  groupId: string;
  subLedgerTypeId: string;
  isControl: boolean;
  isCash: boolean;
  isBank: boolean;
  isContra: boolean;
  /** null = the server default (false for control accounts, PR-20). */
  manualPostingAllowed: boolean | null;
  /** null = the server default (false for cash accounts, FR-RP-7). */
  allowNegative: boolean | null;
  active: boolean;
}

const fromAccount = (a: Account | null): FormState => ({
  code: a?.code ?? '',
  name: a?.name ?? '',
  groupId: a?.groupId ?? '',
  subLedgerTypeId: a?.subLedgerTypeId ?? '',
  isControl: a?.isControl ?? false,
  isCash: a?.isCash ?? false,
  isBank: a?.isBank ?? false,
  isContra: a?.isContra ?? false,
  manualPostingAllowed: a ? a.manualPostingAllowed : null,
  allowNegative: a ? a.allowNegative : null,
  active: a?.active ?? true,
});

/** Create or edit an account. Edits send only changed fields plus rowVersion (optimistic locking). */
export function LedgerForm({ account, onDone }: { account: Account | null; onDone: () => void }) {
  const { groups, subLedgerTypes, refresh } = useReference();
  const notify = useToast();
  const [form, setForm] = useState<FormState>(() => fromAccount(account));
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));
  const tree = useMemo(() => flattenGroups(groups.filter((g) => g.active || g.id === form.groupId)), [groups, form.groupId]);
  const locked = account?.hasPostings ?? false;

  const save = useMutation(
    useCallback(
      (body: CreateAccountInput | UpdateAccountInput, key: string) =>
        account ? ledgerApi.updateAccount(account.id, body as UpdateAccountInput) : ledgerApi.createAccount(body as CreateAccountInput, key),
      [account],
    ),
  );

  const effectiveManual = form.manualPostingAllowed ?? !form.isControl;
  const effectiveNegative = form.allowNegative ?? !form.isCash;
  const cashAndBank = form.isCash && form.isBank;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (cashAndBank) return;
    const body = account ? diff(account, form) : toCreate(form);
    if (account && Object.keys(body).length === 1) {
      onDone(); // only rowVersion: nothing changed
      return;
    }
    const saved = await save.run(body);
    if (saved) {
      notify(account ? `Account ${saved.code} saved.` : `Account ${saved.code} created.`);
      refresh();
      onDone();
    }
  };

  const fe = save.error?.fieldErrors ?? {};
  return (
    <form className="form" onSubmit={submit}>
      <div className="grid-2">
        <Field label="Ledger Code" error={fe.code} hint="1 to 20 characters, no spaces">
          <input value={form.code} maxLength={20} pattern="\S+" required onChange={(e) => set('code', e.target.value)} />
        </Field>
        <Field label="Name" error={fe.name}>
          <input value={form.name} maxLength={200} required onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Account Group" error={fe.groupId} hint={locked ? 'Posted ledgers can move only within the same account type.' : undefined}>
          <select value={form.groupId} required onChange={(e) => set('groupId', e.target.value)}>
            <option value="">Select an account group</option>
            {tree.map(({ group, depth }) => (
              <option key={group.id} value={group.id}>
                {'  '.repeat(depth)}
                {group.code} · {group.name} ({group.nature})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Sub Ledger Type" error={fe.subLedgerTypeId} hint={locked ? 'Locked after the first posting.' : 'Postings then need a sub ledger of this type.'}>
          <select value={form.subLedgerTypeId} disabled={locked} onChange={(e) => set('subLedgerTypeId', e.target.value)}>
            <option value="">None</option>
            {subLedgerTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <fieldset className="checks">
        <legend>Behaviour</legend>
        <Checkbox label="Control Account" checked={form.isControl} onChange={(v) => set('isControl', v)} />
        <Checkbox label="Cash Account" checked={form.isCash} onChange={(v) => set('isCash', v)} />
        <Checkbox label="Bank Account" checked={form.isBank} onChange={(v) => set('isBank', v)} />
        <Checkbox label="Contra Account" checked={form.isContra} onChange={(v) => set('isContra', v)} />
        <Checkbox label="Manual Journals Allowed" checked={effectiveManual} onChange={(v) => set('manualPostingAllowed', v)} />
        <Checkbox label="Balance May Go Negative" checked={effectiveNegative} onChange={(v) => set('allowNegative', v)} />
        {account && <Checkbox label="Active" checked={form.active} disabled={account.isSystem && account.active} onChange={(v) => set('active', v)} />}
      </fieldset>
      {cashAndBank && <Alert tone="error">A ledger is cash or bank, not both.</Alert>}
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={save.pending || cashAndBank}>
          {save.pending ? 'Saving…' : account ? 'Save' : 'Create'}
        </Button>
      </ModalActions>
    </form>
  );
}

function toCreate(f: FormState): CreateAccountInput {
  return {
    code: f.code.trim(),
    name: f.name.trim(),
    groupId: f.groupId,
    subLedgerTypeId: f.subLedgerTypeId || null,
    isControl: f.isControl,
    isCash: f.isCash,
    isBank: f.isBank,
    isContra: f.isContra,
    ...(f.manualPostingAllowed === null ? {} : { manualPostingAllowed: f.manualPostingAllowed }),
    ...(f.allowNegative === null ? {} : { allowNegative: f.allowNegative }),
  };
}

function diff(a: Account, f: FormState): UpdateAccountInput {
  const out: UpdateAccountInput = { rowVersion: a.rowVersion };
  const code = f.code.trim();
  const name = f.name.trim();
  if (code !== a.code) out.code = code;
  if (name !== a.name) out.name = name;
  if (f.groupId !== a.groupId) out.groupId = f.groupId;
  if ((f.subLedgerTypeId || null) !== a.subLedgerTypeId) out.subLedgerTypeId = f.subLedgerTypeId || null;
  if (f.isControl !== a.isControl) out.isControl = f.isControl;
  if (f.isCash !== a.isCash) out.isCash = f.isCash;
  if (f.isBank !== a.isBank) out.isBank = f.isBank;
  if (f.isContra !== a.isContra) out.isContra = f.isContra;
  if (f.manualPostingAllowed !== null && f.manualPostingAllowed !== a.manualPostingAllowed) out.manualPostingAllowed = f.manualPostingAllowed;
  if (f.allowNegative !== null && f.allowNegative !== a.allowNegative) out.allowNegative = f.allowNegative;
  if (f.active !== a.active) out.active = f.active;
  return out;
}
