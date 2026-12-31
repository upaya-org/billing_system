import { useCallback, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { configurationApi, type Party, type PartyInput, type PartyKind, type RegistrationStatus } from '../../api/configuration';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { EmptyState, ErrorAlert, Loading, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { EMPTY } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';

const KIND = {
  customers: { title: 'Customers', one: 'Customer', manage: P.CustomersManage },
  vendors: { title: 'Vendors', one: 'Vendor', manage: P.VendorsManage },
} as const;

/**
 * Customers and vendors (QA plan 1a): legal name, TIN, VAT status, address and phone, which
 * the tax invoice prints. Each one is also its sub-ledger; the code is the sub-ledger code.
 * The server checks the TIN against the pack's pattern (9 digits for Sri Lanka and Nepal).
 */
export default function PartiesPage({ kind }: { kind: PartyKind }) {
  const k = KIND[kind];
  useDocumentTitle(k.title);
  const { scale } = useReference();
  const { can } = useAuth();
  const [params] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<Party | 'new' | null>(null);
  const q = useDebouncedValue(search.trim(), 300);

  const list = useAsync(
    useCallback(
      (signal: AbortSignal) => configurationApi.listParties(kind, { q: q || undefined, active: showInactive ? undefined : 'true' }, signal),
      [kind, q, showInactive],
    ),
  );
  const items = list.data?.items ?? [];
  const canManage = can(k.manage);

  return (
    <>
      <PageHeader
        title={k.title}
        actions={
          canManage && (
            <Button variant="primary" data-setup={`${kind}.new`} onClick={() => setEditing('new')}>
              Create {k.one}
            </Button>
          )
        }
      />
      <div className="toolbar">
        <Field label="Search">
          <input type="search" value={search} placeholder="Code, name or TIN" onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          <span>Show Inactive</span>
        </label>
      </div>

      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.loading && !list.data && <Loading />}
      {items.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Code</th>
              <th scope="col">Legal Name</th>
              <th scope="col">TIN</th>
              <th scope="col">VAT Status</th>
              <th scope="col">Phone</th>
              <th scope="col" className="num">Unpaid</th>
              <th scope="col" className="num">Advances</th>
              <th scope="col">Status</th>
              {canManage && (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id} className={p.active ? undefined : 'row-inactive'}>
                <td className="id">{p.code}</td>
                <td>
                  {p.legalName}
                  {p.tradeName && <div className="muted">{p.tradeName}</div>}
                </td>
                <td className="id">{p.taxId ?? EMPTY}</td>
                <td>{p.registrationStatus === 'Registered' ? 'Registered' : 'Not registered'}</td>
                <td>{p.phone ?? EMPTY}</td>
                <td className="num">{formatAmount(p.unpaid, scale)}</td>
                <td className="num">{formatAmount(p.advances, scale)}</td>
                <td>
                  <StatusBadge status={p.active ? 'Active' : 'Inactive'} />
                </td>
                {canManage && (
                  <td className="row-actions">
                    <Button size="sm" onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!list.loading && !list.error && items.length === 0 && (
        <EmptyState
          action={canManage && !q && <Button onClick={() => setEditing('new')}>Create {k.one}</Button>}
        >
          {q ? `No ${k.title.toLowerCase()} match.` : `No ${k.title.toLowerCase()} yet.`}
        </EmptyState>
      )}

      <Modal wide open={editing !== null} title={editing === 'new' ? `Create ${k.one}` : `Edit ${editing?.code ?? ''}`} onClose={() => setEditing(null)}>
        {editing !== null && (
          <PartyForm
            kind={kind}
            party={editing === 'new' ? null : editing}
            onDone={() => {
              setEditing(null);
              list.reload();
            }}
          />
        )}
      </Modal>
    </>
  );
}

const text = (v: string) => v.trim() || null;
const days = (v: string) => (v.trim() === '' ? null : Number(v));

function PartyForm({ kind, party, onDone }: { kind: PartyKind; party: Party | null; onDone: () => void }) {
  const notify = useToast();
  const [code, setCode] = useState(party?.code ?? '');
  const [legalName, setLegalName] = useState(party?.legalName ?? '');
  const [tradeName, setTradeName] = useState(party?.tradeName ?? '');
  const [taxId, setTaxId] = useState(party?.taxId ?? '');
  const vatNumber = party?.vatNumber ?? ''; // hidden (spec step 6): kept as stored
  const [status, setStatus] = useState<RegistrationStatus>(party?.registrationStatus ?? 'Unregistered');
  const [address, setAddress] = useState(party?.address ?? '');
  const [phone, setPhone] = useState(party?.phone ?? '');
  const [email, setEmail] = useState(party?.email ?? '');
  const creditLimit = party?.creditLimit ?? ''; // hidden (spec step 6): kept as stored
  const [termDays, setTermDays] = useState(String((kind === 'customers' ? party?.creditDays : party?.paymentDays) ?? ''));
  const [active, setActive] = useState(party?.active ?? true);

  const save = useMutation(
    useCallback(
      (body: PartyInput, key: string) =>
        party
          ? configurationApi.updateParty(kind, party.id, { ...body, rowVersion: party.rowVersion })
          : configurationApi.createParty(kind, { ...body, code: code.trim(), legalName: legalName.trim() }, key),
      [kind, party, code, legalName],
    ),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: PartyInput = {
      legalName: legalName.trim(),
      tradeName: text(tradeName),
      taxId: text(taxId),
      vatNumber: text(vatNumber),
      registrationStatus: status,
      address: text(address),
      phone: text(phone),
      email: text(email),
      active,
      ...(kind === 'customers' ? { creditLimit: text(creditLimit ?? ''), creditDays: days(termDays) } : { paymentDays: days(termDays) }),
    };
    const saved = await save.run(body);
    if (saved) {
      notify(`${KIND[kind].one} ${saved.code} saved.`);
      onDone();
    }
  };

  const fe = save.error?.fieldErrors ?? {};
  const tinRequired = status === 'Registered';
  return (
    <form className="form" onSubmit={submit}>
      <div className="form-grid">
        <Field label="Code" hint="The sub-ledger code; it cannot change later" error={fe.code} setup={`${kind}.code`}>
          <input value={code} maxLength={30} pattern="\S+" required disabled={Boolean(party)} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <Field label="Legal Name" hint="As on the VAT registration certificate" error={fe.legalName} setup={`${kind}.legalName`}>
          <input value={legalName} maxLength={200} required onChange={(e) => setLegalName(e.target.value)} />
        </Field>
        <Field label="Trade Name" error={fe.tradeName}>
          <input value={tradeName} maxLength={200} onChange={(e) => setTradeName(e.target.value)} />
        </Field>
        <Field label="VAT Status" error={fe.registrationStatus}>
          <select value={status} onChange={(e) => setStatus(e.target.value as RegistrationStatus)}>
            <option value="Unregistered">Not registered</option>
            <option value="Registered">VAT registered</option>
          </select>
        </Field>
        <Field label="TIN" hint="Tax identification number, 9 digits" error={fe.taxId} setup={`${kind}.taxId`}>
          <input value={taxId} maxLength={30} inputMode="numeric" required={tinRequired} onChange={(e) => setTaxId(e.target.value)} />
        </Field>
        <Field label="Phone" error={fe.phone} setup={`${kind}.phone`}>
          <input type="tel" value={phone} maxLength={50} required={!party || Boolean(party.phone)} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="Email" error={fe.email}>
          <input type="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label={kind === 'customers' ? 'Credit Days' : 'Payment Days'} error={fe[kind === 'customers' ? 'creditDays' : 'paymentDays']}>
          <input type="number" min={0} max={3650} value={termDays} onChange={(e) => setTermDays(e.target.value)} />
        </Field>
        <Field label="Address" className="span-2" hint={status === 'Registered' ? 'Required for a VAT-registered party.' : undefined} error={fe.address} setup={`${kind}.address`}>
          <textarea value={address} maxLength={2000} rows={2} required={status === 'Registered'} onChange={(e) => setAddress(e.target.value)} />
        </Field>
      </div>
      {party && <Checkbox label="Active" checked={active} onChange={setActive} />}
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" data-setup={`${kind}.save`} disabled={save.pending}>
          {save.pending ? 'Saving…' : party ? 'Save' : 'Create'}
        </Button>
      </ModalActions>
    </form>
  );
}
