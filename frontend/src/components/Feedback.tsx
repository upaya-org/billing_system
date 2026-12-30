import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { ApiError } from '../api/errors';
import { Button } from './Button';

/** Skeleton lines while a page, table or card loads (UI rules 4.4: no spinners outside buttons). */
export function Loading({ label = 'Loading…', lines = 3 }: { label?: string; lines?: number }) {
  return (
    <div className="skeleton" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton-line" aria-hidden="true" />
      ))}
    </div>
  );
}

export type AlertTone = 'error' | 'warning' | 'info' | 'success';

/**
 * A message block. error and warning are announced at once (role="alert"); info and success
 * politely (role="status"). Error red is never brand orange: orange means brand, not danger.
 */
export function Alert({ tone = 'info', title, children }: { tone?: AlertTone; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}>
      {title && <p className="alert-title">{title}</p>}
      {children}
    </div>
  );
}

/** An API error in plain words, with field errors listed and the support reference. */
export function ErrorAlert({ error, onRetry }: { error: ApiError | undefined; onRetry?: () => void }) {
  if (!error) return null;
  const fields = Object.entries(error.fieldErrors);
  return (
    <Alert tone="error" title={error.userMessage}>
      {fields.length > 0 && (
        <ul>
          {fields.map(([path, message]) => (
            <li key={path}>
              <code>{path || 'request'}</code>: {message}
            </li>
          ))}
        </ul>
      )}
      {error.userMessage !== error.message && error.code !== 'VALIDATION_FAILED' && <p className="small">{error.message}</p>}
      {error.correlationId && <p className="small">Reference: {error.correlationId}</p>}
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </Alert>
  );
}

/** What to show when a list or report has no rows; pass an action to say what to do next. */
export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p>{children}</p>
      {action}
    </div>
  );
}

/**
 * Every screen starts with this: optional back link ("← Journal drafts"), a one-line title,
 * a one-line subtitle, and actions on the right with the main action last.
 */
export function PageHeader({
  title,
  back,
  actions,
  children,
}: {
  title: string;
  back?: { to: string; label: string };
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        {back && (
          <Link className="back-link" to={back.to}>
            ← {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {children && <div className="muted page-intro">{children}</div>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export type BadgeTone = 'neutral' | 'good' | 'warn' | 'bad' | 'info';

/** A pill with words. Colour is never the only signal: the word itself says the state. */
export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/**
 * Every record status mapped once to the five tones of UI rules 6.3, so a status looks the same
 * on every screen. Green good or finished, blue moving, amber waiting, red needs fixing, grey ended.
 * docs/ui_guidelines.md section 1 lists the same table.
 */
const STATUS: Record<string, { tone: BadgeTone; label?: string }> = {
  Active: { tone: 'good' },
  Inactive: { tone: 'neutral' },
  Open: { tone: 'info' },
  SoftClosed: { tone: 'warn', label: 'Soft Closed' },
  Closed: { tone: 'neutral' },
  Draft: { tone: 'warn' },
  Submitted: { tone: 'warn', label: 'Pending' },
  Pending: { tone: 'warn', label: 'Pending' },
  Approved: { tone: 'good' },
  Rejected: { tone: 'bad' },
  Issued: { tone: 'good' },
  Discarded: { tone: 'neutral' },
  Reversed: { tone: 'neutral' },
  Voided: { tone: 'neutral', label: 'Cancelled' },
};

/** The words for a status, as every screen shows them (filters included). */
export const statusLabel = (status: string): string => STATUS[status]?.label ?? status;

export function StatusBadge({ status, children }: { status: string; children?: ReactNode }) {
  const s = STATUS[status];
  return <Badge tone={s?.tone ?? 'neutral'}>{children ?? s?.label ?? status}</Badge>;
}

/** Skeleton while a page loads, then "Load more" while the keyset cursor has more rows. */
export function LoadMore({ loading, hasMore, onLoadMore }: { loading: boolean; hasMore: boolean; onLoadMore: () => void }) {
  if (loading) return <Loading />;
  if (!hasMore) return null;
  return (
    <div className="load-more">
      <Button onClick={onLoadMore}>Load more</Button>
    </div>
  );
}
