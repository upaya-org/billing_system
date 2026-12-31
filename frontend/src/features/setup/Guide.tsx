import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { setupApi, type SetupStatus, type SetupStep } from '../../api/setup';
import { Button } from '../../components/Button';
import { ErrorAlert } from '../../components/Feedback';
import { Modal, ModalActions } from '../../components/Modal';
import { NAV, navSlug } from '../../components/nav';
import { env } from '../../config/env';
import { useMutation } from '../../hooks/useMutation';
import { useSetup } from './context';
import { stopFor, type Stop } from './guideSteps';

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * The setup guide (spec 3.1): welcome popup, progress panel, and the dimmed screen with a highlight
 * and arrow text that leads to the step's page through the top-bar menu, then field by field to Save.
 * `shell`: before the books exist there is no menu; the page shown is already the step's page.
 */
export function Guide({ shell = false }: { shell?: boolean }) {
  const { status, guideVisible, setGuideVisible } = useSetup();
  // The welcome shows while nothing is done yet (a first sign-in); someone coming back resumes at their step.
  // Nothing is kept in the browser (docs/security.md 2.3).
  const [welcomed, setWelcomed] = useState(false);
  if (!status || status.complete || !status.canSetup) return null;

  const current = status.steps.find((s) => s.step === status.current) ?? null;
  const fresh = status.current === 1 && !status.steps.some((s) => s.state === 'Done');
  const start = () => {
    setWelcomed(true);
    setGuideVisible(true);
  };
  return (
    <>
      <Progress status={status} shell={shell} />
      <Modal open={fresh && !welcomed} title="Let's set up your billing system" onClose={start}>
        <p>Thirteen steps, in order. The guide shows each page and field; you can leave and come back, and it picks up where you stopped.</p>
        <ol className="setup-welcome-steps">
          {status.steps.map((s) => (
            <li key={s.step}>{s.title}</li>
          ))}
        </ol>
        <ModalActions>
          <Button variant="primary" onClick={start}>
            Start setup
          </Button>
        </ModalActions>
      </Modal>
      {(welcomed || !fresh) && guideVisible && current && <Overlay key={current.step} step={current} status={status} shell={shell} />}
    </>
  );
}

/** The side panel: every step as Done, Current, Later or Locked; a bar with "Step 3 of 13" on small screens. */
function Progress({ status, shell }: { status: SetupStatus; shell: boolean }) {
  const { guideVisible, setGuideVisible } = useSetup();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const later = useMutation(useCallback((_: void, key: string) => setupApi.answers({ balancesAnswer: 'Later' }, key), []));
  const finish = useMutation(useCallback((_: void, key: string) => setupApi.complete(key), []));
  const total = status.steps.length;
  const here = status.current ?? total;

  useEffect(() => {
    document.documentElement.classList.add('setup-guide-on');
    return () => document.documentElement.classList.remove('setup-guide-on');
  }, []);

  // Going back to a finished step is allowed; jumping ahead is not.
  const go = (s: SetupStep) => {
    if (shell || s.state === 'Locked') return;
    navigate(stopFor(s, status).path);
    setOpen(false);
  };
  return (
    <aside className={`setup-progress${open ? ' open' : ''}`} aria-label="Setup progress">
      <button type="button" className="setup-progress-toggle" aria-expanded={open} aria-controls="setup-progress-list" onClick={() => setOpen((o) => !o)}>
        <span>
          Step {here} of {total}
        </span>
        <span className="chevron" aria-hidden="true" />
      </button>
      <div className="setup-progress-body" id="setup-progress-list">
        <h2 className="setup-progress-title">Setup</h2>
        <p className="muted small">
          Step {here} of {total}
        </p>
        <ol className="setup-steps">
          {status.steps.map((s) => (
            <li key={s.step} className={`setup-step setup-step-${s.state.toLowerCase()}`} aria-current={s.state === 'Current' ? 'step' : undefined}>
              {s.state === 'Locked' || shell ? (
                <span className="setup-step-name">{s.title}</span>
              ) : (
                <button type="button" className="setup-step-name" onClick={() => go(s)}>
                  {s.title}
                </button>
              )}
              <span className="setup-step-state">{s.state === 'Done' ? '✓ Done' : s.state}</span>
              {s.key === 'opening-balances' && s.state === 'Current' && status.balancesAnswer === null && (
                <Button size="sm" variant="ghost" disabled={later.pending} onClick={() => void later.run()}>
                  Do this later
                </Button>
              )}
            </li>
          ))}
        </ol>
        <ErrorAlert error={later.error ?? finish.error} />
        {status.current === null && (
          <Button variant="primary" block data-setup="setup.finish" disabled={finish.pending} onClick={() => void finish.run()}>
            {finish.pending ? 'Finishing…' : 'Finish setup'}
          </Button>
        )}
        {!guideVisible && status.current !== null && (
          <Button size="sm" block onClick={() => setGuideVisible(true)}>
            Show the guide
          </Button>
        )}
      </div>
    </aside>
  );
}

