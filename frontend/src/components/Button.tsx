import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';

/**
 * primary: the one main action of a screen or form (brand blue). One per view.
 * accent: a call to action that must stand out from primary, such as "New journal voucher"
 *         on the dashboard (brand orange, text-safe shade). Use sparingly.
 * secondary: every other action (white, blue on hover).
 * danger: destroys or reverses something; always behind a confirmation.
 * ghost: low-emphasis, inline with text ("Reload the page").
 * icon: a lone glyph such as a close cross; always pass aria-label.
 */
export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'danger' | 'ghost' | 'icon';
export type ButtonSize = 'sm' | 'md';

interface Style {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
}

export function buttonClass({ variant = 'secondary', size = 'md', block }: Style, extra?: string): string {
  return ['btn', `btn-${variant}`, size === 'sm' && 'btn-sm', block && 'btn-block', extra].filter(Boolean).join(' ');
}

type ButtonProps = Style & ButtonHTMLAttributes<HTMLButtonElement>;

/** A <button>; type defaults to "button" so it never submits a form by accident. */
export function Button({ variant, size, block, className, type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass({ variant, size, block }, className)} {...rest} />;
}

/** A router link that looks like a button: for navigation, never for actions. */
export function ButtonLink({ variant, size, block, className, ...rest }: Style & LinkProps & { children: ReactNode }) {
  return <Link className={buttonClass({ variant, size, block }, className)} {...rest} />;
}
