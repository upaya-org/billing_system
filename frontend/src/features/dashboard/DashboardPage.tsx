import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { ButtonLink } from '../../components/Button';
import { Field } from '../../components/Field';
import { Alert, ErrorAlert, Loading, PageHeader, StatusBadge } from '../../components/Feedback';
import { BranchSelect } from '../../components/Pickers';
import { Card, StatTile, Table, Tiles } from '../../components/Surfaces';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { formatDate, todayIso } from '../../lib/dates';
import { formatAmount, formatBalance } from '../../lib/money';
import { ledgerRoleLabel } from '../../lib/ledgerRoles';
import { useReference } from '../reference/ReferenceProvider';
import { useSetup } from '../setup/context';
import { count } from '../../lib/text';

/** Home (FR-DB-1): cash, bank, receivables, payables, year-to-date result and tax due, from GET /v1/ledger/dashboard. */
export default function DashboardPage() {
  useDocumentTitle('Dashboard');
  const { book } = useReference();
  const { can } = useAuth();
  const { status: setup } = useSetup();
  // Spec 3.3: while the opening balances are left for later, the dashboard keeps reminding.
  const balancesLater = setup?.steps.find((s) => s.key === 'opening-balances')?.state === 'Later';
  const today = todayIso();
  const [branchId, setBranchId] = useState('');

  const canReports = can(P.ReportsView);
  const summary = useAsync(
    useCallback((s: AbortSignal) => ledgerApi.dashboard({ branchId: branchId || undefined }, s), [branchId]),
    canReports,
  );
  const canPeriods = can(P.PeriodsView);
  const periods = useAsync(useCallback((s: AbortSignal) => ledgerApi.listPeriods(undefined, s), []), canPeriods);
  const current = periods.data?.find((p) => p.startDate <= today && today <= p.endDate);
  const d = summary.data;
  const scale = book?.moneyScale ?? 2;

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          can(P.DocJournalsDraft) && (
            <ButtonLink variant="accent" to="/journals/new">
              Create Journal Voucher
            </ButtonLink>
          )
        }
      >
        {book?.name}
        {d && ` · as of ${formatDate(d.asOf)}`}
        {d?.fiscalYear && ` · fiscal year ${d.fiscalYear.code}`}
      </PageHeader>
      {balancesLater && (
        <Alert tone="warning" title="Opening balances are not entered yet">
          Reports and customer balances start from zero until they are.{' '}
          {can(P.OpeningBalancesPost) && <Link to="/periods/opening-balances">Enter opening balances</Link>}
        </Alert>
      )}

      {canReports && (
        <div className="toolbar">
          <Field label="Branch">
            <BranchSelect value={branchId} onChange={setBranchId} placeholder="All Branches" />
          </Field>
        </div>
      )}
      {summary.loading && !d && <Loading label="Loading balances…" />}
      <ErrorAlert error={summary.error} onRetry={summary.reload} />
      {d && d.unmappedRoles.length > 0 && can(P.ChartView) && (
        <Alert tone="info">
          Some figures show zero because no ledger is mapped to {d.unmappedRoles.map(ledgerRoleLabel).join(', ')}. <Link to="/account-roles">Map ledger roles</Link>.
        </Alert>
      )}
      {d && (
        <Tiles>
          <StatTile label="Cash" value={formatAmount(d.cash, scale)} meta={count(d.cashAccounts.filter((a) => a.kind === 'Cash').length, 'cash account')} />
          <StatTile label="Bank" value={formatAmount(d.bank, scale)} meta={count(d.cashAccounts.filter((a) => a.kind === 'Bank').length, 'bank account')} />
          <StatTile label="Receivables" value={formatAmount(d.receivables, scale)} meta="Owed by customers" />
          <StatTile label="Payables" value={formatAmount(d.payables, scale)} meta="Owed to vendors" />
          <StatTile label="Revenue This Year" value={formatAmount(d.revenueYearToDate, scale)} meta={`Expenses ${formatAmount(d.expensesYearToDate, scale)}`} />
          <StatTile label="Profit This Year" value={formatAmount(d.profitYearToDate, scale)} meta={d.fiscalYear ? `Since ${formatDate(d.fiscalYear.startDate)}` : 'No fiscal year covers today'} />
          <StatTile label="Tax Due" value={formatAmount(d.tax.netDue, scale)} meta="Payable less recoverable" />
          {canPeriods && (
            <StatTile
              label="Current Period"
              value={current && <StatusBadge status={current.state} />}
              meta={current && `${formatDate(current.startDate)} to ${formatDate(current.endDate)}`}
            >
              <ErrorAlert error={periods.error} onRetry={periods.reload} />
              {periods.data && !current && (
                <p>
                  No fiscal period covers today. <Link to="/periods">Create the fiscal year</Link>.
                </p>
              )}
            </StatTile>
          )}
        </Tiles>
      )}

      {d && d.cashAccounts.length > 0 && (
        <Card title="Cash and Bank Accounts">
          <Table>
            <thead>
              <tr>
                <th scope="col">Ledger</th>
                <th scope="col">Kind</th>
                <th scope="col" className="num">
                  Balance
                </th>
              </tr>
            </thead>
            <tbody>
              {d.cashAccounts.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link to={`/accounts/${a.id}`}>
                      {a.code} · {a.name}
                    </Link>
                  </td>
                  <td>{a.kind}</td>
                  <td className="num">{formatBalance(a.balance, scale)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      {!canReports && (
        <Alert tone="info">Balances need the {P.ReportsView} permission. Ask an administrator if you should see them.</Alert>
      )}
      <Card title="Quick Actions">
        <div className="actions">
          {can(P.ApprovalsDecide) && <ButtonLink to="/approvals">Approvals</ButtonLink>}
          {can(P.DocJournalsView) && <ButtonLink to="/journals/drafts">Journal Drafts</ButtonLink>}
          {canReports && <ButtonLink to="/reports/profit-and-loss">Profit &amp; Loss</ButtonLink>}
          {canReports && <ButtonLink to="/reports/balance-sheet">Balance Sheet</ButtonLink>}
          {canPeriods && <ButtonLink to="/periods">Periods and Close</ButtonLink>}
        </div>
      </Card>
    </>
  );
}
