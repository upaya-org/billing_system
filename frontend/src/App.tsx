import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { IdleTimeout } from './auth/IdleTimeout';
import { LoginPage } from './auth/LoginPage';
import { P, type Permission } from './auth/permissions';
import { RequirePermission } from './auth/RequirePermission';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ErrorAlert, Spinner } from './components/Feedback';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/Toast';
import { env } from './config/env';
import { ReferenceProvider, useReference } from './features/reference/ReferenceProvider';

// Each screen is its own chunk, loaded on first visit.
const DashboardPage = lazy(() => import('./features/dashboard/DashboardPage'));
const SetupBooksPage = lazy(() => import('./features/setup/SetupBooksPage'));
const AccountsPage = lazy(() => import('./features/chart/AccountsPage'));
const AccountDetailPage = lazy(() => import('./features/chart/AccountDetailPage'));
const AccountRolesPage = lazy(() => import('./features/chart/AccountRolesPage'));
const SubLedgersPage = lazy(() => import('./features/subledgers/SubLedgersPage'));
const PeriodsPage = lazy(() => import('./features/periods/PeriodsPage'));
const NumberSeriesPage = lazy(() => import('./features/numbering/NumberSeriesPage'));
const VouchersPage = lazy(() => import('./features/journals/VouchersPage'));
const VoucherDetailPage = lazy(() => import('./features/journals/VoucherDetailPage'));
const JournalFormPage = lazy(() => import('./features/journals/JournalFormPage'));
const TrialBalancePage = lazy(() => import('./features/reports/TrialBalancePage'));
const SubLedgerReportPage = lazy(() => import('./features/reports/SubLedgerReportPage'));
const IntegrityPage = lazy(() => import('./features/reports/IntegrityPage'));
const ReferenceDataPage = lazy(() => import('./features/reference/ReferenceDataPage'));
const NotFoundPage = lazy(() => import('./features/system/NotFoundPage'));

const guard = (permission: Permission, page: ReactNode) => <RequirePermission permission={permission}>{page}</RequirePermission>;

function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={guard(P.ChartView, <DashboardPage />)} />
        <Route path="journals" element={guard(P.VouchersView, <VouchersPage />)} />
        <Route path="journals/new" element={guard(P.JournalsPost, <JournalFormPage />)} />
        <Route path="journals/:voucherId" element={guard(P.VouchersView, <VoucherDetailPage />)} />
        <Route path="periods" element={guard(P.PeriodsView, <PeriodsPage />)} />
        <Route path="accounts" element={guard(P.ChartView, <AccountsPage />)} />
        <Route path="accounts/:accountId" element={guard(P.ChartView, <AccountDetailPage />)} />
        <Route path="account-roles" element={guard(P.ChartView, <AccountRolesPage />)} />
        <Route path="sub-ledgers" element={guard(P.ChartView, <SubLedgersPage />)} />
        <Route path="numbering" element={guard(P.PeriodsView, <NumberSeriesPage />)} />
        <Route path="reference" element={guard(P.ChartView, <ReferenceDataPage />)} />
        <Route path="reports/trial-balance" element={guard(P.ReportsView, <TrialBalancePage />)} />
        <Route path="reports/sub-ledger" element={guard(P.ReportsView, <SubLedgerReportPage />)} />
        <Route path="reports/integrity" element={guard(P.IntegrityView, <IntegrityPage />)} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

/** Waits for the books and masters; sends a fresh tenant to "open the books". */
function BooksGate() {
  const { status, error, refresh } = useReference();
  const { can } = useAuth();

  if (status === 'loading') return <Spinner label="Loading the books…" />;
  if (status === 'error') {
    return (
      <main className="content narrow">
        <h1>The books could not be loaded</h1>
        <ErrorAlert error={error} onRetry={refresh} />
      </main>
    );
  }
  if (status === 'needs-setup') {
    return can(P.BooksSetup) ? (
      <Suspense fallback={<Spinner />}>
        <SetupBooksPage />
      </Suspense>
    ) : (
      <main className="content narrow">
        <h1>The books are not set up yet</h1>
        <p>An administrator with the {P.BooksSetup} permission has to open the books first.</p>
      </main>
    );
  }
  return <AppRoutes />;
}

function AuthGate() {
  const { state, signOut, retry } = useAuth();
  switch (state.status) {
    case 'loading':
      return <Spinner label="Checking your session…" />;
    case 'unavailable':
      return (
        <main className="content narrow">
          <h1>Sign-in is not available</h1>
          <p className="alert alert-error">{state.message}</p>
          <button type="button" className="btn" onClick={retry}>
            Try again
          </button>
        </main>
      );
    case 'anonymous':
      return <LoginPage />;
    case 'authenticated':
      return (
        // key: a different user gets fresh masters, never the previous user's cache.
        <ReferenceProvider key={state.user.id}>
          <IdleTimeout timeoutMs={env.idleTimeoutMs} onTimeout={() => signOut('You were signed out after a period of inactivity.')} />
          <BooksGate />
        </ReferenceProvider>
      );
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <AuthGate />
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
