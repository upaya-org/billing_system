import { useCallback, useState } from 'react';
import { ledgerApi } from '../../api/ledger';
import { setupApi } from '../../api/setup';
import { ACCOUNT_ROLES, type Account, type AccountRoleCode } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button } from '../../components/Button';
import { ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { LedgerSelect } from '../../components/Pickers';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { ledgerRoleLabel } from '../../lib/ledgerRoles';
import { useLabels, useReference } from '../reference/ReferenceProvider';
import { useSetup } from '../setup/context';

const label = (role: AccountRoleCode) => ledgerRoleLabel(role);

/** Required sub-ledger type per control role (openapi /account-roles/{role}). */
const ROLE_SUB_LEDGER: Partial<Record<AccountRoleCode, string>> = {
  TRADE_RECEIVABLES: 'CUSTOMER',
  WITHHOLDING_RECEIVABLE: 'CUSTOMER',
  TRADE_PAYABLES: 'VENDOR',
  WITHHOLDING_PAYABLE: 'VENDOR',
};

/** Which account plays each posting role (Trade Receivables, Output VAT, ...). Documents post through these. */
export default function LedgerRolesPage() {
  useDocumentTitle('Ledger Roles');
  const { can } = useAuth();
  const labels = useLabels();
  const { subLedgerTypes } = useReference();
  const notify = useToast();
  const roles = useAsync(useCallback((s: AbortSignal) => ledgerApi.listAccountRoles(s), []));
  const [editing, setEditing] = useState<AccountRoleCode | null>(null);
  const [choice, setChoice] = useState('');
  const save = useMutation(useCallback((input: { role: AccountRoleCode; accountId: string }) => ledgerApi.putAccountRole(input.role, input.accountId), []));

  // Setup step 6: the starter chart filled every role; the user confirms the list once.
  const { status } = useSetup();
  const confirmable = !!status?.canSetup && !status.complete && status.steps[5]?.missing.some((m) => m.startsWith('Confirm the ledger roles'));
  const confirm = useMutation(useCallback((_: void, key: string) => setupApi.answers({ rolesConfirmed: true }, key), []));
  const looksRight = async () => {
    if (await confirm.run()) notify('Ledger roles confirmed.');
  };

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
      <PageHeader
        title="Ledger Roles"
        actions={
          confirmable && (
            <Button variant="primary" data-setup="roles.confirm" disabled={confirm.pending || !roles.data} onClick={() => void looksRight()}>
              {confirm.pending ? 'Saving…' : 'Looks right'}
            </Button>
          )
        }
      >
        Sales, purchases and treasury post to the ledger mapped to each role.
      </PageHeader>
      <ErrorAlert error={confirm.error} />
      {roles.loading && <Loading />}
      <ErrorAlert error={roles.error} onRetry={roles.reload} />
      <ErrorAlert error={save.error} />
      {roles.data && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Role</th>
              <th scope="col">Ledger</th>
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
                      <LedgerSelect value={choice} onChange={setChoice} filter={filter} aria-label={`Ledger for ${label(role)}`} />
                    ) : (
                      labels.account(mapped.get(role)) || <span className="muted">Not Mapped</span>
                    )}
                  </td>
                  {can(P.ChartManage) && (
                    <td className="row-actions">
                      {editing === role ? (
                        <>
                          <Button variant="primary" size="sm" disabled={!choice || save.pending} onClick={() => commit(role)}>
                            Save
                          </Button>
                          <Button size="sm" onClick={() => setEditing(null)}>
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => {
                            save.reset();
                            setChoice(mapped.get(role) ?? '');
                            setEditing(role);
                          }}
                        >
                          Change
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </>
  );
}
