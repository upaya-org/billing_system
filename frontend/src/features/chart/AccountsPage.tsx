import { useDeferredValue, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Account, AccountGroup } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Field } from '../../components/Field';
import { Badge, EmptyState, PageHeader } from '../../components/Feedback';
import { Modal } from '../../components/Modal';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useReference } from '../reference/ReferenceProvider';
import { AccountForm } from './AccountForm';
import { GroupForm } from './GroupForm';
import { descendantIds, flattenGroups } from './groupTree';

type Editing = { kind: 'account'; account: Account | null } | { kind: 'group'; group: AccountGroup | null } | null;

/** Chart of accounts: groups and accounts (PRD 3.5). Masters with postings are deactivated, never deleted. */
export default function AccountsPage() {
  useDocumentTitle('Chart of accounts');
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
        title="Chart of accounts"
        actions={
          canManage && (
            <>
              <button type="button" className="btn" onClick={() => setEditing({ kind: 'group', group: null })}>
                New group
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setEditing({ kind: 'account', account: null })}>
                New account
              </button>
            </>
          )
        }
      />

      <div className="toolbar">
        <Field label="Search">
          <input type="search" value={search} placeholder="Code or name" onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <Field label="Group">
          <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">All groups</option>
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
          <span>Show inactive</span>
        </label>
        {canManage && groupId && (
          <button type="button" className="btn btn-small" onClick={() => setEditing({ kind: 'group', group: groupById.get(groupId) ?? null })}>
            Edit group
          </button>
        )}
      </div>

      {visible.length === 0 ? (
        <EmptyState>No accounts match.</EmptyState>
      ) : (
        <div className="table-wrap">
          <table>
            <caption className="sr-only">Accounts</caption>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Group</th>
                <th scope="col">Nature</th>
                <th scope="col">Sub-ledger type</th>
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
                  <td className="muted">{groupById.get(a.groupId)?.name ?? ''}</td>
                  <td>{a.nature}</td>
                  <td>{a.subLedgerTypeId ? subLedgerTypeById.get(a.subLedgerTypeId)?.name ?? '' : ''}</td>
                  <td className="flags">
                    {a.isControl && <Badge>Control</Badge>}
                    {a.isCash && <Badge>Cash</Badge>}
                    {a.isBank && <Badge>Bank</Badge>}
                    {a.isSystem && <Badge>System</Badge>}
                    {!a.manualPostingAllowed && <Badge tone="warn">No manual JV</Badge>}
                    {!a.active && <Badge tone="bad">Inactive</Badge>}
                  </td>
                  {canManage && (
                    <td className="row-actions">
                      <button type="button" className="btn btn-small" onClick={() => setEditing({ kind: 'account', account: a })}>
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

      <Modal
        open={editing?.kind === 'account'}
        title={editing?.kind === 'account' && editing.account ? `Edit ${editing.account.code}` : 'New account'}
        onClose={() => setEditing(null)}
        wide
      >
        {editing?.kind === 'account' && <AccountForm account={editing.account} onDone={() => setEditing(null)} />}
      </Modal>
      <Modal
        open={editing?.kind === 'group'}
        title={editing?.kind === 'group' && editing.group ? `Edit group ${editing.group.code}` : 'New group'}
        onClose={() => setEditing(null)}
      >
        {editing?.kind === 'group' && <GroupForm group={editing.group} onDone={() => setEditing(null)} />}
      </Modal>
    </>
  );
}