type Target = { el: HTMLElement; marker: string | null; index: number; nav: boolean };

/** The step's menu item in the top bar, opening its panel (and the menu on small screens) first. */
function navTarget(path: string, opened: { current: boolean }): HTMLElement | null {
  const link = document.querySelector<HTMLElement>(`#topnav a[href="${path}"]`);
  if (link && link.getClientRects().length > 0) return link;
  const group = NAV.find((g) => g.sections.some((s) => s.items.some((i) => i.to === path)));
  if (!group) return null;
  const menu = document.querySelector<HTMLElement>('.menu-button');
  const button = document.getElementById(`${navSlug(group.group)}-button`);
  // Opened until seen open once (a remount of the layout closes its menus); after that, closing it is the user's choice.
  if (!opened.current && button) {
    if (button.getAttribute('aria-expanded') === 'true') opened.current = true;
    else {
      if (menu && menu.getClientRects().length > 0 && menu.getAttribute('aria-expanded') !== 'true') menu.click();
      button.click();
    }
  }
  if (button && button.getClientRects().length > 0) return button;
  return menu && menu.getClientRects().length > 0 ? menu : null;
}

/** The first marker from `from` that is on screen, preferring an open dialog's own fields. */
function markerTarget(stop: Stop, from: number): Target | null {
  const dialog = document.querySelector('dialog[open]');
  const look = (start: number) => {
    for (let i = start; i < stop.markers.length; i++) {
      const el = (dialog ?? document).querySelector<HTMLElement>(`[data-setup="${stop.markers[i]}"]`);
      if (el && el.getClientRects().length > 0) return { el, marker: stop.markers[i]!, index: i, nav: false };
    }
    return null;
  };
  return look(from) ?? look(0); // a closed form starts the walk again
}

const isControl = (el: Element) => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
const focusable = (el: HTMLElement) => (isControl(el) || el.tagName === 'BUTTON' || el.tagName === 'A' ? el : el.querySelector<HTMLElement>('input, select, textarea, button'));
const isField = (el: HTMLElement) => !(el.tagName === 'BUTTON' || el.tagName === 'A') && !!el.querySelector('input, select, textarea');

const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);

function labelOf(el: HTMLElement) {
  const text = el.querySelector('.field-label')?.textContent ?? el.getAttribute('aria-label') ?? el.textContent ?? '';
  return text.replace(/\s*\*\s*$/, '').trim();
}

