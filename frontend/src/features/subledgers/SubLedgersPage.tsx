import { useCallback, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { CreateSubLedgerInput, SubLedger, UpdateSubLedgerInput } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Checkbox, Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useCursorList } from '../../hooks/useCursorList';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { useReference } from '../reference/ReferenceProvider';

/**
 * Sub-ledgers (PRD 3.5): one per customer, vendor, employee, branch or other party.
 * Customer and vendor sub-ledgers will be created by the Parties module; here they can be
 * looked up, and Employee / Other ones managed. Keyset-paged by code.
 */
export default function SubLedgersPage() {
  useDocumentTitle('Sub-ledgers');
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

  return (
    <>
      <PageHeader
        title="Sub-ledgers"
        actions={
          <>
            {can(P.ChartManage) && (
              <button type="button" className="btn" onClick={() => setAddingType(true)}>
                New sub-ledger type
              </button>
            )}
            {can(P.SubLedgersManage) && (
              <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
                New sub-ledger
              </button>
            )}
          </>
        }
      />
      <div className="toolbar">
        <Field label="Type">
          <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">All types</option>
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
          <span>Show inactive</span>
        </label>
      </div>

      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Type</th>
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
                  <td>{subLedgerTypeById.get(s.typeId)?.name ?? ''}</td>
                  <td className="muted">{s.externalRef}</td>
                  <td>{s.active ? <Badge tone="good">Active</Badge> : <Badge tone="bad">Inactive</Badge>}</td>
                  {can(P.SubLedgersManage) && (
                    <td className="row-actions">
                      <button type="button" className="btn btn-small" onClick={() => setEditing(s)}>
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!list.loading && !list.error && list.items.length === 0 && <EmptyState>No sub-ledgers match.</EmptyState>}
      {list.loading && <Spinner />}
      {list.hasMore && !list.loading && (
        <button type="button" className="btn" onClick={list.loadMore}>
          Load more
        </button>
      )}

      <Modal open={editing !== null} title={editing === 'new' ? 'New sub-ledger' : `Edit ${editing?.code ?? ''}`} onClose={() => setEditing(null)}>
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
      <Modal open={addingType} title="New sub-ledger type" onClose={() => setAddingType(false)}>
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
      notify(`Sub-ledger ${saved.code} saved.`);
      onDone();
    }
  };

  const fe = save.error?.fieldErrors ?? {};
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Type" error={fe.typeId}>
        <select value={typeId} required disabled={Boolean(subLedger)} onChange={(e) => setTypeId(e.target.value)}>
          <option value="">Select a type</option>
          {subLedgerTypes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Code" error={fe.code}>
        <input value={code} maxLength={30} pattern="\S+" required disabled={Boolean(subLedger)} onChange={(e) => setCode(e.target.value)} />
      </Field>
      <Field label="Name" error={fe.name}>
        <input value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="External reference" hint="For example the party id in another system" error={fe.externalRef}>
        <input value={externalRef} maxLength={100} onChange={(e) => setExternalRef(e.target.value)} />
      </Field>
      {subLedger && <Checkbox label="Active" checked={active} onChange={setActive} />}
      <ErrorAlert error={save.error} />
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : subLedger ? 'Save' : 'Create'}
        </button>
      </div>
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
      notify(`Sub-ledger type ${saved.name} created.`);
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
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={save.pending}>
          {save.pending ? 'Creating…' : 'Create'}
        </button>
      </div>
    </form>
  );
}
