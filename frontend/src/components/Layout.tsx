import { Suspense } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { P, type Permission } from '../auth/permissions';
import { useReference } from '../features/reference/ReferenceProvider';
import { Logo } from './Brand';
import { Button } from './Button';
import { ErrorBoundary } from './ErrorBoundary';
import { Spinner } from './Feedback';

interface NavItem {
  to: string;
  label: string;
  permission: Permission;
}

/**
 * Menu groups follow docs/menu-structure.md. Only screens the ledger API serves today are
 * listed; Sales, Purchases, Cash and bank, Tax and Administration arrive with their modules
 * (see PROGRESS.md). An item shows only when the user holds its view permission, and an
 * empty group is hidden (menu rule 2).
 */
const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'Home', items: [{ to: '/', label: 'Dashboard', permission: P.ChartView }] },
  {
    group: 'Accounting',
    items: [
      { to: '/journals', label: 'Journal vouchers', permission: P.VouchersView },
      { to: '/periods', label: 'Periods and close', permission: P.PeriodsView },
    ],
  },
  {
    group: 'Reports',
    items: [
      { to: '/reports/trial-balance', label: 'Trial balance', permission: P.ReportsView },
      { to: '/reports/sub-ledger', label: 'Sub-ledger report', permission: P.ReportsView },
      { to: '/reports/integrity', label: 'Integrity check', permission: P.IntegrityView },
    ],
  },
  {
    group: 'Setup',
    items: [
      { to: '/accounts', label: 'Chart of accounts', permission: P.ChartView },
      { to: '/account-roles', label: 'Account roles', permission: P.ChartView },
      { to: '/sub-ledgers', label: 'Sub-ledgers', permission: P.ChartView },
      { to: '/numbering', label: 'Numbering series', permission: P.PeriodsView },
      { to: '/reference', label: 'Branches and segments', permission: P.ChartView },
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

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand">
          {/* Reverse colourway on brand blue: white word, orange marks (guide page 20). */}
          <Logo variant="reverse" height={30} />
          {book && (
            <span className="muted brand-book">
              {book.name} · {book.baseCurrency}
            </span>
          )}
        </div>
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
                      <NavLink to={i.to} end={i.to === '/'}>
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
      <div className="main-column">
        <header className="topbar">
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
            <Suspense fallback={<Spinner />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