function Overlay({ step, status, shell }: { step: SetupStep; status: SetupStatus; shell: boolean }) {
  const { setGuideVisible } = useSetup();
  const location = useLocation();
  const navigate = useNavigate();
  const stop = stopFor(step, status);
  const onPage = shell || location.pathname === stop.path;
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState<Target | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const opened = useRef(false);
  const focused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setIndex(0);
    opened.current = false;
  }, [stop.path, onPage]);

  // ponytail: polls the page 4 times a second for the marker and its box; a MutationObserver if this shows up in profiles.
  useEffect(() => {
    const tick = () => {
      const t = onPage ? markerTarget(stop, index) : (() => {
        const el = navTarget(stop.path, opened);
        return el ? { el, marker: null, index: -1, nav: true } : null;
      })();
      setTarget((prev) => (prev?.el === t?.el && prev?.index === t?.index ? prev : t));
      const r = t?.el.getBoundingClientRect() ?? null;
      setRect((prev) => (prev && r && prev.top === r.top && prev.left === r.left && prev.width === r.width && prev.height === r.height ? prev : r));
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
    // stop is rebuilt each render from the same step; its path and markers are what matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onPage, index, stop.path, stop.markers.join()]);

  // Focus moves to the highlighted field, once per new target (spec 3.5: keyboard reachable).
  useLayoutEffect(() => {
    if (!target || focused.current === target.el) return;
    focused.current = target.el;
    target.el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
    focusable(target.el)?.focus({ preventScroll: true });
  }, [target]);

  // A click on a button, or leaving a filled-in field, moves the highlight on.
  useEffect(() => {
    if (!target || target.nav) return;
    const el = target.el;
    const next = () => setIndex(target.index + 1);
    if (!isField(el)) {
      el.addEventListener('click', next);
      return () => el.removeEventListener('click', next);
    }
    const left = (e: FocusEvent) => {
      if (el.contains(e.relatedTarget as Node | null)) return;
      const c = el.querySelector<HTMLInputElement>('input, select, textarea');
      if (c && (c.type === 'checkbox' || c.type === 'radio' || c.value.trim() !== '')) next();
    };
    el.addEventListener('focusout', left);
    return () => el.removeEventListener('focusout', left);
  }, [target]);

  // Escape hides the guide; "Show the guide" in the panel brings it back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setGuideVisible(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [setGuideVisible]);

  const head = `Step ${step.step} of ${status.steps.length}`;
  const what = !onPage
    ? `open ${stop.page}`
    : target?.marker
      ? isField(target.el)
        ? `fill in ${labelOf(target.el)}${stop.say?.[target.marker] ? `, ${lower(stop.say[target.marker]!)}` : ''}`
        : lower(stop.say?.[target.marker] ?? `select ${labelOf(target.el)}`)
      : step.title;
  const text = `${head}: ${what}`;
  const missing = step.missing[0];
  const container = target?.el.closest('dialog') ?? document.body;

  const pad = 6;
  const below = rect ? rect.bottom + 180 < window.innerHeight : true;
  const style = rect
    ? {
        top: below ? rect.bottom + pad + 12 : undefined,
        bottom: below ? undefined : window.innerHeight - rect.top + pad + 12,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 352)),
      }
    : undefined;

  return createPortal(
    <div className="guide" data-motion={reducedMotion() ? 'reduce' : 'full'}>
      {rect ? (
        <div className="guide-spot" style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
      ) : (
        <div className="guide-dim" />
      )}
      <div className={`guide-callout${rect ? (below ? ' below' : ' above') : ' center'}`} style={style}>
        <p className="guide-callout-step">{head}</p>
        <p className="guide-callout-text">{what.charAt(0).toUpperCase() + what.slice(1)}</p>
        {missing && <p className="muted small">Still needed: {missing}</p>}
        <div className="guide-callout-actions">
          {!onPage && (
            <Button size="sm" variant="primary" onClick={() => navigate(stop.path)}>
              Open {stop.page}
            </Button>
          )}
          {onPage && target && isField(target.el) && (
            <Button size="sm" onClick={() => setIndex(target.index + 1)}>
              Next
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setGuideVisible(false)}>
            Hide (Esc)
          </Button>
        </div>
      </div>
      <div className="sr-only" aria-live="polite">
        {text}
      </div>
    </div>,
    container,
  );
}

/** Documents ready in this build; Part B ones only once their flag is on (spec 3.3). */
export function readyDocuments(): string[] {
  return [
    'sales and purchase invoices',
    'credit and debit notes',
    ...(env.partB.customerDebitNotes ? ['debit notes to customers'] : []),
    ...(env.partB.receipts ? ['receipts'] : []),
    ...(env.partB.payments ? ['payments'] : []),
    'journals',
  ];
}

function sentence(items: string[]) {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Setup is complete", once, when setup finishes in this browser. */
export function FinalModal({ show }: { show: boolean }) {
  const [closed, setClosed] = useState(false);
  const navigate = useNavigate();
  const close = (to: string) => {
    setClosed(true);
    navigate(to);
  };
  return (
    <Modal open={show && !closed} title="Setup is complete" onClose={() => setClosed(true)}>
      <p>You can now create {sentence(readyDocuments())}.</p>
      <ModalActions>
        <Button onClick={() => close('/')}>Go to dashboard</Button>
        <Button variant="primary" onClick={() => close('/sales-invoices/new')}>
          Create first invoice
        </Button>
      </ModalActions>
    </Modal>
  );
}
