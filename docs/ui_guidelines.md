# UI guidelines

How the web app (`frontend/`) looks and how to build screens for it. It applies the **Upaya Brand & Visual Style Guide** (Brand Identity Manual, 20 pages; the PDF is not in the repository, ask design for it) to a dense finance product. Follow this file for every new screen and every change to an existing one. If the brand guide and this file disagree, the brand guide wins for the logo, colours and type; this file wins for how they are used in the app.

Where things live:

| What | File |
|---|---|
| Colour, type, space and shape tokens, and every class | `frontend/src/styles.css` (one stylesheet) |
| Logo, brand pattern, sign-in layout | `frontend/src/components/Brand.tsx` |
| Buttons | `frontend/src/components/Button.tsx` |
| Card, stat tile, table | `frontend/src/components/Surfaces.tsx` |
| Page header, alert, error alert, badge, empty state, spinner, load more | `frontend/src/components/Feedback.tsx` |
| Form field and checkbox | `frontend/src/components/Field.tsx` |
| Modal, toast, pickers, app shell | `Modal.tsx`, `Toast.tsx`, `Pickers.tsx`, `Layout.tsx` in `frontend/src/components/` |

## 1. Brand in one paragraph

Upaya is a logistics brand; the logo stands for the delivery chain: `=` the first mile, the macron over the a the middle mile, `:` the last mile. **Blue means trust, orange means energy.** For a billing and accounting product, trust leads: brand blue carries the structure (sidebar, primary buttons, headings of tables, figures), and orange is the spark (the bar beside a heading, the active menu item, the one call to action that must stand out). The type is Montserrat: bold for headings, regular for body text.

## 2. Colour

### Brand colours (guide page 12)

| Token | Hex | Use |
|---|---|---|
| `--brand-blue` | `#003D87` | Primary colour: sidebar, primary buttons, links, tile figures, table headings, focus ring on light surfaces. RGB 0 61 135, CMYK 100 86 18 5 |
| `--brand-orange` | `#FF5527` | Accent only: heading bars, active menu marker, logo marks, spinner. RGB 255 85 39, CMYK 0 81 91 0 |

### Derived shades (for the screen, not in the guide)

| Token | Hex | Why it exists |
|---|---|---|
| `--brand-blue-700` | `#00306B` | Hover and pressed state of blue |
| `--brand-blue-900` | `#002456` | Toast background |
| `--brand-blue-100` | `#D6E1F0` | Borders on blue tints, text selection |
| `--brand-blue-50` | `#EBF0F7` | Table heading rows, info alerts, total rows, secondary-button hover |
| `--brand-orange-600` | `#D23F12` | Orange that text can be or sit on (accent buttons). 4.7:1 on white |
| `--brand-orange-700` | `#B8350C` | Hover of the accent button |
| `--brand-grey` | `#EEEFEF` | The guide's panel grey; neutral badges |

### Neutrals and status

| Token | Hex | Contrast | Use |
|---|---|---|---|
| `--bg` | `#F4F5F5` | | Page background |
| `--surface` | `#FFFFFF` | | Cards, tables, inputs |
| `--text` | `#1A1F2B` | 15:1 on bg | Body text |
| `--muted` | `#5A6472` | 5.5:1 on bg | Secondary text, hints, labels in tiles |
| `--border` / `--border-strong` | `#DCDFE3` / `#C3C8CF` | | Dividers / input and button outlines |
| `--good` on `--good-bg` | `#1B7A43` on `#E5F4EA` | 4.7:1 | Balanced, open, passed |
| `--warn` on `--warn-bg` | `#8A5300` on `#FFF4DC` | 5.8:1 | Soft closed, reversed, idle warning |
| `--bad` on `--bad-bg` | `#B42318` on `#FDECEA` | 5.8:1 | Errors, not balanced, closed, danger buttons |

### Rules

