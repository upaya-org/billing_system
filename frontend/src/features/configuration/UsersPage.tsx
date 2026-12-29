import { useCallback, useState, type FormEvent } from 'react';
import { configurationApi, type NewUser, type User, type UserRole } from '../../api/configuration';
import { useAuth } from '../../auth/AuthProvider';
import { Button, ButtonLink } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, Loading, PageHeader } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDateTime } from '../../lib/dates';

type Dialog = { kind: 'add' } | { kind: 'roles' | 'password' | 'disable'; user: User } | null;

const fullName = (u: User) => [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username;

/** "ledger.opening_balances.post" -> "Opening balances: post"; business roles keep their own name. */
const roleLabel = (name: string) => {
  const parts = name.split('.');
  if (parts.length !== 3) return name;
  const words = (s: string) => s.replace(/_/g, ' ');
  const object = words(parts[1]!);
  return `${object.charAt(0).toUpperCase()}${object.slice(1)}: ${words(parts[2]!)}`;
};

/**
 * Administration > Users: people who can sign in, and their Keycloak roles (what they can do).
 * Which data they see is set in Role assignments. Changing roles or disabling someone signs
 * them out, so the change applies at once.
 */
export default function UsersPage() {
  useDocumentTitle('Users');
  const notify = useToast();
  const { user: me } = useAuth();
  const data = useAsync(
    useCallback(async (s: AbortSignal) => {
      const [users, roles] = await Promise.all([configurationApi.users(s), configurationApi.userRoles(s)]);
      return { users: users.items, roles: roles.items };
    }, []),
  );
  const [dialog, setDialog] = useState<Dialog>(null);
  const enable = useMutation(useCallback((u: User) => configurationApi.setUserEnabled(u.id, true), []));
  const close = () => setDialog(null);
  const done = (message: string) => {
    close();
    notify(message);
    data.reload();
  };

  return (
    <>
      <PageHeader
        title="Users"
        actions={
          <Button variant="primary" disabled={!data.data} onClick={() => setDialog({ kind: 'add' })}>
            Add user
          </Button>
        }
      >
        Roles decide what a person can do. Set which data they see in{' '}
        <ButtonLink variant="ghost" size="sm" to="/admin/role-assignments">
          Role assignments
        </ButtonLink>
        .
      </PageHeader>
      {data.loading && <Loading />}
      <ErrorAlert error={data.error ?? enable.error} onRetry={data.error ? data.reload : undefined} />
      {data.data && data.data.users.length === 0 && <EmptyState>No users yet.</EmptyState>}
      {data.data && data.data.users.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Username</th>
              <th scope="col">Email</th>
              <th scope="col">Roles</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.data.users.map((u) => {
              const self = u.id === me?.id;
              return (
                <tr key={u.id} className={u.enabled ? undefined : 'row-inactive'}>
                  <td>{fullName(u)}</td>
                  <td className="id">{u.username}</td>
                  <td>{u.email ?? '–'}</td>
                  <td>{u.roles.length ? u.roles.map(roleLabel).join(', ') : <span className="muted">No roles</span>}</td>
                  <td>{u.enabled ? <Badge tone="good">Active</Badge> : <Badge>Disabled</Badge>}</td>
                  <td className="muted small">{u.createdAt ? formatDateTime(u.createdAt) : '–'}</td>
                  <td className="row-actions">
                    {!self && (
                      <Button size="sm" onClick={() => setDialog({ kind: 'roles', user: u })}>
                        Change roles
                      </Button>
                    )}
                    <Button size="sm" onClick={() => setDialog({ kind: 'password', user: u })}>
                      Reset password
                    </Button>
                    {!self &&
                      (u.enabled ? (
                        <Button size="sm" variant="danger" onClick={() => setDialog({ kind: 'disable', user: u })}>
                          Disable
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          disabled={enable.pending}
                          onClick={() => void enable.run(u).then((ok) => ok && done(`${fullName(u)} can sign in again.`))}
                        >
                          Enable
                        </Button>
                      ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <Modal open={dialog?.kind === 'add'} title="Add User" onClose={close} wide>
        {dialog?.kind === 'add' && data.data && <AddUserForm roles={data.data.roles} onDone={(name) => done(`${name} added. Give them data access in Role assignments.`)} />}
      </Modal>
      <Modal open={dialog?.kind === 'roles'} title={dialog && dialog.kind === 'roles' ? `Roles of ${fullName(dialog.user)}` : ''} onClose={close} wide>
        {dialog?.kind === 'roles' && data.data && (
          <RolesForm user={dialog.user} roles={data.data.roles} onDone={() => done(`Roles saved. ${fullName(dialog.user)} signs in again to use them.`)} />
        )}
      </Modal>
      <Modal open={dialog?.kind === 'password'} title={dialog && dialog.kind === 'password' ? `Reset password of ${fullName(dialog.user)}` : ''} onClose={close}>
        {dialog?.kind === 'password' && <PasswordForm user={dialog.user} onDone={() => done('Temporary password set. They choose a new one at next sign-in.')} />}
      </Modal>
      <Modal open={dialog?.kind === 'disable'} title={dialog && dialog.kind === 'disable' ? `Disable ${fullName(dialog.user)}?` : ''} onClose={close}>
        {dialog?.kind === 'disable' && <DisableForm user={dialog.user} onCancel={close} onDone={() => done(`${fullName(dialog.user)} is disabled.`)} />}
      </Modal>
    </>
  );
}

/** Business roles first (they bundle permissions); single permissions below, folded away. */
function RolePicker({ roles, picked, onChange }: { roles: UserRole[]; picked: string[]; onChange: (names: string[]) => void }) {
  const toggle = (name: string) => (on: boolean) => onChange(on ? [...picked, name] : picked.filter((n) => n !== name));
  const business = roles.filter((r) => r.composite);
  const single = roles.filter((r) => !r.composite);
  const extra = single.filter((r) => picked.includes(r.name)).length;
  return (
    <>
      <fieldset className="checks">
        <legend>Roles *</legend>
        {business.map((r) => (
          <Checkbox key={r.name} label={r.description ? `${r.name} – ${r.description}` : r.name} checked={picked.includes(r.name)} onChange={toggle(r.name)} />
        ))}
      </fieldset>
      {single.length > 0 && (
        <details>
          <summary>Single permissions{extra ? ` · ${extra} chosen` : ''}</summary>
          <fieldset className="checks">
            <legend className="sr-only">Single permissions</legend>
            {single.map((r) => (
              <Checkbox key={r.name} label={roleLabel(r.name)} hint={r.name} checked={picked.includes(r.name)} onChange={toggle(r.name)} />
            ))}
          </fieldset>
        </details>
      )}
    </>
  );
}

function AddUserForm({ roles, onDone }: { roles: UserRole[]; onDone: (name: string) => void }) {
  const [form, setForm] = useState<NewUser>({ username: '', email: '', firstName: '', lastName: '', temporaryPassword: '', roles: [] });
  const create = useMutation(useCallback((body: NewUser, key: string) => configurationApi.createUser(body, key), []));
  const set = (k: keyof NewUser) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const valid = form.username && form.email && form.firstName && form.temporaryPassword.length >= 8 && form.roles.length > 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (valid && (await create.run(form))) onDone([form.firstName, form.lastName].filter(Boolean).join(' '));
  };
  return (
    <form className="form" onSubmit={submit}>
      <div className="grid-2">
        <Field label="First Name *">
          <input value={form.firstName} required maxLength={100} onChange={set('firstName')} />
        </Field>
        <Field label="Last Name">
          <input value={form.lastName} maxLength={100} onChange={set('lastName')} />
        </Field>
        <Field label="Username *" hint="Letters, digits and . _ @ -">
          <input value={form.username} required minLength={3} maxLength={100} pattern="[a-zA-Z0-9._@\-]+" autoComplete="off" onChange={set('username')} />
        </Field>
        <Field label="Email *">
          <input type="email" value={form.email} required maxLength={254} onChange={set('email')} />
        </Field>
        <Field label="Temporary Password *" hint="At least 8 characters. They choose their own at first sign-in.">
          <input type="password" value={form.temporaryPassword} required minLength={8} maxLength={128} autoComplete="new-password" onChange={set('temporaryPassword')} />
        </Field>
      </div>
      <RolePicker roles={roles} picked={form.roles} onChange={(r) => setForm({ ...form, roles: r })} />
      <ErrorAlert error={create.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={!valid || create.pending}>
          {create.pending ? 'Adding…' : 'Add user'}
        </Button>
      </ModalActions>
    </form>
  );
}

function RolesForm({ user, roles, onDone }: { user: User; roles: UserRole[]; onDone: () => void }) {
  const [picked, setPicked] = useState(user.roles);
  const save = useMutation(useCallback((names: string[]) => configurationApi.setUserRoles(user.id, names), [user.id]));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save.run(picked)) onDone();
  };
  return (
    <form className="form" onSubmit={submit}>
      <RolePicker roles={roles} picked={picked} onChange={setPicked} />
      <p className="muted small">Saving signs {user.username} out, so the new roles apply at their next sign-in.</p>
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : 'Save roles'}
        </Button>
      </ModalActions>
    </form>
  );
}

function PasswordForm({ user, onDone }: { user: User; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const reset = useMutation(useCallback((p: string) => configurationApi.resetPassword(user.id, p), [user.id]));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length >= 8 && (await reset.run(password))) onDone();
  };
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Temporary Password *" hint="At least 8 characters. Tell the person in person or by phone, not by email.">
        <input type="password" value={password} required minLength={8} maxLength={128} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <ErrorAlert error={reset.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={password.length < 8 || reset.pending}>
          {reset.pending ? 'Saving…' : 'Set password'}
        </Button>
      </ModalActions>
    </form>
  );
}

function DisableForm({ user, onCancel, onDone }: { user: User; onCancel: () => void; onDone: () => void }) {
  const disable = useMutation(useCallback(() => configurationApi.setUserEnabled(user.id, false), [user.id]));
  return (
    <>
      <p>{user.username} is signed out now and cannot sign in until enabled again. Their records and history stay.</p>
      <ErrorAlert error={disable.error} />
      <ModalActions>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="danger" disabled={disable.pending} onClick={() => void disable.run(undefined).then((ok) => ok && onDone())}>
          {disable.pending ? 'Disabling…' : 'Disable user'}
        </Button>
      </ModalActions>
    </>
  );
}
