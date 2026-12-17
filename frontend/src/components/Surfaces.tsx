import type { ReactNode, TableHTMLAttributes } from 'react';

interface CardProps {
  /** Section heading (h2). Omit for a plain surface. */
  title?: ReactNode;
  /** Buttons at the right of the heading. */
  actions?: ReactNode;
  /** 'accent' adds the orange left bar from the brand guide; use for the one card that matters most. */
  tone?: 'default' | 'accent';
  className?: string;
  children: ReactNode;
}

/** A white surface on the page background. Each card is a <section>, so its heading is in the outline. */
export function Card({ title, actions, tone = 'default', className, children }: CardProps) {
  return (
    <section className={['card', tone === 'accent' && 'card-accent', className].filter(Boolean).join(' ')}>
      {(title || actions) && (
        <header className="card-header">
          {title && <h2>{title}</h2>}
          {actions && <div className="actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

/** A grid of StatTiles that wraps at 220px. */
export function Tiles({ children }: { children: ReactNode }) {
  return <div className="tiles">{children}</div>;
}

/** One headline figure: label, big value (tabular figures), and a line of context. */
export function StatTile({ label, value, meta, children }: { label: string; value?: ReactNode; meta?: ReactNode; children?: ReactNode }) {
  return (
    <section className="card tile">
      <h2 className="tile-label">{label}</h2>
      {value !== undefined && <div className="tile-value">{value}</div>}
      {meta && <p className="muted small">{meta}</p>}
      {children}
    </section>
  );
}

/**
 * A data table in a scrolling, bordered surface. Write <thead>, <tbody> and <tfoot> inside;
 * use className "num" on amount cells and "report" on the table for dense financial reports.
 */
export function Table({ className, children, ...rest }: TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className="table-wrap">
      <table className={className} {...rest}>
        {children}
      </table>
    </div>
  );
}
