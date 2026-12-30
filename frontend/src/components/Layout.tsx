import { env } from '../config/env';
import { Suspense, useEffect, useRef, useState, type CSSProperties } from 'react';
import { NavLink, Outlet, matchPath, useLocation } from 'react-router-dom';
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
interface NavSection {
  title?: string;
  items: NavItem[];
}
interface NavGroup {
  group: string;
  sections: NavSection[];
}

/**
 * Top navigation: category, then sub-category columns, then pages. Groups follow docs/menu-structure.md.
 * Only screens the API serves today are listed. An item shows only when the user holds its view permission,
 * an empty section or group is hidden (menu rule 2), and a group with a single page is a plain link.
 */
const NAV: NavGroup[] = [
  { group: 'Dashboard', sections: [{ items: [{ to: '/', label: 'Dashboard', permission: P.ChartView }] }] },
  { group: 'Approvals', sections: [{ items: [{ to: '/approvals', label: 'Approvals', permission: P.ApprovalsDecide }] }] },
  {
    group: 'Sales',
    sections: [
      {
        title: 'Documents',
        items: [
          { to: '/sales-invoices', label: 'Sales Invoices', permission: P.SalesView },
          { to: '/credit-notes', label: 'Credit Notes', permission: P.SalesView },
        ],
      },
      { title: 'Masters', items: [{ to: '/customers', label: 'Customers', permission: P.ConfigView }] },
    ],
  },
  {
    group: 'Purchase',
    sections: [
      {
        title: 'Documents',
        items: [
          { to: '/purchase-invoices', label: 'Purchase Invoices', permission: P.PurchasesView },
          { to: '/debit-notes', label: 'Debit Notes', permission: P.PurchasesView },
        ],
      },
      { title: 'Masters', items: [{ to: '/vendors', label: 'Vendors', permission: P.ConfigView }] },
    ],
  },
  {
    group: 'Accounts',
    sections: [
      {
        title: 'Journals',
        items: [
          { to: '/journals/drafts', label: 'Journal Drafts', permission: P.DocJournalsView },
          { to: '/journals', label: 'Posted Vouchers', permission: P.VouchersView },
          ...(env.journalTemplates ? [{ to: '/journals/templates', label: 'Journal Templates', permission: P.DocJournalsView }] : []),
        ],
      },
      { title: 'Close', items: [{ to: '/periods', label: 'Periods and Close', permission: P.PeriodsView }] },
    ],
  },
  {
    group: 'Reports',
    sections: [
      {
        title: 'Financial Statements',
        items: [
          { to: '/reports/profit-and-loss', label: 'Profit & Loss', permission: P.ReportsView },
          { to: '/reports/balance-sheet', label: 'Balance Sheet', permission: P.ReportsView },
          { to: '/reports/cash-flow', label: 'Cash Flow', permission: P.ReportsView },
          { to: '/reports/trial-balance', label: 'Trial Balance', permission: P.ReportsView },
        ],
      },
      {
        title: 'Books',
        items: [
          { to: '/reports/day-book', label: 'Day Book Details', permission: P.ReportsView },
          { to: '/reports/cash-book', label: 'Cash Book', permission: P.ReportsView },
          { to: '/reports/bank-book', label: 'Bank Book', permission: P.ReportsView },
          { to: '/reports/sub-ledger', label: 'Ledger Wise Sub Ledger', permission: P.ReportsView },
        ],
      },
      { title: 'Controls', items: [{ to: '/reports/integrity', label: 'Integrity Check', permission: P.IntegrityView }] },
    ],
  },
  {
    group: 'Configurations',
    sections: [
      {
        title: 'Organisation',
        items: [
          { to: '/setup/company', label: 'Company', permission: P.ConfigView },
          { to: '/setup/branches', label: 'Branches', permission: P.ConfigView },
          { to: '/setup/hierarchy-nodes', label: 'Business Segments', permission: P.ConfigView },
          { to: '/setup', label: 'Masters', permission: P.ConfigView },
        ],
      },
      {
        title: 'Ledger',
        items: [
          { to: '/accounts', label: 'General Ledger', permission: P.ChartView },
          { to: '/account-roles', label: 'Ledger Roles', permission: P.ChartView },
          { to: '/sub-ledgers', label: 'Sub Ledgers', permission: P.ChartView },
          { to: '/reference', label: 'Ledger Reference Data', permission: P.ChartView },
        ],
      },
      { title: 'Documents', items: [{ to: '/numbering', label: 'Numbering Series', permission: P.PeriodsView }] },
    ],
  },
  {
    group: 'Administration',
    sections: [
      {
        title: 'Access',
        items: [
          { to: '/admin/users', label: 'Users', permission: P.UsersManage },
          { to: '/admin/roles', label: 'User Roles', permission: P.UsersManage },
          { to: '/admin/role-assignments', label: 'Role Assignments', permission: P.UsersManage },
          { to: '/admin/api-keys', label: 'API Keys', permission: P.UsersManage },
        ],
      },
      { title: 'Workflow', items: [{ to: '/admin/approval-rules', label: 'Approval Rules', permission: P.ConfigView }] },
    ],
  },
];

