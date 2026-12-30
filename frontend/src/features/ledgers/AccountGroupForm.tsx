import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { ledgerApi } from '../../api/ledger';
import type { AccountGroup, CreateGroupInput, UpdateGroupInput } from '../../api/types';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { ErrorAlert } from '../../components/Feedback';
import { useToast } from '../../components/Toast';
import { useMutation } from '../../hooks/useMutation';
import { useReference } from '../reference/ReferenceProvider';
import { descendantIds, flattenGroups } from './groupTree';
import { ModalActions } from '../../components/Modal';

/** Create a group under a parent (nature is inherited), or rename, move within its nature, deactivate. */
export function AccountGroupForm({ group, onDone }: { group: AccountGroup | null; onDone: () => void }) {
  const { groups, refresh } = useReference();
  const notify = useToast();
  const [code, setCode] = useState(group?.code ?? '');
  const [name, setName] = useState(group?.name ?? '');
  const [parentId, setParentId] = useState(group?.parentId ?? '');
  const [active, setActive] = useState(group?.active ?? true);

  // A group cannot move under itself or its children, nor to another nature.
  const parents = useMemo(() => {
    const blocked = group ? descendantIds(groups, group.id) : new Set<string>();
    return flattenGroups(groups).filter(({ group: g }) => !blocked.has(g.id) && g.active && (!group || g.nature === group.nature));
  }, [groups, group]);

  const save = useMutation(
    useCallback(
      (body: CreateGroupInput | UpdateGroupInput, key: string) =>
        group ? ledgerApi.updateGroup(group.id, body as UpdateGroupInput) : ledgerApi.createGroup(body as CreateGroupInput, key),
      [group],
    ),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let body: CreateGroupInput | UpdateGroupInput;
    if (group) {
      const update: UpdateGroupInput = { rowVersion: group.rowVersion };
      if (name.trim() !== group.name) update.name = name.trim();
      if (parentId && parentId !== group.parentId) update.parentId = parentId;
      if (active !== group.active) update.active = active;
      if (Object.keys(update).length === 1) return onDone();
      body = update;
    } else {
      body = { code: code.trim(), name: name.trim(), parentId };
    }
    const saved = await save.run(body);
    if (saved) {
      notify(`Group ${saved.code} saved.`);
      refresh();
      onDone();
    }
  };

  const fe = save.error?.fieldErrors ?? {};
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Code" error={fe.code}>
        <input value={code} maxLength={20} pattern="\S+" required disabled={Boolean(group)} onChange={(e) => setCode(e.target.value)} />
      </Field>
      <Field label="Name" error={fe.name}>
        <input value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Parent Account Group" error={fe.parentId} hint="The account type (Asset, Liability, …) comes from the parent.">
        <select value={parentId} required={!group || group.parentId !== null} disabled={Boolean(group?.isSystem)} onChange={(e) => setParentId(e.target.value)}>
          <option value="">{group && group.parentId === null ? 'None (root)' : 'Select a parent account group'}</option>
          {parents.map(({ group: g, depth }) => (
            <option key={g.id} value={g.id}>
              {'  '.repeat(depth)}
              {g.code} · {g.name} ({g.nature})
            </option>
          ))}
        </select>
      </Field>
      {group && <Checkbox label="Active" checked={active} disabled={group.isSystem} onChange={setActive} />}
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : group ? 'Save' : 'Create'}
        </Button>
      </ModalActions>
    </form>
  );
}
