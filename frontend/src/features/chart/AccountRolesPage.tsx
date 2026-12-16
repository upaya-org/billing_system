import { useCallback, useState } from 'react';
import { ledgerApi } from '../../api/ledger';
import { ACCOUNT_ROLES, type Account, type AccountRoleCode } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { AccountSelect } from '../../components/Pickers';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { useLabels, useReference } from '../reference/ReferenceProvider';

const label = (role: string) => role.charAt(0) + role.slice(1).toLowerCase().replace(/_/g, ' ');

/** Required sub-ledger type per control role (openapi /account-roles/{role}). */
const ROLE_SUB_LEDGER: Partial<Record<AccountRoleCode, string>> = {
  TRADE_RECEIVABLES: 'CUSTOMER',
  WITHHOLDING_RECEIVABLE: 'CUSTOMER',
  TRADE_PAYABLES: 'VENDOR',
  WITHHOLDING_PAYABLE: 'VENDOR',
};

/** Which account plays each posting role (Trade Receivables, Output VAT, ...). Documents post through these. */
export default function AccountRolesPage() {
  useDocumentTitle('Account roles');
  const { can } = useAuth();
  const labels = useLabels();
  const { subLedgerTypes } = useReference();
  const notify = useToast();
  const roles = useAsync(useCallback((s: AbortSignal) => ledgerApi.listAccountRoles(s), []));
  const [editing, setEditing] = useState<AccountRoleCode | null>(null);
  const [choice, setChoice] = useState('');
  const save = useMutation(useCallback((input: { role: AccountRoleCode; accountId: string }) => ledgerApi.putAccountRole(input.role, input.accountId), []));

  const mapped = new Map((roles.data ?? []).map((r) => [r.role, r.accountId]));
  const typeIdFor = (role: AccountRoleCode) => {
    const code = ROLE_SUB_LEDGER[role];
    return code ? subLedgerTypes.find((t) => t.code === code)?.id : undefined;
  };

  const commit = async (role: AccountRoleCode) => {
    if (!choice) return;
    const result = await save.run({ role, accountId: choice });
    if (result) {
      roles.setData((prev) => [...(prev ?? []).filter((r) => r.role !== role), result]);
      notify(`${label(role)} mapped.`);
      setEditing(null);
    }
  };

  return (
    <>
      <PageHeader title="Account roles">Sales, purchases and treasury post to the account mapped to each role.</PageHeader>
      {roles.loading && <Spinner />}
      <ErrorAlert error={roles.error} onRetry={roles.reload} />
      <ErrorAlert error={save.error} />
      {roles.data && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Role</th>
                <th scope="col">Account</th>
                {can(P.ChartManage) && (
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {ACCOUNT_ROLES.map((role) => {
                const typeId = typeIdFor(role);
                const filter = typeId ? (a: Account) => a.subLedgerTypeId === typeId : undefined;
                return (
                  <tr key={role}>
                    <td>{label(role)}</td>
                    <td>
                      {editing === role ? (
                        <AccountSelect value={choice} onChange={setChoice} filter={filter} aria-label={`Account for ${label(role)}`} />
                      ) : (
                        labels.account(mapped.get(role)) || <span className="muted">Not mapped</span>
                      )}
                    </td>
                    {can(P.ChartManage) && (
                      <td className="row-actions">
                        {editing === role ? (
                          <>
                            <button type="button" className="btn btn-small btn-primary" disabled={!choice || save.pending} onClick={() => commit(role)}>
                              Save
                            </button>
                            <button type="button" className="btn btn-small" onClick={() => setEditing(null)}>
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-small"
                            onClick={() => {
                              save.reset();
                              setChoice(mapped.get(role) ?? '');
                              setEditing(role);
                            }}
                          >
                            Change
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
