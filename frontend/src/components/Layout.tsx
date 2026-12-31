import { Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, NavLink, Outlet, matchPath, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useReference } from '../features/reference/ReferenceProvider';
import { useSetup } from '../features/setup/context';
import { Logo, PRODUCT_NAME } from './Brand';
import { Button } from './Button';
import { ErrorBoundary } from './ErrorBoundary';
import { Loading } from './Feedback';
import { EXACT, navSlug as slug, trailOf, visibleNav, type NavGroup, type NavItem, type Trail } from './nav';

function initials(name: string | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

export function Layout() {
  const { user, can, signOut } = useAuth();
  const { book } = useReference();
  const { locked } = useSetup();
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

  const groups = visibleNav(can);
  const trail = trailOf(groups, location.pathname);
  // The overview page (/setup) is itself the full list, so only the pages under it get the side menu.
  const railGroup = trail?.group.rail ? trail.group : undefined;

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
            {groups.map(({ group, home, sections }) => {
              const items = sections.flatMap((s) => s.items);
              const active = trail?.group.group === group || (!!home && matchPath({ path: home, end: true }, location.pathname) !== null);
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
                  <div className="topnav-panel" id={`${id}-menu`} hidden={!isOpen} style={{ '--cols': Math.min(sections.length, 3) } as CSSProperties}>
                    {sections.map((s) => (
                      <div key={s.title ?? group} className="topnav-section">
                        {s.title && <span className="topnav-section-title">{s.title}</span>}
                        <ul>
                          {s.items.map((i) => (
                            <li key={i.to}>
                              {locked && s.lockedDuringSetup ? (
                                <span className="nav-locked" aria-disabled="true">
                                  {i.label}
                                  <span className="nav-locked-note">Finish setup first</span>
                                </span>
                              ) : (
                                link(i)
                              )}
                            </li>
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
        <Section group={railGroup} trail={trail}>
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </Section>
      </main>
    </div>
  );
}

/**
 * Configurations and Administration pages keep their group's menu beside the page, with the trail
 * above it, so going from Tax Codes to Tax Rates is one click and the way back is always in view.
 * Below 900 px the side menu folds behind a button that names the current page.
 */
function Section({ group, trail, children }: { group: NavGroup | undefined; trail: Trail | null; children: ReactNode }) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [location.pathname]);
  if (!group) return <>{children}</>;

  const here = trail?.group === group ? trail : null;
  const steps: { label: string; to?: string }[] = [{ label: group.group, to: group.home }];
  if (here) {
    steps.push({ label: here.section.title ?? group.group });
    if (!here.exact) steps.push({ label: here.item.label, to: here.item.to });
  }
  const link = (i: NavItem) => (
    <NavLink to={i.to} end={EXACT.has(i.to)}>
      {i.label}
    </NavLink>
  );

  return (
    <div className="section-layout">
      <nav className={`section-rail${open ? ' open' : ''}`} aria-label={group.group}>
        <button type="button" className="section-rail-toggle" aria-expanded={open} aria-controls="section-rail-list" onClick={() => setOpen((o) => !o)}>
          <span>
            <span className="muted small">{group.group}</span>
            <span className="section-rail-current">{here?.item.label ?? 'Overview'}</span>
          </span>
          <span className="chevron" aria-hidden="true" />
        </button>
        <div className="section-rail-list" id="section-rail-list">
          {group.home && (
            <NavLink to={group.home} end className="section-rail-home">
              {group.group}
            </NavLink>
          )}
          {group.sections.map((s) => (
            <div key={s.title ?? group.group} className="topnav-section">
              {s.title && <span className="topnav-section-title">{s.title}</span>}
              <ul>
                {s.items.map((i) => (
                  <li key={i.to}>{link(i)}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </nav>
      <div className="section-main">
        <nav className="trail" aria-label="You are here">
          <ol>
            {steps.map((st, n) => (
              <li key={n}>{st.to ? <Link to={st.to}>{st.label}</Link> : <span>{st.label}</span>}</li>
            ))}
          </ol>
        </nav>
        {children}
      </div>
    </div>
  );
}
