import { useCallback, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from 'react';
import { configurationApi, type MasterRow } from '../../api/configuration';
import { useAuth } from '../../auth/AuthProvider';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Field';
import { Alert, EmptyState, ErrorAlert, Loading, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { useReference } from '../reference/ReferenceProvider';
import { displayValue, FieldControl, toApiValue, toFormValue, useRefOptions, type FormValues, type RefOptions } from './masterFields';
import type { MasterField, MasterScreen } from './masterSpecs';

/**
 * Extra form content for one screen (the service's taxes). It reports its handlers through bind on
 * every render: beforeSave returns an error to show (the save does not run), afterSave runs once the
 * row is saved and returns false to keep the form open.
 */
export interface FormExtensionHandlers {
  beforeSave?: () => string | null;
  afterSave?: (saved: MasterRow) => Promise<boolean>;
}
export interface FormExtensionProps {
  row: MasterRow | null;
  values: FormValues;
  bind: (handlers: FormExtensionHandlers) => void;
}
export type FormExtension = ComponentType<FormExtensionProps>;

/** Hidden fields (setup spec) keep their values but are not shown. */
const shown = (f: MasterField, currency: string | undefined) => !f.hidden && !(f.hiddenFor && f.hiddenFor === currency);

/** List, create and edit one configuration master (GET/POST/PATCH /v1/configuration/{resource}). */
export function MasterTable({ screen, rowActions, actions, extension }: { screen: MasterScreen; rowActions?: (row: MasterRow) => ReactNode; actions?: ReactNode; extension?: FormExtension }) {
  useDocumentTitle(screen.title);
  const { can } = useAuth();
  const { scale, book } = useReference();
  const refs = useRefOptions(screen.fields);
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<MasterRow | 'new' | null>(null);
  const list = useAsync(useCallback((s: AbortSignal) => configurationApi.list(screen.resource, {}, s), [screen.resource]));
  const canWrite = can(screen.permission);
  const hasActive = screen.fields.some((f) => f.key === 'active');
  const rows = (list.data?.items ?? []).filter((r) => showInactive || !hasActive || r.active !== false);
  const columns = screen.columns
    .map((k) => screen.fields.find((f) => f.key === k)!)
    .filter((f) => f && shown(f, book?.baseCurrency));

  const onSaved = (saved: MasterRow) => {
    list.setData((prev) => {
      const items = prev?.items ?? [];
      return { items: items.some((r) => r.id === saved.id) ? items.map((r) => (r.id === saved.id ? saved : r)) : [...items, saved] };
    });
    setEditing(null);
  };

  return (
    <>
      <PageHeader
        title={screen.title}
        actions={
          <>
            {actions}
            {canWrite && (
              <Button variant="primary" data-setup={`${screen.resource}.new`} onClick={() => setEditing('new')}>
                Add
              </Button>
            )}
          </>
        }
      >
        {screen.intro}
      </PageHeader>
      {hasActive && (
        <div className="toolbar">
          <Checkbox label="Show Inactive" checked={showInactive} onChange={setShowInactive} />
        </div>
      )}
      {list.loading && <Loading />}
      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.data && rows.length === 0 && (
        <EmptyState action={canWrite && <Button data-setup={`${screen.resource}.first`} onClick={() => setEditing('new')}>Add the first one</Button>}>Nothing here yet.</EmptyState>
      )}
      {rows.length > 0 && (
        <Table>
          <thead>
            <tr>
              {columns.map((f) => (
                <th key={f.key} scope="col" className={f.kind === 'amount' || f.kind === 'int' || f.kind === 'pct' ? 'num' : undefined}>
                  {f.label}
                </th>
              ))}
              {(canWrite || rowActions) && (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.active === false ? 'row-inactive' : undefined}>
                {columns.map((f) => (
                  <td key={f.key} className={f.kind === 'amount' || f.kind === 'int' || f.kind === 'pct' ? 'num' : f.key === 'code' || f.key === 'slug' ? 'id' : undefined}>
                    {f.key === 'active' ? (
                      <StatusBadge status={r.active ? "Active" : "Inactive"} />
                    ) : (
                      displayValue(f, r[f.key], refs, scale)
                    )}
                  </td>
                ))}
                {(canWrite || rowActions) && (
                  <td className="row-actions">
                    {canWrite && screen.fields.some((f) => f.update !== false) && (
                      <Button size="sm" onClick={() => setEditing(r)}>
                        Edit
                      </Button>
                    )}
                    {rowActions?.(r)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Modal open={editing !== null} title={editing === 'new' ? `Add to ${screen.title.toLowerCase()}` : `Edit ${screen.title.toLowerCase()}`} onClose={() => setEditing(null)} wide>
        {editing && <MasterForm screen={screen} row={editing === 'new' ? null : editing} refs={refs} onSaved={onSaved} extension={extension} />}
      </Modal>
    </>
  );
}

function MasterForm({ screen, row, refs, onSaved, extension: Extension }: { screen: MasterScreen; row: MasterRow | null; refs: RefOptions; onSaved: (r: MasterRow) => void; extension?: FormExtension }) {
  const notify = useToast();
  const { refresh, accounts, book } = useReference();
  const fields = screen.fields.filter((f) => (row ? true : f.create !== false));
  const preset = (f: MasterField) =>
    !row && f.defaultAccountCode ? accounts.find((a) => a.code === f.defaultAccountCode && a.active)?.id : undefined;
  const [initial] = useState(() => Object.fromEntries(fields.map((f) => [f.key, toFormValue(f, row?.[f.key] ?? preset(f))])) as FormValues);
  const [values, setValues] = useState<FormValues>(initial);
  const handlers = useRef<FormExtensionHandlers>({});
  const [extensionError, setExtensionError] = useState<string | null>(null);

  const save = useMutation(
    useCallback(
      (body: Record<string, unknown>, key: string) =>
        row ? configurationApi.update(screen.resource, row.id, body) : configurationApi.create(screen.resource, body, key),
      [row, screen.resource],
    ),
  );

  const finish = async (saved: MasterRow) => {
    if (handlers.current.afterSave && !(await handlers.current.afterSave(saved))) return false;
    return true;
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = handlers.current.beforeSave?.() ?? null;
    setExtensionError(problem);
    if (problem) return;
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      if (row && f.update === false) continue;
      const value = toApiValue(f, values[f.key]!);
      if (row) {
        if (JSON.stringify(values[f.key]) !== JSON.stringify(initial[f.key])) body[f.key] = value;
      } else if (value !== null) {
        body[f.key] = value;
      }
    }
    if (row && Object.keys(body).length === 0) {
      if (await finish(row)) onSaved(row);
      return;
    }
    if (row && screen.versioned) body.rowVersion = row.rowVersion;
    const saved = await save.run(body);
    if (saved) {
      if (screen.ledgerCopy) refresh();
      if (!(await finish(saved))) return;
      notify(`${screen.title}: saved.`);
      onSaved(saved);
    }
  };

  const fe = save.error?.fieldErrors ?? {};
  return (
    <form className="form" onSubmit={submit}>
      <div className="grid-2">
        {fields.filter((f) => shown(f, book?.baseCurrency)).map((f) => (
          <FieldControl
            key={f.key}
            field={f}
            value={values[f.key]!}
            refs={refs}
            disabled={Boolean(row) && f.update === false}
            error={fe[f.key]}
            setup={`${screen.resource}.${f.key}`}
            onChange={(v) => setValues((prev) => ({ ...prev, [f.key]: v }))}
          />
        ))}
      </div>
      {Extension && <Extension row={row} values={values} bind={(h) => (handlers.current = h)} />}
      {extensionError && <Alert tone="error">{extensionError}</Alert>}
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" data-setup={`${screen.resource}.save`} disabled={save.pending}>
          {save.pending ? 'Saving…' : row ? 'Save' : 'Add'}
        </Button>
      </ModalActions>
    </form>
  );
}
