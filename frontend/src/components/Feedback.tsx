import type { ReactNode } from 'react';
import type { ApiError } from '../api/errors';
import { Button } from './Button';

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="spinner" role="status" aria-live="polite">
      <span className="spinner-dot" aria-hidden="true" />
      <span>{label}</span>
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

/** Screen title (h1 with the brand's orange bar), a line of context, and the screen's actions. */
export function PageHeader({ title, actions, children }: { title: string; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        <h1 className="heading-bar">{title}</h1>
        {children && <div className="muted page-intro">{children}</div>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export type BadgeTone = 'neutral' | 'good' | 'warn' | 'bad' | 'info';

/** A short status word. Colour is never the only signal: the word itself says the state. */
export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/** Spinner while a page loads, then "Load more" while the keyset cursor has more rows. */
export function LoadMore({ loading, hasMore, onLoadMore }: { loading: boolean; hasMore: boolean; onLoadMore: () => void }) {
  if (loading) return <Spinner />;
  if (!hasMore) return null;
  return (
    <div className="load-more">
      <Button onClick={onLoadMore}>Load more</Button>
    </div>
  );
}
