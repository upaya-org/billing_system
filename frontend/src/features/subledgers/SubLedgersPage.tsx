import { useCallback, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { CreateSubLedgerInput, SubLedger, UpdateSubLedgerInput } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button, ButtonLink } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { EmptyState, ErrorAlert, LoadMore, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useCursorList } from '../../hooks/useCursorList';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { useReference } from '../reference/ReferenceProvider';
import { EMPTY } from '../../lib/dates';

/**
 * Sub-ledgers (PRD 3.5): one per customer, vendor, employee, branch or other party.
 * Customer and vendor sub-ledgers are created and edited under Sales > Customers and
 * Purchase > Vendors, which keep their TIN and address with them (QA plan 1a); here they
 * are looked up, and Employee / Other ones managed. Keyset-paged by code.
 */
const PARTY_PAGE: Record<string, { to: string; label: string }> = {
  CUSTOMER: { to: '/customers', label: 'Customers' },
  VENDOR: { to: '/vendors', label: 'Vendors' },
};
export default function SubLedgersPage() {
  useDocumentTitle('Sub Ledgers');
  const { subLedgerTypes, subLedgerTypeById, refresh } = useReference();
  const { can } = useAuth();
  const [typeId, setTypeId] = useState('');
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<SubLedger | 'new' | null>(null);
  const [addingType, setAddingType] = useState(false);
  const q = useDebouncedValue(search.trim(), 300);

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      ledgerApi.listSubLedgers({ typeId: typeId || undefined, q: q || undefined, active: showInactive ? undefined : true, cursor, limit: 100 }, signal),
    [typeId, q, showInactive],
  );
  const list = useCursorList<SubLedger>(fetchPage);
  const partyPage = (typeId: string) => PARTY_PAGE[subLedgerTypeById.get(typeId)?.code ?? ''];

  return (
    <>
      <PageHeader
        title="Sub Ledgers"
        actions={
          <>
            {can(P.ChartManage) && (
              <Button onClick={() => setAddingType(true)}>
                Create Sub Ledger Type
              </Button>
            )}
            {can(P.SubLedgersManage) && (
              <Button variant="primary" onClick={() => setEditing('new')}>
                Create Sub Ledger
              </Button>
            )}
          </>
        }
      />
      <div className="toolbar">
        <Field label="Ledger Type">
          <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">All Types</option>
            {subLedgerTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Search">
          <input type="search" value={search} placeholder="Code or name" onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          <span>Show Inactive</span>
        </label>
      </div>

      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.items.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Sub Ledger Code</th>
              <th scope="col">Sub Ledger Name</th>
              <th scope="col">Ledger Type</th>
              <th scope="col">External ref.</th>
              <th scope="col">Status</th>
              {can(P.SubLedgersManage) && (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {list.items.map((s) => (
              <tr key={s.id} className={s.active ? undefined : 'row-inactive'}>
                <td>{s.code}</td>
                <td>{s.name}</td>
                <td>{subLedgerTypeById.get(s.typeId)?.name ?? EMPTY}</td>
                <td className="muted">{s.externalRef}</td>
                <td><StatusBadge status={s.active ? "Active" : "Inactive"} /></td>
                {can(P.SubLedgersManage) && (
                  <td className="row-actions">
                    {partyPage(s.typeId) ? (
                      <ButtonLink size="sm" to={`${partyPage(s.typeId)!.to}?q=${encodeURIComponent(s.code)}`}>
                        Edit Details
                      </ButtonLink>
                    ) : (
                      <Button size="sm" onClick={() => setEditing(s)}>
                        Edit
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!list.loading && !list.error && list.items.length === 0 && <EmptyState>No sub ledgers match.</EmptyState>}
      <LoadMore loading={list.loading} hasMore={list.hasMore} onLoadMore={list.loadMore} />

      <Modal open={editing !== null} title={editing === 'new' ? 'Create Sub Ledger' : `Edit ${editing?.code ?? ''}`} onClose={() => setEditing(null)}>
        {editing !== null && (
          <SubLedgerForm
            subLedger={editing === 'new' ? null : editing}
            defaultTypeId={typeId}
            onDone={() => {
              setEditing(null);
              list.reload();
            }}
          />
        )}
      </Modal>
      <Modal open={addingType} title="Create Sub Ledger Type" onClose={() => setAddingType(false)}>
        {addingType && (
          <SubLedgerTypeForm
            onDone={() => {
              setAddingType(false);
              refresh();
            }}
          />
        )}
      </Modal>
    </>
  );
}

function SubLedgerForm({ subLedger, defaultTypeId, onDone }: { subLedger: SubLedger | null; defaultTypeId: string; onDone: () => void }) {
  const { subLedgerTypes } = useReference();
  const notify = useToast();
  const [typeId, setTypeId] = useState(subLedger?.typeId ?? defaultTypeId);
  const [code, setCode] = useState(subLedger?.code ?? '');
  const [name, setName] = useState(subLedger?.name ?? '');
  const [externalRef, setExternalRef] = useState(subLedger?.externalRef ?? '');
  const [active, setActive] = useState(subLedger?.active ?? true);

  const save = useMutation(
    useCallback(
      (body: CreateSubLedgerInput | UpdateSubLedgerInput, key: string) =>
        subLedger ? ledgerApi.updateSubLedger(subLedger.id, body as UpdateSubLedgerInput) : ledgerApi.createSubLedger(body as CreateSubLedgerInput, key),
      [subLedger],
    ),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ref = externalRef.trim() || null;
    let body: CreateSubLedgerInput | UpdateSubLedgerInput;
    if (subLedger) {
      const update: UpdateSubLedgerInput = { rowVersion: subLedger.rowVersion };
      if (name.trim() !== subLedger.name) update.name = name.trim();
      if (ref !== subLedger.externalRef) update.externalRef = ref;
      if (active !== subLedger.active) update.active = active;
      if (Object.keys(update).length === 1) return onDone();
      body = update;
    } else {
      body = { typeId, code: code.trim(), name: name.trim(), externalRef: ref };
    }
    const saved = await save.run(body);
    if (saved) {
      notify(`Sub ledger ${saved.code} saved.`);
      onDone();
    }
  };

  const fe = save.error?.fieldErrors ?? {};
  return (
    <form className="form" onSubmit={submit}>
      {!subLedger && <p className="muted">Customers and vendors are created under {Object.values(PARTY_PAGE).map((x) => x.label).join(' and ')}, with their TIN and address.</p>}
      <Field label="Ledger Type" error={fe.typeId}>
        <select value={typeId} required disabled={Boolean(subLedger)} onChange={(e) => setTypeId(e.target.value)}>
          <option value="">Select a type</option>
          {subLedgerTypes.filter((t) => subLedger || !PARTY_PAGE[t.code]).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Sub Ledger Code" error={fe.code}>
        <input value={code} maxLength={30} pattern="\S+" required disabled={Boolean(subLedger)} onChange={(e) => setCode(e.target.value)} />
      </Field>
      <Field label="Sub Ledger Name" error={fe.name}>
        <input value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="External reference" hint="For example the party id in another system" error={fe.externalRef}>
        <input value={externalRef} maxLength={100} onChange={(e) => setExternalRef(e.target.value)} />
      </Field>
      {subLedger && <Checkbox label="Active" checked={active} onChange={setActive} />}
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : subLedger ? 'Save' : 'Create'}
        </Button>
      </ModalActions>
    </form>
  );
}

function SubLedgerTypeForm({ onDone }: { onDone: () => void }) {
  const notify = useToast();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const save = useMutation(useCallback((body: { code: string; name: string }, key: string) => ledgerApi.createSubLedgerType(body, key), []));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const saved = await save.run({ code: code.trim().toUpperCase(), name: name.trim() });
    if (saved) {
      notify(`Sub ledger type ${saved.name} created.`);
      onDone();
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <Field label="Code" hint="Upper-case letters, digits and _, e.g. PROJECT" error={save.error?.fieldErrors.code}>
        <input value={code} maxLength={30} pattern="[A-Za-z][A-Za-z0-9_]{1,29}" required onChange={(e) => setCode(e.target.value)} />
      </Field>
      <Field label="Name" error={save.error?.fieldErrors.name}>
        <input value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
      </Field>
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={save.pending}>
          {save.pending ? 'Creating…' : 'Create'}
        </Button>
      </ModalActions>
    </form>
  );
}
