import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, BrowserRouter, Route, Routes } from 'react-router-dom';
import { KINDS } from './features/trade/kinds';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { IdleTimeout } from './auth/IdleTimeout';
import { LoginPage } from './auth/LoginPage';
import { SetPasswordPage } from './auth/SetPasswordPage';
import { P, type Permission } from './auth/permissions';
import { RequirePermission } from './auth/RequirePermission';
import { loadBffSession } from './auth/session';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthShell } from './components/Brand';
import { Button } from './components/Button';
import { Alert, ErrorAlert, Loading } from './components/Feedback';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/Toast';
import { env } from './config/env';
import { ReferenceProvider, useReference } from './features/reference/ReferenceProvider';

// Each screen is its own chunk, loaded on first visit.
const DashboardPage = lazy(() => import('./features/dashboard/DashboardPage'));
const SetupBooksPage = lazy(() => import('./features/setup/SetupBooksPage'));
const LedgersPage = lazy(() => import('./features/ledgers/LedgersPage'));
const LedgerDetailPage = lazy(() => import('./features/ledgers/LedgerDetailPage'));
const LedgerRolesPage = lazy(() => import('./features/ledgers/LedgerRolesPage'));
const SubLedgersPage = lazy(() => import('./features/subledgers/SubLedgersPage'));
const PeriodsPage = lazy(() => import('./features/periods/PeriodsPage'));
const NumberSeriesPage = lazy(() => import('./features/numbering/NumberSeriesPage'));
const PostedVouchersPage = lazy(() => import('./features/journals/PostedVouchersPage'));
const VoucherDetailPage = lazy(() => import('./features/journals/VoucherDetailPage'));
const JournalFormPage = lazy(() => import('./features/journals/JournalFormPage'));
const TrialBalancePage = lazy(() => import('./features/reports/TrialBalancePage'));
const LedgerWiseSubLedgerPage = lazy(() => import('./features/reports/LedgerWiseSubLedgerPage'));
const IntegrityPage = lazy(() => import('./features/reports/IntegrityPage'));
const ReferenceDataPage = lazy(() => import('./features/reference/ReferenceDataPage'));
const NotFoundPage = lazy(() => import('./features/system/NotFoundPage'));
const JournalDraftsPage = lazy(() => import('./features/documents/JournalDraftsPage'));
const JournalDocumentPage = lazy(() => import('./features/documents/JournalDocumentPage'));
const ApprovalsPage = lazy(() => import('./features/documents/ApprovalsPage'));
const JournalTemplatesPage = lazy(() => import('./features/documents/JournalTemplatesPage'));
const OpeningBalancesPage = lazy(() => import('./features/periods/OpeningBalancesPage'));
const ProfitAndLossPage = lazy(() => import('./features/reports/ProfitAndLossPage'));
const BalanceSheetPage = lazy(() => import('./features/reports/BalanceSheetPage'));
const CashFlowPage = lazy(() => import('./features/reports/CashFlowPage'));
const DayBookDetailsPage = lazy(() => import('./features/reports/DayBookDetailsPage'));
const CashBookPage = lazy(() => import('./features/reports/CashBookPage'));
const ConfigurationsPage = lazy(() => import('./features/configuration/ConfigurationsPage'));
const CompanyPage = lazy(() => import('./features/configuration/CompanyPage'));
const MasterPage = lazy(() => import('./features/configuration/MasterPage'));
const UserRolesPage = lazy(() => import('./features/configuration/UserRolesPage'));
const ApprovalRulesPage = lazy(() => import('./features/configuration/ApprovalRulesPage'));
const RoleAssignmentsPage = lazy(() => import('./features/configuration/RoleAssignmentsPage'));
const UsersPage = lazy(() => import('./features/configuration/UsersPage'));
const ApiKeysPage = lazy(() => import('./features/configuration/ApiKeysPage'));
const TradeListPage = lazy(() => import('./features/trade/TradeListPage'));
const TradeFormPage = lazy(() => import('./features/trade/TradeFormPage'));
const TradeDocumentPage = lazy(() => import('./features/trade/TradeDocumentPage'));
const PartiesPage = lazy(() => import('./features/parties/PartiesPage'));

const guard = (permission: Permission, page: ReactNode) => <RequirePermission permission={permission}>{page}</RequirePermission>;

