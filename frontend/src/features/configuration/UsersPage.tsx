import { useCallback, useState, type FormEvent } from 'react';
import { configurationApi, type RoleRef, type User } from '../../api/configuration';
import { useAuth } from '../../auth/AuthProvider';
import { Button, ButtonLink } from '../../components/Button';
import { Checkbox, Field } from '../../components/Field';
import { Badge, EmptyState, ErrorAlert, Loading, PageHeader } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { Card, Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { formatDateTime } from '../../lib/dates';

type Dialog = { kind: 'add' } | { kind: 'edit'; user: User } | null;

function status(u: User) {
  if (!u.active) return <Badge>Disabled</Badge>;
  if (!u.passwordSet) return <Badge tone="warn">Invited</Badge>;
  if (u.locked) return <Badge tone="warn">Locked</Badge>;
  return <Badge tone="good">Active</Badge>;
}

/**
 * Administration > Users: people who sign in with their email and a password, their roles
 * (what they can do) and email 2FA. A new user gets an email link to set their password.
 * Roles are given here with access to all data; narrower data access is set in Role Assignments.
 * A role change, a disable or an email change signs the person out at once.
 */
export default function UsersPage() {
  useDocumentTitle('Users');
  const notify = useToast();
  const { user: me } = useAuth();
  const data = useAsync(
    useCallback(async (s: AbortSignal) => {
      const [users, roles, security] = await Promise.all([configurationApi.users(s), configurationApi.roles(s), configurationApi.security(s)]);
      return { users: users.items, roles: roles.items.filter((r) => r.active), mfaEmail: security.mfaEmail };
    }, []),
  );
  const [dialog, setDialog] = useState<Dialog>(null);
  const link = useMutation(useCallback((u: User) => configurationApi.sendUserLink(u.id), []));
  const toggle = useMutation(useCallback((u: User) => configurationApi.updateUser(u.id, { active: !u.active, rowVersion: u.rowVersion }), []));
  const security = useMutation(useCallback((on: boolean) => configurationApi.setSecurity(on), []));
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
            Add User
          </Button>
        }
      >
        Roles decide what a person can do. Narrow which data they see in{' '}
        <ButtonLink variant="ghost" size="sm" to="/admin/role-assignments">
          Role Assignments
        </ButtonLink>
        .
      </PageHeader>
      {data.loading && <Loading />}
      <ErrorAlert error={data.error ?? link.error ?? toggle.error ?? security.error} onRetry={data.error ? data.reload : undefined} />
      {data.data && (
        <Card title="Sign-in Security">
          <Checkbox
            label="Email 2FA for Everyone"
            hint="At each sign-in, after the password, a 6-digit code is emailed to the user. Off: only users marked Require Email 2FA get a code."
            checked={data.data.mfaEmail}
            disabled={security.pending}
            onChange={(on) =>
              void security.run(on).then((ok) => ok && (notify(on ? 'Email 2FA is on for everyone.' : 'Email 2FA is off; users marked for it still get a code.'), data.reload()))
            }
          />
        </Card>
      )}
      {data.data && data.data.users.length === 0 && <EmptyState>No users yet.</EmptyState>}
      {data.data && data.data.users.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Roles</th>
              <th scope="col">Email 2FA</th>
              <th scope="col">Status</th>
              <th scope="col">Last Seen</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.data.users.map((u) => {
              const self = u.id === me?.id;
              const twoFa = data.data!.mfaEmail || u.mfaRequired;
              return (
                <tr key={u.id} className={u.active ? undefined : 'row-inactive'}>
                  <td>{u.name}</td>
                  <td>{u.email ?? '–'}</td>
                  <td>{u.roles.length ? u.roles.map((r) => r.name).join(', ') : <span className="muted">No roles</span>}</td>
                  <td>{twoFa ? (u.mfaRequired ? 'Required' : 'On (company)') : <span className="muted">Off</span>}</td>
                  <td>{status(u)}</td>
                  <td className="muted small">{u.lastSeenAt ? formatDateTime(u.lastSeenAt) : '–'}</td>
                  <td className="row-actions">
                    <Button size="sm" onClick={() => setDialog({ kind: 'edit', user: u })}>
                      Edit
                    </Button>
                    {u.active && (
                      <Button
                        size="sm"
                        disabled={link.pending}
                        onClick={() =>
                          void link.run(u).then((r) => r && notify(r.sent === 'Invite' ? `Invite sent to ${u.email}.` : `Password reset link sent to ${u.email}.`))
                        }
                      >
                        {u.passwordSet ? 'Send Reset Link' : 'Resend Invite'}
                      </Button>
                    )}
                    {!self && (
                      <Button
                        size="sm"
                        variant={u.active ? 'danger' : undefined}
                        disabled={toggle.pending}
                        onClick={() => void toggle.run(u).then((ok) => ok && done(u.active ? `${u.name} is disabled and signed out.` : `${u.name} can sign in again.`))}
                      >
                        {u.active ? 'Disable' : 'Enable'}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <Modal open={dialog?.kind === 'add'} title="Add User" onClose={close} wide>
        {dialog?.kind === 'add' && data.data && (
          <UserForm
            roles={data.data.roles}
            onDone={(u) =>
              done(
                u.inviteSent === false
                  ? `${u.name} added, but the invite email could not be sent. Check the mail settings, then use Resend Invite.`
                  : `${u.name} added. An invite to set their password was emailed to ${u.email}.`,
              )
            }
          />
        )}
      </Modal>
      <Modal open={dialog?.kind === 'edit'} title={dialog?.kind === 'edit' ? `Edit ${dialog.user.name}` : ''} onClose={close} wide>
        {dialog?.kind === 'edit' && data.data && (
          <UserForm user={dialog.user} self={dialog.user.id === me?.id} roles={data.data.roles} onDone={(u) => done(`${u.name} saved.`)} />
        )}
      </Modal>
    </>
  );
}

function UserForm({ user, self, roles, onDone }: { user?: User; self?: boolean; roles: RoleRef[]; onDone: (u: User) => void }) {
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [roleIds, setRoleIds] = useState<string[]>(user?.roles.map((r) => r.id) ?? []);
  const [mfaRequired, setMfaRequired] = useState(user?.mfaRequired ?? false);
  const save = useMutation(
    useCallback(
      (_: undefined, key: string) =>
        user
          ? configurationApi.updateUser(user.id, {
              name,
              email,
              mfaRequired,
              ...(self ? {} : { roleIds }),
              rowVersion: user.rowVersion,
            })
          : configurationApi.createUser({ name, email, roleIds, mfaRequired }, key),
      [user, self, name, email, roleIds, mfaRequired],
    ),
  );
  const fe = save.error?.fieldErrors ?? {};
  const valid = name.trim() && email.trim() && roleIds.length > 0;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const saved = valid ? await save.run(undefined) : null;
    if (saved) onDone(saved);
  };
  const toggle = (id: string) => (on: boolean) => setRoleIds(on ? [...roleIds, id] : roleIds.filter((r) => r !== id));
  return (
    <form className="form" onSubmit={submit}>
      <div className="grid-2">
        <Field label="Name *" error={fe.name}>
          <input value={name} required maxLength={200} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Email *" hint={user ? 'Changing it signs them out.' : 'The invite link goes here; they sign in with it.'} error={fe.email}>
          <input type="email" value={email} required maxLength={254} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>
      <fieldset className="checks" disabled={self}>
        <legend>Roles *</legend>
        {roles.map((r) => (
          <Checkbox key={r.id} label={r.name} hint={r.code} checked={roleIds.includes(r.id)} onChange={toggle(r.id)} />
        ))}
        {self && <p className="muted small">You cannot change your own roles; ask another administrator.</p>}
        {fe.roleIds && <p className="field-error">{fe.roleIds}</p>}
      </fieldset>
      <Checkbox
        label="Require Email 2FA"
        hint="A code is emailed at every sign-in, even when Email 2FA for Everyone is off."
        checked={mfaRequired}
        onChange={setMfaRequired}
      />
      <ErrorAlert error={save.error} />
      <ModalActions>
        <Button type="submit" variant="primary" disabled={!valid || save.pending}>
          {save.pending ? 'Saving…' : user ? 'Save' : 'Add User'}
        </Button>
      </ModalActions>
    </form>
  );
}
