import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';

/**
 * UI rules 4.1. Label every button with a verb ("Post voucher").
 * primary: blue. The main action of a screen, form or modal; one per group.
 * accent: Upaya orange, bold 19px label (white on orange passes AA only for large text). The one
 *         key action of a main page; at most one per screen.
 * secondary: white with a border. Every other action.
 * danger: red outline. Destroys or reverses something; always behind a confirmation.
 * ghost: text only, for low-emphasis actions.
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
