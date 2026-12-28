import { env } from '../config/env';
import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { P, type Permission } from '../auth/permissions';
import { useReference } from '../features/reference/ReferenceProvider';
import { Logo, PRODUCT_NAME } from './Brand';
import { Button } from './Button';
import { ErrorBoundary } from './ErrorBoundary';
import { Loading } from './Feedback';

interface NavItem {
  to: string;
  label: string;
  permission: Permission;
}

/**
 * Menu groups follow docs/menu-structure.md. Only screens the API serves today are listed;
 * Sales, Purchases, Cash and bank and Tax arrive with their modules (see PROGRESS.md). An item shows only when the user holds its view permission, and an
 * empty group is hidden (menu rule 2).
 */
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Home',
    items: [
      { to: '/', label: 'Dashboard', permission: P.ChartView },
      { to: '/approvals', label: 'Approvals', permission: P.ApprovalsDecide },
    ],
  },
  {
    group: 'Sales',
    items: [
      { to: '/sales-invoices', label: 'Sales invoices', permission: P.SalesView },
      { to: '/credit-notes', label: 'Credit notes', permission: P.SalesView },
    ],
  },
  {
    group: 'Purchases',
    items: [
      { to: '/purchase-invoices', label: 'Purchase invoices', permission: P.PurchasesView },
      { to: '/debit-notes', label: 'Debit notes', permission: P.PurchasesView },
    ],
  },
  {
    group: 'Accounting',
    items: [
      { to: '/journals/drafts', label: 'Journal drafts', permission: P.DocJournalsView },
      { to: '/journals', label: 'Posted vouchers', permission: P.VouchersView },
      ...(env.journalTemplates ? [{ to: '/journals/templates', label: 'Journal templates', permission: P.DocJournalsView }] : []),
      { to: '/periods', label: 'Periods and close', permission: P.PeriodsView },
    ],
  },
  {
    group: 'Reports',
    items: [
      { to: '/reports/profit-and-loss', label: 'Profit and loss', permission: P.ReportsView },
      { to: '/reports/balance-sheet', label: 'Balance sheet', permission: P.ReportsView },
      { to: '/reports/cash-flow', label: 'Cash flow', permission: P.ReportsView },
      { to: '/reports/day-book', label: 'Day book', permission: P.ReportsView },
      { to: '/reports/cash-book', label: 'Cash book', permission: P.ReportsView },
      { to: '/reports/bank-book', label: 'Bank book', permission: P.ReportsView },
      { to: '/reports/trial-balance', label: 'Trial balance', permission: P.ReportsView },
      { to: '/reports/sub-ledger', label: 'Sub-ledger report', permission: P.ReportsView },
      { to: '/reports/integrity', label: 'Integrity check', permission: P.IntegrityView },
    ],
  },
  {
    group: 'Setup',
    items: [
      { to: '/setup/company', label: 'Company', permission: P.ConfigView },
      { to: '/setup', label: 'Masters', permission: P.ConfigView },
      { to: '/setup/branches', label: 'Branches', permission: P.ConfigView },
      { to: '/setup/hierarchy-nodes', label: 'Business segments', permission: P.ConfigView },
      { to: '/accounts', label: 'Chart of accounts', permission: P.ChartView },
      { to: '/account-roles', label: 'Account roles', permission: P.ChartView },
      { to: '/sub-ledgers', label: 'Sub-ledgers', permission: P.ChartView },
      { to: '/numbering', label: 'Numbering series', permission: P.PeriodsView },
      { to: '/reference', label: 'Ledger reference data', permission: P.ChartView },
    ],
  },
  {
    group: 'Administration',
    items: [
      { to: '/admin/users', label: 'Users', permission: P.UsersManage },
      { to: '/admin/roles', label: 'Roles and permissions', permission: P.UsersManage },
      { to: '/admin/role-assignments', label: 'Role assignments', permission: P.UsersManage },
      { to: '/admin/approval-rules', label: 'Approval rules', permission: P.ConfigView },
    ],
  },
];

function initials(name: string | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

export function Layout() {
  const { user, can, signOut } = useAuth();
  const { book } = useReference();
  const location = useLocation();
  // Below 900px the sidebar is a drawer (UI rules 3.3); choosing a page closes it.
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setNavOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);

  return (
    <div className={navOpen ? 'shell nav-open' : 'shell'}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar" id="sidebar">
        <div className="brand">
          {/* White logo on brand blue, product name beside it after a thin line (UI rules 2.4). */}
          <Logo variant="white" height={28} />
          <span className="product-name">{PRODUCT_NAME}</span>
        </div>
        {book && (
          <span className="muted brand-book">
            {book.name} · {book.baseCurrency}
          </span>
        )}
        <nav aria-label="Main">
          {NAV.map(({ group, items }) => {
            const visible = items.filter((i) => can(i.permission));
            if (visible.length === 0) return null;
            return (
              <div key={group} className="nav-group">
                <span className="nav-group-title">{group}</span>
                <ul>
                  {visible.map((i) => (
                    <li key={i.to}>
                      <NavLink to={i.to} end={i.to === '/' || i.to === '/journals' || i.to === '/setup'} onClick={() => setNavOpen(false)}>
                        {i.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="nav-scrim" aria-hidden="true" onClick={() => setNavOpen(false)} />
      <div className="main-column">
        <header className="topbar">
          <Button
            variant="icon"
            className="menu-button"
            aria-label="Menu"
            aria-controls="sidebar"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((o) => !o)}
          >
            ☰
          </Button>
          <span className="user-chip">
            <span className="user-avatar" aria-hidden="true">
              {initials(user?.name)}
            </span>
            <span>
              <span className="sr-only">Signed in as </span>
              {user?.name}
            </span>
          </span>
          <Button size="sm" onClick={() => signOut()}>
            Sign out
          </Button>
        </header>
        <main id="main" className="content" tabIndex={-1}>
          <div className="print-only print-brand">
            <Logo height={32} />
          </div>
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
