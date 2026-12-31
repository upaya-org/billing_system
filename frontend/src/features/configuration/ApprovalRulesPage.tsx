import { useCallback, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { configurationApi, type Approvals, type RoleRef } from '../../api/configuration';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Field';
import { Alert, ErrorAlert, Loading, PageHeader } from '../../components/Feedback';
import { Card, Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { cleanAmountInput, formatAmount, isValidAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';

/** The rows of setup spec step 11, with the suggested defaults. */
const ROWS = [
  { key: 'notes', label: 'Credit and debit notes', docTypes: ['CREDIT_NOTE', 'DEBIT_NOTE'], on: true, from: '0' },
  { key: 'payments', label: 'Payments to vendors', docTypes: ['PAYMENT'], on: true, from: '100000' },
  { key: 'sales', label: 'Sales invoices', docTypes: ['SALES_INVOICE'], on: false, from: '0' },
  { key: 'purchases', label: 'Purchase invoices', docTypes: ['PURCHASE_INVOICE'], on: false, from: '0' },
  { key: 'journals', label: 'Journals', docTypes: ['JOURNAL'], on: false, from: '0' },
] as const;
type RowState = { on: boolean; from: string; roleId: string };

/** Administration > Approval Rules: which documents need a second person's approval. */
export default function ApprovalRulesPage() {
  useDocumentTitle('Approval Rules');
  const data = useAsync(
    useCallback(async (s: AbortSignal) => {
      const [approvals, roles] = await Promise.all([configurationApi.approvals(s), configurationApi.roles(s)]);
      return { approvals, roles: roles.items.filter((r) => r.active) };
    }, []),
  );
  return (
    <>
      <PageHeader title="Approval Rules">
        Which documents need a second person's approval before they are issued. Nobody can approve their own document, so
        approvals need two people.
      </PageHeader>
      {data.loading && <Loading />}
      <ErrorAlert error={data.error} onRetry={data.reload} />
      {data.data && <ApprovalsForm key={JSON.stringify(data.data.approvals)} approvals={data.data.approvals} roles={data.data.roles} onSaved={data.reload} />}
    </>
  );
}

function ApprovalsForm({ approvals, roles, onSaved }: { approvals: Approvals; roles: (RoleRef & { active: boolean })[]; onSaved: () => void }) {
  const { can } = useAuth();
  const { scale } = useReference();
  const notify = useToast();
  const canManage = can(P.ApprovalsManage);
  const suggestedRole = roles.find((r) => r.code === 'APPROVER')?.id ?? '';
  // Nothing saved yet: the suggested defaults. Otherwise what is saved.
  const fresh = !approvals.worksAlone && approvals.rules.length === 0;
  const [worksAlone, setWorksAlone] = useState(approvals.worksAlone);
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(
      ROWS.map((r) => {
        const saved = approvals.rules.find((x) => x.docTypes.some((t) => (r.docTypes as readonly string[]).includes(t)));
        return [r.key, fresh ? { on: r.on, from: r.from, roleId: suggestedRole } : { on: Boolean(saved), from: saved?.from ?? r.from, roleId: saved?.approverRoleId ?? suggestedRole }];
      }),
    ),
  );
  const set = (key: string, patch: Partial<RowState>) => setRows((x) => ({ ...x, [key]: { ...x[key]!, ...patch } }));
  const save = useMutation(useCallback((body: Approvals) => configurationApi.putApprovals(body), []));
  const [showErrors, setShowErrors] = useState(false);

  const rowError = (r: RowState) =>
    !r.on ? undefined : !r.roleId ? 'Pick the approver role' : !isValidAmount(r.from || '0', scale) ? 'Enter an amount such as 100000' : undefined;
  const valid = worksAlone || ROWS.every((r) => !rowError(rows[r.key]!));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return;
    const body: Approvals = {
      worksAlone,
      rules: worksAlone
        ? []
        : ROWS.filter((r) => rows[r.key]!.on).map((r) => ({ docTypes: [...r.docTypes], from: rows[r.key]!.from || '0', approverRoleId: rows[r.key]!.roleId })),
    };
    if (await save.run(body)) {
      notify(worksAlone ? 'Approvals are off.' : 'Approval rules saved.');
      onSaved();
    }
  };
  const roleName = (id: string) => roles.find((r) => r.id === id)?.name ?? '';

  return (
    <form onSubmit={submit} noValidate>
      <Card>
        {canManage ? (
          <Checkbox
            label="I work alone"
            hint="Turns approvals off. A note larger than the invoice's unpaid balance, such as a refund on a paid invoice, then can't be issued, because it always needs an approver."
            checked={worksAlone}
            onChange={setWorksAlone}
            setup="approvals.works-alone"
          />
        ) : (
          worksAlone && <p>Approvals are off: this company works alone.</p>
        )}
        {fresh && canManage && <Alert tone="info">These are the suggested rules. Change them, then save.</Alert>}
        {!worksAlone && (
          <Table>
            <thead>
              <tr>
                <th scope="col">Document</th>
                <th scope="col">Needs Approval</th>
                <th scope="col" className="num">From Amount</th>
                <th scope="col">Approver Role</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((r) => {
                const row = rows[r.key]!;
                const error = showErrors ? rowError(row) : undefined;
                return (
                  <tr key={r.key}>
                    <td>{r.label}</td>
                    <td>
                      {canManage ? (
                        <input type="checkbox" checked={row.on} aria-label={`${r.label} need approval`} onChange={(e) => set(r.key, { on: e.target.checked })} />
                      ) : row.on ? 'On' : 'Off'}
                    </td>
                    <td className="num">
                      {!row.on ? '' : canManage ? (
                        <input
                          className="amount"
                          inputMode="decimal"
                          value={row.from === '0' ? '' : row.from}
                          placeholder="Every one"
                          aria-label={`${r.label} from amount`}
                          onChange={(e) => set(r.key, { from: cleanAmountInput(e.target.value) || '0' })}
                        />
                      ) : row.from === '0' ? 'Every one' : formatAmount(row.from, scale)}
                    </td>
                    <td>
                      {!row.on ? '' : canManage ? (
                        <select value={row.roleId} aria-label={`${r.label} approver role`} onChange={(e) => set(r.key, { roleId: e.target.value })}>
                          <option value="">Select a role</option>
                          {roles.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                        </select>
                      ) : roleName(row.roleId)}
                      {error && <div className="field-error small">{error}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {!worksAlone && (
          <p className="muted small">
            Invite the person who approves under <Link to="/admin/users">Users</Link> and give them the approver role.
          </p>
        )}
      </Card>
      <ErrorAlert error={save.error} />
      {canManage && (
        <div className="actions">
          <Button type="submit" variant="primary" data-setup="approvals.save" disabled={save.pending}>
            {save.pending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      )}
    </form>
  );
}
