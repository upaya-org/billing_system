import { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ledgerApi } from '../../api/ledger';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Badge, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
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
      <PageHeader title="Dashboard">{book?.name}</PageHeader>
      <div className="tiles">
        <section className="card tile">
          <h2>Books</h2>
          <p className="tile-value">{book?.baseCurrency}</p>
          <p className="muted small">
            {book?.moneyScale} decimals · {book?.locked ? `locked since ${formatDateTime(book.firstPostingAt)}` : 'not yet posted to'}
          </p>
        </section>
        {canPeriods && (
          <section className="card tile">
            <h2>Current period</h2>
            {periods.loading ? (
              <Spinner />
            ) : periods.error ? (
              <ErrorAlert error={periods.error} onRetry={periods.reload} />
            ) : current ? (
              <>
                <p className="tile-value">
                  <Badge tone={periodTone(current.state)}>{current.state}</Badge>
                </p>
                <p className="muted small">
                  {formatDate(current.startDate)} to {formatDate(current.endDate)}
                </p>
              </>
            ) : (
              <p>
                No fiscal period covers today. <Link to="/periods">Create the fiscal year</Link>.
              </p>
            )}
          </section>
        )}
        <section className="card tile">
          <h2>Chart of accounts</h2>
          <p className="tile-value">{accounts.filter((a) => a.active).length}</p>
          <p className="muted small">active accounts · {reference.branches.filter((b) => b.active).length} branches</p>
        </section>
      </div>
      <section className="card">
        <h2>Quick actions</h2>
        <div className="actions">
          {can(P.JournalsPost) && (
            <Link className="btn btn-primary" to="/journals/new">
              New journal voucher
            </Link>
          )}
          {can(P.ReportsView) && (
            <Link className="btn" to="/reports/trial-balance">
              Trial balance
            </Link>
          )}
          {can(P.VouchersView) && (
            <Link className="btn" to="/journals">
              Vouchers
            </Link>
          )}
        </div>
      </section>
    </>
  );
}