1. **Never write a hex value in a component.** Use the tokens through the existing classes; add a token in `styles.css` if one is missing.
2. **Brand orange `#FF5527` is never text and never the background of text.** It is 3.2:1 on white, below WCAG AA for normal text. For an orange button use the `accent` variant, which uses `--brand-orange-600`.
3. **Orange is not red.** Errors and danger use `--bad` (red). Do not use orange to mean "problem", or the brand colour starts to read as an alarm.
4. **Colour is never the only signal.** A badge says "Closed", a total says "Difference 12.00", an invalid field has a message.
5. **Ration the orange.** On one screen: the heading bar, the active menu item, and at most one `accent` button. Everything else is blue or neutral.
6. Brand blue on white is 10.4:1, so blue can carry any text size. White on brand blue likewise.
7. On a brand-blue surface, secondary text is `#C9D6EA` (7.1:1) and small captions `#A9BEDD` (5.5:1); the focus ring turns orange (3.3:1 against blue).

## 3. Typography

| Role | Font | Weight | Size (base 14px) |
|---|---|---|---|
| Page title (h1) | Montserrat | Bold 700 | 1.6rem, with the orange bar |
| Section title (h2) | Montserrat | Bold 700 | 1.07rem |
| Sub-section (h3) | Montserrat | Bold 700 | 0.95rem |
| Body | Montserrat | Regular 400 | 1rem |
| Labels, buttons, table totals | Montserrat | SemiBold 600 | 0.84 to 0.9rem |
| Table headings, tile labels, menu groups | Montserrat | Bold 700, uppercase, 0.05 to 0.08em tracking | 0.7 to 0.74rem |
| Codes, voucher numbers, tokens | System monospace | Regular | 0.9em |

- The font is self-hosted from `@fontsource-variable/montserrat` (imported in `main.tsx`), so the CSP `default-src 'self'` holds and nothing loads from Google. Only the Latin subset downloads unless a page shows other scripts.
- Sinhala, Tamil and Devanagari fall back to Noto Sans (Montserrat has no such glyphs); keep the fallback stack in `--font`.
- **Amounts use tabular figures**: put `className="num"` on the cell (right-aligned, `tabular-nums`, no wrap). Montserrat's default figures are proportional and would not line up.
- Base size is 14px: Montserrat is wide, and finance tables need the room. Do not go below 0.7rem for anything.
- Sentence case everywhere ("New journal voucher", not "New Journal Voucher"). Uppercase only through CSS on table headings, tile labels and menu groups.

## 4. Logo

Use `<Logo />` from `components/Brand.tsx`. Its paths are traced from the vector logo in the guide; never redraw it, type it out in Montserrat, or use an image of it.

| Variant | Word / marks | Where (guide pages 5, 6, 20) |
|---|---|---|
| `primary` (default) | blue / orange | Light backgrounds: print letterhead, white pages |
| `reverse` | white / orange | Brand blue or dark backgrounds: the sidebar |
| `white` | white / white | Brand blue or brand orange backgrounds: the sign-in panel |
| `blue`, `orange` | one colour | Light backgrounds when only one colour is possible |

Do not (guide page 11): remove or change parts, rotate, fill with an image, bevel or emboss, add a drop shadow, place it on a background of its own colour (blue logo on blue), place it on a busy background, or stretch or squeeze it. `<Logo>` takes only a height and keeps the aspect ratio, so it cannot be stretched.

- **Clear space**: the guide's exclusion zone is 4X around the logo, where X is the small orange square of the `:` (about 18% of the logo's height), so roughly 0.7 × the logo's height on every side. Keep other elements out of it; in the sidebar the book name sits below the divider for this reason.
- **Size**: 28 to 32px high in the app chrome, 40px on the sign-in panel. Not below 20px high on screen (our floor; the guide sets none).
- **Favicon** (`public/favicon.svg`): the first mile and the u (`=` and the orange square with the u) on a brand-blue tile. It is a crop of the logo, not a new mark.
- **Co-branding**: keep the same clear space between the Upaya logo and a partner's logo (guide page 8).

