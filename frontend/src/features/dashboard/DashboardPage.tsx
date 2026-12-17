import { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { ButtonLink } from '../../components/Button';
import { Badge, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Card, StatTile, Tiles } from '../../components/Surfaces';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { formatDate, formatDateTime, todayIso } from '../../lib/dates';
import { useReference } from '../reference/ReferenceProvider';
import { periodTone } from '../periods/periodState';

/**
 * Ledger-only dashboard for now. The PRD's tiles (cash, receivables, payables, revenue,
 * tax due; FR-DB-1, gap G3) need balances by account role and arrive with Treasury and Sales.
 */
export default function DashboardPage() {
  useDocumentTitle('Dashboard');
  const { book, accounts, reference } = useReference();
  const { can } = useAuth();
  const today = todayIso();

  const canPeriods = can(P.PeriodsView);
  const periodLoader = useCallback((signal: AbortSignal) => ledgerApi.listPeriods(undefined, signal), []);
  const periods = useAsync(periodLoader, canPeriods);
  const current = periods.data?.find((p) => p.startDate <= today && today <= p.endDate);

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          can(P.JournalsPost) && (
            <ButtonLink variant="accent" to="/journals/new">
              New journal voucher
            </ButtonLink>
          )
        }
      >
        {book?.name}
      </PageHeader>
      <Tiles>
        <StatTile
          label="Books"
          value={book?.baseCurrency}
          meta={`${book?.moneyScale} decimals · ${book?.locked ? `locked since ${formatDateTime(book.firstPostingAt)}` : 'not yet posted to'}`}
        />
        {canPeriods && (
          <StatTile
            label="Current period"
            value={current && <Badge tone={periodTone(current.state)}>{current.state}</Badge>}
            meta={current && `${formatDate(current.startDate)} to ${formatDate(current.endDate)}`}
          >
            {periods.loading && <Spinner />}
            <ErrorAlert error={periods.error} onRetry={periods.reload} />
            {periods.data && !current && (
              <p>
                No fiscal period covers today. <Link to="/periods">Create the fiscal year</Link>.
              </p>
            )}
          </StatTile>
        )}
        <StatTile
          label="Chart of accounts"
          value={accounts.filter((a) => a.active).length}
          meta={`active accounts · ${reference.branches.filter((b) => b.active).length} branches`}
        />
      </Tiles>
      <Card title="Quick actions">
        <div className="actions">
          {can(P.VouchersView) && <ButtonLink to="/journals">Vouchers</ButtonLink>}
          {can(P.ReportsView) && <ButtonLink to="/reports/trial-balance">Trial balance</ButtonLink>}
          {can(P.PeriodsView) && <ButtonLink to="/periods">Periods and close</ButtonLink>}
          {can(P.ChartView) && <ButtonLink to="/accounts">Chart of accounts</ButtonLink>}
        </div>
      </Card>
    </>
  );
}
