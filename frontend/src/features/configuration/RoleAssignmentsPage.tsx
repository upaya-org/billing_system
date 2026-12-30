import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { configurationApi, type RoleAssignment, type ScopeKind } from '../../api/configuration';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDateTime } from '../../lib/dates';
import { useLabels, useReference } from '../reference/ReferenceProvider';

const SCOPES: { kind: ScopeKind; label: string }[] = [
  { kind: 'All', label: 'Everything' },
  { kind: 'Own', label: 'Only what they created' },
  { kind: 'Branches', label: 'Chosen branches' },
  { kind: 'Nodes', label: 'Chosen hierarchy nodes' },
];

/**
 * Administration > Role assignments: who holds which role, over which data (data scope).
 * People appear here after they first sign in. Assignments are revoked, never deleted.
 */
export default function RoleAssignmentsPage() {
  useDocumentTitle('Role Assignments');
  const notify = useToast();
  const labels = useLabels();
  const data = useAsync(
    useCallback(async (s: AbortSignal) => {
      const [assignments, principals, roles, nodes] = await Promise.all([
        configurationApi.assignments(s),
        configurationApi.principals(s),
        configurationApi.list('roles', { active: 'true' }, s),
        configurationApi.list('hierarchy-nodes', {}, s),
      ]);
      return { assignments: assignments.items, principals: principals.items, roles: roles.items, nodes: nodes.items };
    }, []),
  );
  const [adding, setAdding] = useState(false);
  const [showRevoked, setShowRevoked] = useState(false);
  const revoke = useMutation(useCallback((id: string) => configurationApi.revoke(id), []));

  const principalName = useMemo(() => {
    const m = new Map((data.data?.principals ?? []).map((p) => [p.id, p.displayName]));
    return (id: string) => m.get(id) ?? id;
  }, [data.data]);
  const nodeName = useMemo(() => {
    const m = new Map((data.data?.nodes ?? []).map((n) => [n.id, `${String(n.code)} · ${String(n.name)}`]));
    return (id: string) => m.get(id) ?? id;
  }, [data.data]);

  const onRevoke = async (a: RoleAssignment) => {
    if (await revoke.run(a.id)) {
      notify(`${a.roleName} revoked from ${principalName(a.principalId)}.`);
      data.reload();
    }
  };

  const rows = (data.data?.assignments ?? []).filter((a) => showRevoked || !a.revokedAt);
  return (
    <>
      <PageHeader
        title="Role Assignments"
        actions={
          <Button variant="primary" disabled={!data.data} onClick={() => setAdding(true)}>
            Assign a role
          </Button>
        }
      >
        People are listed once they are added in Users or have signed in. The scope limits which documents they see.
      </PageHeader>
      <div className="toolbar">
        <Checkbox label="Show Revoked" checked={showRevoked} onChange={setShowRevoked} />
      </div>
      {data.loading && <Loading />}
      <ErrorAlert error={data.error ?? revoke.error} onRetry={data.error ? data.reload : undefined} />
      {data.data && rows.length === 0 && <EmptyState>No role assignments.</EmptyState>}
      {rows.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Role</th>
              <th scope="col">Scope</th>
              <th scope="col">Granted</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} className={a.revokedAt ? 'row-inactive' : undefined}>
                <td>{principalName(a.principalId)}</td>
                <td>
                  <span className="id">{a.roleCode}</span> · {a.roleName}
                </td>
                <td>
                  {SCOPES.find((s) => s.kind === a.scopeKind)?.label}
                  {a.branchIds.length > 0 && <span className="muted small"> · {a.branchIds.map(labels.branch).join(', ')}</span>}
                  {a.nodeIds.length > 0 && <span className="muted small"> · {a.nodeIds.map(nodeName).join(', ')}</span>}
                </td>
                <td className="muted small">{formatDateTime(a.grantedAt)}</td>
                <td className="row-actions">
                  {a.revokedAt ? (
                    <Badge>Revoked {formatDateTime(a.revokedAt)}</Badge>
                  ) : (
                    <Button size="sm" disabled={revoke.pending} onClick={() => void onRevoke(a)}>
                      Revoke
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Modal open={adding} title="Assign a Role" onClose={() => setAdding(false)} wide>
        {adding && data.data && (
          <AssignForm
            principals={data.data.principals.filter((p) => p.active).map((p) => ({ id: p.id, label: p.email ? `${p.displayName} (${p.email})` : p.displayName }))}
            roles={data.data.roles.map((r) => ({ id: r.id, label: `${String(r.code)} · ${String(r.name)}` }))}
            nodes={data.data.nodes.filter((n) => n.active !== false).map((n) => ({ id: n.id, label: nodeName(n.id) }))}
            onDone={() => {
              setAdding(false);
              notify('Role assigned.');
              data.reload();
            }}
          />
        )}
      </Modal>
    </>
  );
}

type Option = { id: string; label: string };

function AssignForm({ principals, roles, nodes, onDone }: { principals: Option[]; roles: Option[]; nodes: Option[]; onDone: () => void }) {
  const { reference } = useReference();
  const [principalId, setPrincipalId] = useState('');
  const [roleId, setRoleId] = useState('');
  const [scopeKind, setScopeKind] = useState<ScopeKind>('All');
  const [picked, setPicked] = useState<string[]>([]);
  const assign = useMutation(useCallback((body: Parameters<typeof configurationApi.assign>[0], key: string) => configurationApi.assign(body, key), []));
  const choices: Option[] =
    scopeKind === 'Branches' ? reference.branches.filter((b) => b.active).map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` })) : scopeKind === 'Nodes' ? nodes : [];
  const valid = principalId && roleId && (choices.length === 0 || picked.length > 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const ok = await assign.run({
      principalId,
      roleId,
      scopeKind,
      branchIds: scopeKind === 'Branches' ? picked : [],
      nodeIds: scopeKind === 'Nodes' ? picked : [],
    });
    if (ok) onDone();
  };
  return (
    <form className="form" onSubmit={submit}>
      <div className="grid-2">
        <Field label="Person">
          <select value={principalId} required onChange={(e) => setPrincipalId(e.target.value)}>
            <option value="">Select a person</option>
            {principals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Role">
          <select value={roleId} required onChange={(e) => setRoleId(e.target.value)}>
            <option value="">Select a role</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Scope">
          <select
            value={scopeKind}
            onChange={(e) => {
              setScopeKind(e.target.value as ScopeKind);
              setPicked([]);
            }}
          >
            {SCOPES.map((s) => (
              <option key={s.kind} value={s.kind}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {choices.length > 0 && (
        <fieldset className="checks">
          <legend>{scopeKind === 'Branches' ? 'Branches' : 'Hierarchy nodes'}</legend>
          {choices.map((c) => (
            <Checkbox key={c.id} label={c.label} checked={picked.includes(c.id)} onChange={(on) => setPicked((p) => (on ? [...p, c.id] : p.filter((x) => x !== c.id)))} />
          ))}
        </fieldset>
      )}
      <ErrorAlert error={assign.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={!valid || assign.pending}>
          {assign.pending ? 'Assigning…' : 'Assign role'}
        </Button>
      </ModalActions>
    </form>
  );
}
