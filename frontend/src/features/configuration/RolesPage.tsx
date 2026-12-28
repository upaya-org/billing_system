import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { configurationApi, type MasterRow, type PermissionEntry } from '../../api/configuration';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Field';
import { ErrorAlert, Loading } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useMutation } from '../../hooks/useMutation';
import { MasterTable } from './MasterTable';
import { screenOf } from './masterSpecs';

/** Administration > Roles: the roles master, plus each role's permission set (replaced as a whole). */
export default function RolesPage() {
  const [role, setRole] = useState<MasterRow | null>(null);
  return (
    <>
      <MasterTable
        screen={screenOf('roles')!}
        rowActions={(r) => (
          <Button size="sm" onClick={() => setRole(r)}>
            Permissions
          </Button>
        )}
      />
      <Modal open={role !== null} title={role ? `Permissions of ${String(role.name)}` : ''} onClose={() => setRole(null)} wide>
        {role && <RolePermissions roleId={role.id} onDone={() => setRole(null)} />}
      </Modal>
    </>
  );
}

function RolePermissions({ roleId, onDone }: { roleId: string; onDone: () => void }) {
  const notify = useToast();
  const loaded = useAsync(
    useCallback(
      async (s: AbortSignal) => {
        const [catalogue, current] = await Promise.all([configurationApi.permissions(s), configurationApi.rolePermissions(roleId, s)]);
        return { catalogue: catalogue.items, current: current.permissionIds };
      },
      [roleId],
    ),
  );
  if (loaded.loading) return <Loading />;
  if (!loaded.data) return <ErrorAlert error={loaded.error} onRetry={loaded.reload} />;
  const saved = () => {
    notify('Permissions saved.');
    onDone();
  };
  return <PermissionForm roleId={roleId} catalogue={loaded.data.catalogue} current={loaded.data.current} onSaved={saved} />;
}

function PermissionForm({ roleId, catalogue, current, onSaved }: { roleId: string; catalogue: PermissionEntry[]; current: number[]; onSaved: () => void }) {
  const [chosen, setChosen] = useState(() => new Set(current));
  const byModule = useMemo(() => {
    const m = new Map<string, PermissionEntry[]>();
    for (const p of catalogue) m.set(p.module, [...(m.get(p.module) ?? []), p]);
    return m;
  }, [catalogue]);
  const save = useMutation(useCallback((ids: number[]) => configurationApi.setRolePermissions(roleId, ids), [roleId]));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save.run([...chosen])) onSaved();
  };
  return (
    <form className="form" onSubmit={submit}>
      <p className="muted small">Pairs that break separation of duties (such as raising and approving the same document) are refused when you save.</p>
      <div className="form">
        {[...byModule].map(([module, perms]) => (
          <fieldset key={module} className="checks">
            <legend>{perms[0]?.moduleLabel ?? module}</legend>
            {perms.map((p) => (
              <Checkbox
                key={p.id}
                label={`${p.label}${p.isSpecial ? ' (special)' : ''}`}
                hint={p.name}
                checked={chosen.has(p.id)}
                onChange={(on) =>
                  setChosen((prev) => {
                    const next = new Set(prev);
                    if (on) next.add(p.id);
                    else next.delete(p.id);
                    return next;
                  })
                }
              />
            ))}
          </fieldset>
        ))}
      </div>
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : 'Save permissions'}
        </Button>
      </ModalActions>
    </form>
  );
}