function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={guard(P.ChartView, <DashboardPage />)} />
        <Route path="journals" element={guard(P.VouchersView, <PostedVouchersPage />)} />
        <Route path="journals/new" element={guard(P.DocJournalsDraft, <JournalFormPage />)} />
        <Route path="journals/drafts" element={guard(P.DocJournalsView, <JournalDraftsPage />)} />
        <Route path="journals/drafts/:docId" element={guard(P.DocJournalsView, <JournalDocumentPage />)} />
        <Route path="journals/drafts/:docId/edit" element={guard(P.DocJournalsDraft, <JournalFormPage />)} />
        {env.journalTemplates && <Route path="journals/templates" element={guard(P.DocJournalsView, <JournalTemplatesPage />)} />}
        <Route path="approvals" element={guard(P.ApprovalsDecide, <ApprovalsPage />)} />
        {Object.values(KINDS).map((k) => [
          <Route key={k.kind} path={k.kind} element={guard(k.view, <TradeListPage kind={k.kind} />)} />,
          <Route key={`${k.kind}-new`} path={`${k.kind}/new`} element={guard(k.draft, <TradeFormPage kind={k.kind} />)} />,
          <Route key={`${k.kind}-doc`} path={`${k.kind}/:docId`} element={guard(k.view, <TradeDocumentPage kind={k.kind} />)} />,
          <Route key={`${k.kind}-edit`} path={`${k.kind}/:docId/edit`} element={guard(k.draft, <TradeFormPage kind={k.kind} />)} />,
        ])}
        <Route path="customers" element={guard(P.ConfigView, <PartiesPage key="customers" kind="customers" />)} />
        <Route path="vendors" element={guard(P.ConfigView, <PartiesPage key="vendors" kind="vendors" />)} />
        <Route path="periods/opening-balances" element={guard(P.OpeningBalancesPost, <OpeningBalancesPage />)} />
        <Route path="journals/:voucherId" element={guard(P.VouchersView, <VoucherDetailPage />)} />
        <Route path="periods" element={guard(P.PeriodsView, <PeriodsPage />)} />
        <Route path="accounts" element={guard(P.ChartView, <LedgersPage />)} />
        <Route path="accounts/:accountId" element={guard(P.ChartView, <LedgerDetailPage />)} />
        <Route path="account-roles" element={guard(P.ChartView, <LedgerRolesPage />)} />
        <Route path="sub-ledgers" element={guard(P.ChartView, <SubLedgersPage />)} />
        <Route path="numbering" element={guard(P.PeriodsView, <NumberSeriesPage />)} />
        <Route path="reference" element={guard(P.ChartView, <ReferenceDataPage />)} />
        <Route path="reports/trial-balance" element={guard(P.ReportsView, <TrialBalancePage />)} />
        <Route path="reports/sub-ledger" element={guard(P.ReportsView, <LedgerWiseSubLedgerPage />)} />
        <Route path="reports/integrity" element={guard(P.IntegrityView, <IntegrityPage />)} />
        <Route path="reports/profit-and-loss" element={guard(P.ReportsView, <ProfitAndLossPage />)} />
        <Route path="reports/balance-sheet" element={guard(P.ReportsView, <BalanceSheetPage />)} />
        <Route path="reports/cash-flow" element={guard(P.ReportsView, <CashFlowPage />)} />
        <Route path="reports/day-book" element={guard(P.ReportsView, <DayBookDetailsPage />)} />
        <Route path="reports/cash-book" element={guard(P.ReportsView, <CashBookPage kind="cash" />)} />
        <Route path="reports/bank-book" element={guard(P.ReportsView, <CashBookPage kind="bank" />)} />
        <Route path="setup" element={guard(P.ConfigView, <ConfigurationsPage />)} />
        <Route path="setup/company" element={guard(P.ConfigView, <CompanyPage />)} />
        <Route path="setup/:resource" element={guard(P.ConfigView, <MasterPage />)} />
        <Route path="admin/approval-rules" element={guard(P.ConfigView, <ApprovalRulesPage />)} />
        <Route path="admin/users" element={guard(P.UsersManage, <UsersPage />)} />
        <Route path="admin/roles" element={guard(P.UsersManage, <UserRolesPage />)} />
        <Route path="admin/api-keys" element={guard(P.UsersManage, <ApiKeysPage />)} />
        <Route path="admin/role-assignments" element={guard(P.UsersManage, <RoleAssignmentsPage />)} />
        {/* Where a failed sign-in lands; once signed in, go home. */}
        <Route path="login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

/** Waits for the books and masters; sends a fresh tenant to "open the books". */
function BooksGate() {
  const { status, error, refresh } = useReference();
  const { can } = useAuth();

  if (status === 'loading') return <Loading label="Loading the books…" />;
  if (status === 'error') {
    return (
      <AuthShell title="The books could not be loaded">
        <ErrorAlert error={error} onRetry={refresh} />
      </AuthShell>
    );
  }
  if (status === 'needs-setup') {
    return can(P.BooksSetup) ? (
      <Suspense fallback={<Loading />}>
        <SetupBooksPage />
      </Suspense>
    ) : (
      <AuthShell title="The books are not set up yet">
        <p>
          An administrator with the <code>{P.BooksSetup}</code> permission has to open the books first.
        </p>
      </AuthShell>
    );
  }
  return <AppRoutes />;
}

// Any API call slides the server's idle timeout; a 401 here ends the session through the client.
const keepBffSessionAlive = () => void loadBffSession().catch(() => undefined);

function AuthGate() {
  const { state, signOut, retry } = useAuth();
  // The invite and reset link works whether or not someone is signed in on this browser.
  if (window.location.pathname === '/set-password') return <SetPasswordPage />;
  switch (state.status) {
    case 'loading':
      return <Loading label="Checking your session…" />;
    case 'unavailable':
      return (
        <AuthShell title="Sign-in is not available">
          <Alert tone="error">{state.message}</Alert>
          <Button onClick={retry}>Try again</Button>
        </AuthShell>
      );
    case 'anonymous':
      return <LoginPage />;
    case 'authenticated':
      return (
        // key: a different user gets fresh masters, never the previous user's cache.
        <ReferenceProvider key={state.user.id}>
          <IdleTimeout
            timeoutMs={Math.min(state.user.idleMs ?? env.idleTimeoutMs, env.idleTimeoutMs)}
            keepAlive={env.authMode === 'bff' ? keepBffSessionAlive : undefined}
            onTimeout={() => signOut('You were signed out after a period of inactivity.')}
          />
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