/** Paths whose NavLink must match exactly, so a parent path does not light up on its children. */
const EXACT = new Set(['/', '/journals', '/setup']);

function initials(name: string | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

function slug(group: string) {
  return `nav-${group.toLowerCase().replace(/\s+/g, '-')}`;
}

export function Layout() {
  const { user, can, signOut } = useAuth();
  const { book } = useReference();
  const location = useLocation();
  // `open` is the category (or 'user') whose menu shows; `navOpen` is the whole menu below 1200px.
  const [open, setOpen] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const barRef = useRef<HTMLElement>(null);

  // A new page closes every menu.
  useEffect(() => {
    setOpen(null);
    setNavOpen(false);
  }, [location.pathname]);

  // Esc and a click outside the bar close the menus; Esc returns focus to the category button.
  useEffect(() => {
    if (!open && !navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (open) document.getElementById(`${slug(open)}-button`)?.focus();
      setOpen(null);
      setNavOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpen(null);
        setNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, navOpen]);

  const toggle = (key: string) => setOpen((o) => (o === key ? null : key));

  const groups = NAV.map(({ group, sections }) => ({
    group,
    sections: sections.map((s) => ({ ...s, items: s.items.filter((i) => can(i.permission)) })).filter((s) => s.items.length > 0),
  })).filter((g) => g.sections.length > 0);

  const link = (i: NavItem) => (
    <NavLink to={i.to} end={EXACT.has(i.to)}>
      {i.label}
    </NavLink>
  );

  return (
    <div className={navOpen ? 'shell nav-open' : 'shell'}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="appbar" ref={barRef}>
        <Button
          variant="icon"
          className="menu-button"
          aria-label="Menu"
          aria-controls="topnav"
          aria-expanded={navOpen}
          onClick={() => setNavOpen((o) => !o)}
        >
          ☰
        </Button>
        <div className="brand">
          {/* White logo on brand blue, product name beside it after a thin line (UI rules 2.4). */}
          <Logo variant="white" height={24} />
          <span className="product-name">{PRODUCT_NAME}</span>
        </div>
        <nav className="topnav" id="topnav" aria-label="Main">
          <ul className="topnav-groups">
            {groups.map(({ group, sections }) => {
              const items = sections.flatMap((s) => s.items);
              const active = items.some((i) => matchPath({ path: i.to, end: i.to === '/' }, location.pathname));
              if (items.length === 1) {
                const only = items[0]!;
                return (
                  <li key={group} className="topnav-group">
                    <NavLink to={only.to} end={EXACT.has(only.to)} className="topnav-trigger">
                      {group}
                    </NavLink>
                  </li>
                );
              }
              const id = slug(group);
              const isOpen = open === group;
              return (
                <li key={group} className={`topnav-group${isOpen ? ' open' : ''}`}>
                  <button
                    type="button"
                    id={`${id}-button`}
                    className={`topnav-trigger${active ? ' active' : ''}`}
                    aria-expanded={isOpen}
                    aria-controls={`${id}-menu`}
                    onClick={() => toggle(group)}
                  >
                    {group}
                    <span className="chevron" aria-hidden="true" />
                  </button>
                  <div className="topnav-panel" id={`${id}-menu`} hidden={!isOpen} style={{ '--cols': sections.length } as CSSProperties}>
                    {sections.map((s) => (
                      <div key={s.title ?? group} className="topnav-section">
                        {s.title && <span className="topnav-section-title">{s.title}</span>}
                        <ul>
                          {s.items.map((i) => (
                            <li key={i.to}>{link(i)}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </nav>
        {book && (
          <span className="book-chip" title="Book and base currency">
            {book.name} · {book.baseCurrency}
          </span>
        )}
        <div className={`user-menu${open === 'user' ? ' open' : ''}`}>
          <button
            type="button"
            id="nav-user-button"
            className="user-chip"
            aria-label={`Signed in as ${user?.name ?? ''}`}
            aria-expanded={open === 'user'}
            aria-controls="nav-user-menu"
            onClick={() => toggle('user')}
          >
            <span className="user-avatar" aria-hidden="true">
              {initials(user?.name)}
            </span>
            <span className="user-name">
              <span className="sr-only">Signed in as </span>
              {user?.name}
            </span>
            <span className="chevron" aria-hidden="true" />
          </button>
          <div className="topnav-panel user-panel" id="nav-user-menu" hidden={open !== 'user'}>
            <p className="user-panel-name">{user?.name}</p>
            {book && (
              <p className="muted small">
                {book.name} · {book.baseCurrency}
              </p>
            )}
            <Button size="sm" onClick={() => signOut()}>
              Sign out
            </Button>
          </div>
        </div>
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
  );
}