## 5. Graphic elements

- **Heading bar.** The guide puts a vertical orange bar left of every section title. In the app: the h1 of every screen (`PageHeader` does it), the active menu item, `Card tone="accent"`, and the left edge of alerts (in the alert's own colour). Class `heading-bar`, width `--bar` (4px).
- **Brand pattern.** `<BrandPattern />`: quarter circles, circles, squares and triangles in tints of blue, on brand blue only. Use it on large brand surfaces (sign-in panel, future empty dashboards, printed covers). Never behind data, never on white, never in orange.
- **Photography** (guide page 9) is not used in the app. If a marketing or onboarding screen needs it: high-quality images only, logo in a calm area of the image, and the blue duotone of the guide's covers.

## 6. Layout

- **Shell**: brand-blue sidebar (248px) with the reverse logo, menu groups and the active item marked by an orange bar; white top bar with the user and Sign out; content on `--bg`, max 1400px wide, 24px padding.
- **Screens outside the shell** (sign-in, open the books, books not loaded, sign-in unavailable) use `<AuthShell title intro>`: a brand-blue panel with the white logo and the pattern on the left, the form on white on the right. On small screens the panel becomes a short header.
- **Spacing** is on a 4px grid: `--space-1` 4px, `-2` 8px, `-3` 12px, `-4` 16px, `-5` 24px, `-6` 32px. Cards are 16px apart; form fields 16px apart.
- **Corners**: 6px (`--radius`) for controls and cards, 10px for modals, 4px for menu items. Square-ish on purpose, like the blocks in the logo. Pills (`999px`) only for badges.
- **Shadows** are faint (`--shadow-sm`) on cards and tables; strong shadows only on things that float (toast, modal, idle banner).
- **Breakpoint**: at 900px the sidebar stacks on top, two- and three-column form grids become one column.
- **Print**: reports and vouchers print without the shell, with a letterhead: the primary logo top left and a blue rule (guide page 16). `window.print()` from a Print button.

## 7. Components

Use these instead of hand-written markup. If you need something they do not do, extend the component; do not copy its classes into a page.

### Button and ButtonLink (`components/Button.tsx`)

```tsx
<Button variant="primary" type="submit" disabled={pending}>Post voucher</Button>
<Button onClick={exportCsv}>Export CSV</Button>
<ButtonLink variant="accent" to="/journals/new">New journal voucher</ButtonLink>
```

| Variant | Looks | Use |
|---|---|---|
| `primary` | blue, white text | The one main action of a screen, form or modal. One per view |
| `accent` | orange-600, white text | A call to action that must stand out next to a primary, at most one per screen (dashboard "New journal voucher") |
| `secondary` (default) | white, blue text, grey outline | Every other action: Export, Print, Edit, Load more, Cancel |
| `danger` | red | Reverse, delete, close for good. Only inside a confirmation form or modal |
| `ghost` | underlined blue text | Low-emphasis action inline with text |
| `icon` | bare glyph | Close and remove crosses; always with `aria-label` |

- `size="sm"` for buttons in table rows and alerts; `block` for full width (sign-in).
- `Button` defaults to `type="button"`; pass `type="submit"` for the form's submit.
- `ButtonLink` is for navigation only. An action is a `Button`.
- Label with a verb and the object: "Post voucher", "Run checks", "Reverse voucher". While pending, the label says so: "Posting…".

### PageHeader (`Feedback.tsx`)

Every screen starts with one: `<PageHeader title="Trial balance" actions={…}>one line of context</PageHeader>`. It renders the h1 with the orange bar; `title` also belongs in `useDocumentTitle`.

### Card, Tiles and StatTile, Table (`Surfaces.tsx`)

```tsx
<Card title="Lines" actions={<Button size="sm">Add line</Button>}>…</Card>
<Tiles>
  <StatTile label="Balance today" value={formatBalance(b, scale)} meta="Debits … · Credits …" />
</Tiles>
<Table className="report">
  <thead>…</thead><tbody>…</tbody><tfoot><tr className="row-total">…</tr></tfoot>
</Table>
```

- `Card` is a `<section>` with an h2. `tone="accent"` adds the orange bar; use for the single most important card on a screen, if any.
- `StatTile` value is big, bold, brand blue, tabular. Pass `children` for loading and error states.
- `Table` wraps the table in a scrolling surface. Header row is blue on blue-50, uppercase. Row classes: `row-total` (blue rule and tint), `row-subtotal`, `row-inactive` (muted), `row-invalid` (red tint), `row-error` (message under a row). Amount cells `num`. Dense financial reports add `className="report"`.

### Alert, ErrorAlert, Badge, EmptyState, Spinner, LoadMore (`Feedback.tsx`)

- `<Alert tone="error|warning|info|success" title?>`: error and warning are `role="alert"`, the rest `role="status"`.
- `<ErrorAlert error={apiError} onRetry?>` for every `ApiError`: plain message, field errors, technical detail, support reference.
- `<Badge tone="neutral|good|warn|bad|info">` for states. Period states map through `periodTone()`.
- `<EmptyState action?>` when a list or report has no rows; say what to do next.
- `<Spinner label>` while loading; `<LoadMore loading hasMore onLoadMore>` under keyset-paged lists.

### Forms (`Field.tsx`)

- `<Field label error hint>` wraps every input, select and textarea: the label wraps the control, so no id wiring.
- Native controls only: `<select>` for pickers (type-ahead for free), `<input type="date">`, `<dialog>` through `Modal`. Inputs are 36px high; checkboxes are tinted brand blue.
- Filters for a list or report go in a `<div className="toolbar">` (or `<form className="toolbar">` when the report runs on a button), which is a white strip above the table.
- Form actions go last, in `<div className="actions">`, primary first. Long forms use `actions sticky-actions` so Post stays visible.
- Validation: show the message under the field, keep the user's input, and focus is never stolen.

### Modal, Toast

- `<Modal open title onClose wide?>`: native dialog with a blue top edge and a blue-tinted backdrop. One primary (or one danger) button inside.
- `useToast()(message, 'good' | 'bad')`: dark blue with an orange bar, five seconds, for confirmations such as "Voucher JV-KTM-12 posted".

## 8. Content

- Plain, short English: say what happened and what to do. "The trial balance does not balance. Run the integrity check and contact support." Not "Error 500".
- Dates as the user's locale shows them (`formatDate`); amounts through `formatAmount`, `formatBalance`, `formatNonZero`, never by hand.
- No customer data in page titles or URLs.

## 9. Accessibility (WCAG 2.1 AA, PRD 8.5)

- Contrast ratios are noted next to each colour in `styles.css`; do not add a text colour without checking it reaches 4.5:1 (3:1 for 18.66px bold and up, and for focus rings and control borders).
- Every screen: one h1 (from `PageHeader`), cards as sections with h2, skip link to `#main`, visible focus ring (blue on light, orange on blue).
- Icon-only buttons have `aria-label`. Logos have `role="img"` and an `aria-label`; the pattern is `aria-hidden`.
- Motion: only the spinner and button colour transitions, both off under `prefers-reduced-motion`.

## 10. Checklist for a new screen

1. Page component in `features/<area>/<Name>Page.tsx`, default export, `useDocumentTitle`.
2. Starts with `PageHeader`; at most one `primary` and one `accent` action.
3. Filters in a `toolbar`; data in `Table` or `Card`; figures in `StatTile`.
4. Loading `Spinner`, errors `ErrorAlert`, no rows `EmptyState`, paging `LoadMore`.
5. No hex colours, no inline styles, no new CSS file. New classes go in `styles.css` under the right section, built from tokens.
6. Amounts in `num` cells with the money formatters.
7. Check it at 1360px and at 390px wide, and print it if it is a report.
8. `npm run check` and `npm run build` pass.
