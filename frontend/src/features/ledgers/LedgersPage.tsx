import { useDeferredValue, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Account, AccountGroup } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Badge, EmptyState, PageHeader, StatusBadge } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { Table } from '../../components/Surfaces';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useReference } from '../reference/ReferenceProvider';
import { LedgerForm } from './LedgerForm';
import { AccountGroupForm } from './AccountGroupForm';
import { descendantIds, flattenGroups } from './groupTree';
import { EMPTY } from '../../lib/dates';

type Editing = { kind: 'account'; account: Account | null } | { kind: 'group'; group: AccountGroup | null } | null;

/** Chart of accounts: groups and accounts (PRD 3.5). Masters with postings are deactivated, never deleted. */
export default function LedgersPage() {
  useDocumentTitle('General Ledger');
  const { accounts, groups, subLedgerTypeById } = useReference();
  const { can } = useAuth();
  const canManage = can(P.ChartManage);

  const [search, setSearch] = useState('');
  const [groupId, setGroupId] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const q = useDeferredValue(search.trim().toLowerCase());

  const tree = useMemo(() => flattenGroups(groups), [groups]);
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const visible = useMemo(() => {
    const inGroup = groupId ? descendantIds(groups, groupId) : null;
    return accounts
      .filter((a) => showInactive || a.active)
      .filter((a) => !inGroup || inGroup.has(a.groupId))
      .filter((a) => !q || a.code.toLowerCase().startsWith(q) || a.name.toLowerCase().includes(q))
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [accounts, groups, groupId, showInactive, q]);

  return (
    <>
      <PageHeader
        title="General Ledger"
        actions={
          canManage && (
            <>
              <Button onClick={() => setEditing({ kind: 'group', group: null })}>
                Create Account Group
              </Button>
              <Button variant="primary" onClick={() => setEditing({ kind: 'account', account: null })}>
                Create Ledger
              </Button>
            </>
          )
        }
      />

      <div className="toolbar">
        <Field label="Search">
          <input type="search" value={search} placeholder="Code or name" onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <Field label="Account Group">
          <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">All Account Groups</option>
            {tree.map(({ group, depth }) => (
              <option key={group.id} value={group.id}>
                {'  '.repeat(depth)}
                {group.code} · {group.name}
              </option>
            ))}
          </select>
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          <span>Show Inactive</span>
        </label>
        {canManage && groupId && (
          <Button size="sm" onClick={() => setEditing({ kind: 'group', group: groupById.get(groupId) ?? null })}>
            Edit Account Group
          </Button>
        )}
      </div>

      {visible.length === 0 ? (
        <EmptyState>No ledgers match.</EmptyState>
      ) : (
        <Table>
          <caption className="sr-only">Ledgers</caption>
          <thead>
            <tr>
              <th scope="col">Ledger Code</th>
              <th scope="col">Name</th>
              <th scope="col">Account Group</th>
              <th scope="col">Account Type</th>
              <th scope="col">Sub Ledger Type</th>
              <th scope="col">Flags</th>
              {canManage && (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {visible.map((a) => (
              <tr key={a.id} className={a.active ? undefined : 'row-inactive'}>
                <td>
                  <Link to={`/accounts/${a.id}`}>{a.code}</Link>
                </td>
                <td>{a.name}</td>
                <td className="muted">{groupById.get(a.groupId)?.name ?? EMPTY}</td>
                <td>{a.nature}</td>
                <td>{(a.subLedgerTypeId && subLedgerTypeById.get(a.subLedgerTypeId)?.name) || EMPTY}</td>
                <td className="flags">
                  {a.isControl && <Badge>Control</Badge>}
                  {a.isCash && <Badge>Cash</Badge>}
                  {a.isBank && <Badge>Bank</Badge>}
                  {a.isSystem && <Badge>System</Badge>}
                  {!a.manualPostingAllowed && <Badge>No manual JV</Badge>}
                  {!a.active && <StatusBadge status="Inactive" />}
                </td>
                {canManage && (
                  <td className="row-actions">
                    <Button size="sm" data-setup={`accounts.edit-${a.code}`} onClick={() => setEditing({ kind: 'account', account: a })}>
                      Edit
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <Modal
        open={editing?.kind === 'account'}
        title={editing?.kind === 'account' && editing.account ? `Edit ${editing.account.code}` : 'Create Ledger'}
        onClose={() => setEditing(null)}
        wide
      >
        {editing?.kind === 'account' && <LedgerForm account={editing.account} onDone={() => setEditing(null)} />}
      </Modal>
      <Modal
        open={editing?.kind === 'group'}
        title={editing?.kind === 'group' && editing.group ? `Edit account group ${editing.group.code}` : 'Create Account Group'}
        onClose={() => setEditing(null)}
      >
        {editing?.kind === 'group' && <AccountGroupForm group={editing.group} onDone={() => setEditing(null)} />}
      </Modal>
    </>
  );
}
