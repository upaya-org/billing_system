import type { ReactNode } from 'react';

/*
 * Upaya brand marks. Paths are traced from the vector logo in the Brand & Visual Style Guide
 * (page 3); do not redraw, restyle, stretch, rotate or add effects to them (guide page 11).
 * Rules: docs/ui_guidelines.md, section "Logo".
 */

const WORD =
  'M99.56 46.91C93.92 46.91 88.68 42.08 88.68 35.94C88.68 29.89 93.82 25.06 99.56 25.06C105.4 25.06 110.44 29.99 110.44 35.94C110.44 41.98 105.4 46.91 99.56 46.91M102.68 11.26C97.85 11.26 91.6 13.17 88.18 17.5L88.18 12.47L73.27 12.47L73.27 82.67L88.18 82.67L88.18 54.27C91.6 58.7 97.85 60.71 102.68 60.71C114.47 60.71 125.55 51.15 125.55 35.94C125.55 20.83 114.47 11.26 102.68 11.26Z' +
  'M154.83 46.91C148.39 46.91 143.95 41.78 143.95 36.04C143.95 29.99 148.39 25.06 154.73 25.06C160.77 25.06 165.61 29.89 165.61 36.04C165.61 41.78 160.88 46.91 154.83 46.91M166.11 18.11C162.89 13.78 157.15 11.26 151.41 11.26C138.01 11.26 128.74 21.23 128.74 36.04C128.74 50.74 138.01 60.71 151.21 60.71C157.15 60.71 162.89 57.99 166.11 53.56L166.11 59.51L181.02 59.51L181.02 12.47L166.11 12.47L166.11 18.11Z' +
  'M219.65 12.47L210.08 36.84L200.31 12.47L183.79 12.47L202.33 53.87L190.74 82.67L206.66 82.67L235.67 12.47L219.65 12.47Z' +
  'M259.46 46.91C253.01 46.91 248.58 41.78 248.58 36.04C248.58 29.99 253.01 25.06 259.36 25.06C265.4 25.06 270.24 29.89 270.24 36.04C270.24 41.78 265.5 46.91 259.46 46.91M270.74 18.11C267.52 13.78 261.78 11.26 256.04 11.26C242.64 11.26 233.37 21.23 233.37 36.04C233.37 50.74 242.64 60.71 255.83 60.71C261.78 60.71 267.52 57.99 270.74 53.56L270.74 59.51L285.65 59.51L285.65 12.47L270.74 12.47L270.74 18.11Z' +
  'M51.35 36.94C51.35 44.2 47.02 46.92 43.19 46.92C43.04 46.92 42.89 46.91 42.73 46.9C42.58 46.91 42.43 46.92 42.28 46.92C38.45 46.92 34.12 44.2 34.12 36.94L34.12 35.73L19.25 35.73C19.24 35.73 19.23 35.72 19.22 35.72L19.22 37.85C19.22 42.82 19.9 48.03 22.27 52.47C24.26 56.2 29.12 61.82 42.73 61.82C56.81 61.82 62.27 54.81 63.95 50.91C65.71 46.82 66.25 42.27 66.25 37.85L66.25 12.47L51.35 12.47L51.35 36.94Z' +
  'M34.12 16.75L34.12 12.47L19.22 12.47L19.22 16.76C19.23 16.76 19.24 16.75 19.25 16.75L34.12 16.75Z';

// '=' first mile, macron middle mile, ':' last mile (guide page 4).
const MARKS =
  'M137.58 0h38.95v6.48h-38.95Z M0.17 22.21h16.4v2.63h-16.4Z M0.17 28.21h16.4v2.63h-16.4Z M19.22 19.25h14.91v14.46h-14.91Z M292.53 19.25h14.91v13.98h-14.91Z M292.53 39.93h14.91v13.98h-14.91Z';

/**
 * The approved colourways from the guide (pages 5 and 6), named by where they go:
 * - primary: blue word, orange marks. Light backgrounds. The default.
 * - reverse: white word, orange marks. Dark or black backgrounds.
 * - white: all white. Brand blue or brand orange backgrounds.
 * - blue / orange: single colour, light backgrounds, when two colours are not possible.
 */
export type LogoVariant = 'primary' | 'reverse' | 'white' | 'blue' | 'orange';

export function Logo({ variant = 'primary', height = 28, title = 'Upaya' }: { variant?: LogoVariant; height?: number; title?: string }) {
  // Width follows the height: the logo is never stretched or squeezed.
  return (
    <svg className={`logo logo-${variant}`} viewBox="-1 -1 310 85" height={height} width={(height * 310) / 85} role="img" aria-label={title}>
      <path className="logo-word" fillRule="evenodd" d={WORD} />
      <path className="logo-mark" d={MARKS} />
    </svg>
  );
}

/**
 * The geometric supergraphic from the guide (cover, pages 13 and 20): quarter circles, circles,
 * squares and triangles in tints of brand blue. Decorative only, on brand-blue surfaces only.
 */
export function BrandPattern({ className }: { className?: string }) {
  return (
    <svg className={`brand-pattern${className ? ` ${className}` : ''}`} viewBox="0 0 384 480" aria-hidden="true" focusable="false">
      {/* 96-unit grid, read left to right, top to bottom, like the cover of the guide. */}
      <g className="bp-a">
        <path d="M0 0h96v96A96 96 0 0 1 0 0Z" />
        <path d="M96 96h96v96A96 96 0 0 1 96 96Z" />
        <circle cx="240" cy="240" r="34" />
        <circle cx="96" cy="336" r="96" />
        <path d="M192 288a96 96 0 0 1 0 192Z" />
        <path d="M288 384l96 48-96 48Z" />
      </g>
      <g className="bp-b">
        <path d="M96 0h96A96 96 0 0 1 96 96Z" />
        <rect x="192" y="192" width="96" height="96" />
        <path d="M288 288a96 96 0 0 0 0 192Z" transform="translate(96 0)" />
      </g>
      <g className="bp-c">
        <path d="M0 96h96A96 96 0 0 1 0 192Z" />
        <rect x="0" y="384" width="96" height="96" rx="12" />
        <path d="M192 384h96a96 96 0 0 1-96 96Z" />
      </g>
      <circle className="bp-a" cx="48" cy="432" r="30" />
    </svg>
  );
}

/**
 * Full-screen layout for screens outside the app shell (sign-in, open the books, fatal errors):
 * a brand-blue panel with the white logo and the pattern, and the content on a light surface.
 */
export function AuthShell({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="auth-shell">
      <aside className="auth-brand">
        <Logo variant="white" height={40} />
        <p className="auth-tagline">Billing and accounting</p>
        <BrandPattern className="auth-pattern" />
      </aside>
      <main className="auth-main" id="main">
        <div className="auth-content">
          <h1 className="heading-bar">{title}</h1>
          {intro && <div className="muted auth-intro">{intro}</div>}
          {children}
        </div>
      </main>
    </div>
  );
}
