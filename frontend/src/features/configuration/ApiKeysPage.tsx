import { useCallback, useState, type FormEvent } from 'react';
import { configurationApi, type ApiKey, type RoleRef } from '../../api/configuration';
import { Button } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Alert, Badge, EmptyState, ErrorAlert, Loading, PageHeader } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDateTime } from '../../lib/dates';

/**
 * Administration > API Keys: keys for integrations (Authorization: Bearer upk_...). A key acts
 * with its roles' permissions. The secret is shown once, when the key is created.
 */
export default function ApiKeysPage() {
  useDocumentTitle('API Keys');
  const notify = useToast();
  const data = useAsync(
    useCallback(async (s: AbortSignal) => {
      const [keys, roles] = await Promise.all([configurationApi.apiKeys(s), configurationApi.roles(s)]);
      return { keys: keys.items, roles: roles.items.filter((r) => r.active) };
    }, []),
  );
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const revoke = useMutation(useCallback((k: ApiKey) => configurationApi.revokeApiKey(k.id), []));

  return (
    <>
      <PageHeader
        title="API Keys"
        actions={
          <Button variant="primary" disabled={!data.data} onClick={() => setAdding(true)}>
            Create API Key
          </Button>
        }
      >
        For integrations that call the API. Send the key as <code>Authorization: Bearer upk_…</code>.
      </PageHeader>
      {data.loading && <Loading />}
      <ErrorAlert error={data.error ?? revoke.error} onRetry={data.error ? data.reload : undefined} />
      {created && (
        <Alert tone="warning" title={`Key for ${created.name}: copy it now, it is not shown again`}>
          <code className="id">{created.key}</code>
        </Alert>
      )}
      {data.data && data.data.keys.length === 0 && <EmptyState>No API keys yet.</EmptyState>}
      {data.data && data.data.keys.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Key</th>
              <th scope="col">Roles</th>
              <th scope="col">IP Allowlist</th>
              <th scope="col">Last Used</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.data.keys.map((k) => (
              <tr key={k.id} className={k.active ? undefined : 'row-inactive'}>
                <td>{k.name}</td>
                <td className="id">upk_{k.prefix}_…</td>
                <td>{k.roles.map((r) => r.name).join(', ')}</td>
                <td>{k.ipAllowlist.length ? k.ipAllowlist.join(', ') : <span className="muted">Any</span>}</td>
                <td className="muted small">{k.lastUsedAt ? formatDateTime(k.lastUsedAt) : 'Never'}</td>
                <td>{k.active ? <Badge tone="good">Active</Badge> : <Badge>Revoked</Badge>}</td>
                <td className="row-actions">
                  {k.active && (
                    <Button size="sm" variant="danger" onClick={() => setRevoking(k)}>
                      Revoke
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Modal open={adding} title="Create API Key" onClose={() => setAdding(false)} wide>
        {adding && data.data && (
          <KeyForm
            roles={data.data.roles}
            onDone={(k) => {
              setAdding(false);
              setCreated(k);
              data.reload();
            }}
          />
        )}
      </Modal>
      <Modal open={revoking !== null} title={revoking ? `Revoke ${revoking.name}?` : ''} onClose={() => setRevoking(null)}>
        {revoking && (
          <>
            <p>Calls with this key are refused from now on. This cannot be undone; create a new key instead.</p>
            <ModalActions>
              <Button onClick={() => setRevoking(null)}>Cancel</Button>
              <Button
                variant="danger"
                disabled={revoke.pending}
                onClick={() =>
                  void revoke.run(revoking).then((ok) => {
                    if (!ok) return;
                    setRevoking(null);
                    notify(`${revoking.name} is revoked.`);
                    data.reload();
                  })
                }
              >
                Revoke Key
              </Button>
            </ModalActions>
          </>
        )}
      </Modal>
    </>
  );
}

function KeyForm({ roles, onDone }: { roles: RoleRef[]; onDone: (k: { name: string; key: string }) => void }) {
  const [name, setName] = useState('');
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [ips, setIps] = useState('');
  const create = useMutation(
    useCallback(
      (_: undefined, key: string) =>
        configurationApi.createApiKey({ name, roleIds, ipAllowlist: ips.split(/[\s,]+/).filter(Boolean) }, key),
      [name, roleIds, ips],
    ),
  );
  const fe = create.error?.fieldErrors ?? {};
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const k = name.trim() && roleIds.length ? await create.run(undefined) : null;
    if (k) onDone(k);
  };
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Name *" hint="What the key is for, e.g. Website orders" error={fe.name}>
        <input value={name} required maxLength={100} onChange={(e) => setName(e.target.value)} />
      </Field>
      <fieldset className="checks">
        <legend>Roles *</legend>
        {roles.map((r) => (
          <Checkbox key={r.id} label={r.name} hint={r.code} checked={roleIds.includes(r.id)} onChange={(on) => setRoleIds(on ? [...roleIds, r.id] : roleIds.filter((x) => x !== r.id))} />
        ))}
      </fieldset>
      <Field label="IP Allowlist" hint="Optional. Addresses or ranges such as 203.0.113.0/24, separated by commas; empty allows any." error={fe.ipAllowlist}>
        <input value={ips} onChange={(e) => setIps(e.target.value)} />
      </Field>
      <ErrorAlert error={create.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={!name.trim() || roleIds.length === 0 || create.pending}>
          {create.pending ? 'Creating…' : 'Create API Key'}
        </Button>
      </ModalActions>
    </form>
  );
}
