# UI guidelines (Upaya UI rules)

Version 1.0 · 17 Dec 2026 · adopted for this project on 18 Dec 2026

Sections 1 to 9 are the shared Upaya UI rules, copied unchanged except for the project table in section 1. The appendices at the end say where each rule lives in `frontend/` and which rules the app does not meet yet.

The shared brand, layout and component rules for any Upaya web product. Give this file to anyone (person or AI agent) building screens, together with the project's own requirements. This file says how screens look and behave. The requirements say what the screens are.

If a request disagrees with this file, follow this file and flag the conflict.

---

## 1. Fill this in for each project

Copy this file into the project and complete this table. Nothing else in the file should need to change.

| Item | This project |
| --- | --- |
| Product name (shown beside the logo) | Billing (tab title "Upaya Billing") |
| What it does, in one sentence | API-first billing and accounting core: journals with maker-checker approval, a double-entry ledger, period close and financial reports. |
| Who uses it (roles, named exactly as they appear on screen) | Tenant admin, Accountant, Billing executive, Cashier, AP officer, Approver, Auditor, Viewer (PRD section 5; roles are editable under Administration > Roles and permissions) |
| What each role can see (all, own region, own location, own records) | Each role assignment carries a data scope: all, or a set of hierarchy nodes (segments, branches). Lists and reports show only rows inside the scope; the database enforces it with row-level security |
| Menu groups and pages | `docs/menu-structure.md`; the live menu is `NAV` in `frontend/src/components/Layout.tsx`. Groups: Home, Accounting, Reports, Setup, Administration (Sales, Purchases, Cash and bank and Tax come with their modules) |
| The one key action on each main page (the orange button) | Dashboard: "New journal voucher". Every other page puts its main action in blue (primary), last in the header |
| Record types and their ID formats (such as `AB-2026-0001`) | Journal and contra vouchers, numbered by the branch's number series. Patterns are settings (Setup > Numbering series) built from `{YYYY} {YY} {MMM} {MM} {FY} {BRANCH} {SEQ}`, for example `26OCT_BR03_1`. Accounts use their chart code, such as `1101` |
| Statuses, each mapped to a colour from section 6.3 | Green: Active, Approved, Issued. Blue: Open (period). Amber: Draft, Pending approval (API status `Submitted`), Soft closed. Red: Rejected. Grey: Inactive, Closed, Discarded, Reversed. The map is `STATUS` in `frontend/src/components/Feedback.tsx` |
| Terms to use, and terms to avoid | Use: journal voucher, journal draft, posted voucher, issue and post, sub-ledger, business segment, soft close, hard close, fiscal year, period. Avoid: "entry" for a voucher, "save" for posting, "lock" for close, "delete" for discard or reverse |
| Languages and calendars (AD only, or AD and BS) | English UI. Sinhala and Tamil for printed documents (Sri Lanka pack). AD only today; AD and BS for the Nepal pack (phase 3) |
| Pages that open without sign-in, and what they must never show | Only Sign in. It shows nothing from the books |

**Money format.** Section 6.1 shows Nepal grouping. Here the grouping follows the book's base currency: NPR and INR use lakh and crore (`2,45,000`), other currencies such as LKR use thousands (`245,000`). Amount columns sit under a heading that names the currency rather than repeating it in every cell.

---

## 2. Brand

### 2.1 Colours

| Token | Value | Use |
| --- | --- | --- |
| `--brand` | `#003D87` (Upaya blue, primary) | Sidebar, primary buttons, links, active states, main chart series |
| `--brand-hover` | `#0A4FA8` | Hover and pressed state of blue elements |
| `--brand-tint` | `#E8EFF9` | Selected rows, active backgrounds, info badges |
| `--accent` | `#FF5527` (Upaya orange, secondary) | The one key action on a screen, notification counts, the active menu marker |
| `--accent-hover` | `#E64516` | Hover of orange buttons |
| `--accent-tint` | `#FFF0EB` | Background behind orange highlights |
| `--ink` | `#14213D` | Headings and body text |
| `--muted` | `#5B6B82` | Secondary text, labels, captions |
| `--line` | `#E2E7EF` | Borders, dividers, table lines |
| `--surface` | `#F6F8FB` | Page background, table headers |
| `--bg` | `#FFFFFF` | Cards, inputs |

Status colours come in threes: a solid for dots and bars, a tint for backgrounds, and a dark ink for text and icons.

| Meaning | Solid | Tint | Ink (text) |
| --- | --- | --- | --- |
| Good | `--ok` `#1F9D55` | `--ok-tint` `#E6F5EC` | `--ok-ink` `#14693A` |
| Needs attention | `--warn` `#C98A00` | `--warn-tint` `#FDF3DC` | `--warn-ink` `#7A5200` |
| Problem | `--bad` `#D92D20` | `--bad-tint` `#FDECEA` | `--bad-ink` `#A61C12` |
| In progress | `--brand` `#003D87` | `--brand-tint` `#E8EFF9` | `--info-ink` `#003D87` |
| Ended or inactive | `--muted` `#5B6B82` | `--neutral-tint` `#EDF0F4` | `--neutral-ink` `#46546A` |

Rules:

- Blue leads. Orange is an accent: at most one orange button per screen, and never orange body text or table backgrounds.
- Red, amber and green only carry status meaning. Never use them as decoration.
- Text on blue or orange is white. Text on white is `--ink` or `--muted`.
- Status text and icons use the ink colour, not the solid. The solid green and amber are too light on white.
- Contrast meets WCAG AA: 4.5:1 for normal text, 3:1 for large text and icons.
- **Known exception:** white on Upaya orange is 3.2:1. That passes for large text only (bold from 18.7 px, regular from 24 px). Keep orange button labels bold and short, and make them 19 px where full AA is required.

### 2.2 Typography

Font: **Montserrat**, weights 400, 500, 600 and 700. Fallback: `"Segoe UI", Roboto, Arial, sans-serif`.

| Style | Size / line height | Weight | Use |
| --- | --- | --- | --- |
| Page title | 26 / 32 px | 700 | One per screen |
| Section title | 18 / 26 px | 600 | Card and section headings |
| Body | 15 / 22 px | 400 | Default text, inputs (inputs are 16 px on mobile) |
| Label | 13 / 18 px | 500 | Form labels, table headers, captions |
| KPI value | 28 / 34 px | 700 | Dashboard numbers |
| Small | 12 / 16 px | 500 | Badges, helper text. Nothing is smaller than 12 px |

- Sentence case everywhere: "Create order", not "CREATE ORDER" or "Create Order".
- No all-caps labels and no letter-spaced headings.
- Numbers in tables and KPIs use `font-variant-numeric: tabular-nums` so columns line up.

### 2.3 Spacing, shape and icons

- 4 px grid. Steps: 4, 8, 12, 16, 20, 24, 32, 48.
- Card padding 20 px (16 px on mobile). Gap between cards 16 px.
- Corners: 8 px for cards, inputs and buttons; fully round for badges and chips.
- Borders are 1 px `--line`. Shadows only on things that float (drawer, modal, dropdown).
- Icons: 20 px line icons, 1.75 px stroke, in the colour of the text beside them. One icon set across the product.

### 2.4 Logo and imagery

- Use the official logo files from Marketing. White version on blue, full-colour on white, one-colour black for black-and-white printing.
- Never recolour, stretch, rotate or add effects. Keep clear space around it equal to the height of the logo mark.
- The product name sits to the right of the logo, separated by a thin line.
- Product screens do not use campaign graphics, stock photos, gradients or decorative illustrations.

### 2.5 Tokens to copy

Define these once. No other place in the code contains a hex value, font size, radius or spacing number.

```css
:root{
  /* Brand */
  --brand:#003D87; --brand-hover:#0A4FA8; --brand-tint:#E8EFF9;
  --accent:#FF5527; --accent-hover:#E64516; --accent-tint:#FFF0EB;
  --ink:#14213D; --muted:#5B6B82; --line:#E2E7EF; --surface:#F6F8FB; --bg:#FFFFFF;
  /* Status */
  --ok:#1F9D55;   --ok-tint:#E6F5EC;   --ok-ink:#14693A;
  --warn:#C98A00; --warn-tint:#FDF3DC; --warn-ink:#7A5200;
  --bad:#D92D20;  --bad-tint:#FDECEA;  --bad-ink:#A61C12;
  --info-ink:#003D87; --neutral-tint:#EDF0F4; --neutral-ink:#46546A;
  /* On blue */
  --on-brand:#FFFFFF; --on-brand-soft:rgba(255,255,255,.78);
  --on-brand-active:rgba(255,255,255,.12); --on-brand-line:rgba(255,255,255,.18);
  /* Overlays */
  --scrim:rgba(10,24,52,.45); --shadow:0 8px 24px rgba(0,30,70,.12);
  /* Type */
  --font:"Montserrat","Segoe UI",Roboto,Arial,sans-serif;
  --fs-title:26px; --lh-title:32px; --fs-section:18px; --lh-section:26px;
  --fs-body:15px;  --lh-body:22px;  --fs-label:13px;   --lh-label:18px;
  --fs-kpi:28px;   --lh-kpi:34px;   --fs-small:12px;   --lh-small:16px;
  /* Spacing, shape and sizes */
  --s1:4px; --s2:8px; --s3:12px; --s4:16px; --s5:20px; --s6:24px; --s8:32px; --s12:48px;
  --r:8px; --pill:999px; --ctl:40px; --card-pad:20px; --side:248px; --top:64px;
}
```

Dark mode is optional. If built, keep the blue sidebar and use `#0E1420` for the page, `#151D2B` for cards and `#E8EDF5` for text. Recheck the contrast of every status colour.

---

## 3. Layout

### 3.1 App shell

```
┌──────────────┬───────────────────────────────────────────────┐
│  Logo · name │ Top bar (64 px): search · alerts · user       │
│              ├───────────────────────────────────────────────┤
│  Sidebar     │ Page header: title · subtitle · actions       │
│  248 px      │                                               │
│  Upaya blue  │ Content (max 1440 px, 24 px gutters)          │
│  Menu groups │                                               │
└──────────────┴───────────────────────────────────────────────┘
```

- Group menu items under short headings, in the order people work: overview, daily work, finance or reports, admin.
- Hide menu items a role cannot use. Do not show them greyed out.
- Active menu item: white text, a 3 px orange marker on the left edge, and a light tint behind it.

### 3.2 Page header

Every page starts with a one-line title, an optional one-line subtitle in `--muted`, and actions on the right with the main action last. Detail pages add a back link above the title, such as "← Orders".

### 3.3 Screen sizes

| Width | Behaviour |
| --- | --- |
| 1200 px and up | Full layout, several columns of cards |
| 900–1199 px | Sidebar stays, cards drop to two columns |
| 600–899 px | Sidebar becomes a slide-in drawer, opened from a menu button |
| Below 600 px | One column. Tables become stacked cards. Main actions move to a bar at the bottom |

- The page never scrolls sideways, down to 360 px. A table that is too wide scrolls inside its own box.
- Touch targets are at least 44 × 44 px on mobile.

### 3.4 Pages opened on a phone from a link or QR code

- One column, at most 480 px wide, with a blue bar holding the logo and no sidebar.
- If the page opens without sign-in, show only the basics agreed in section 1. Never show money, phone numbers or internal notes.
- Show actions with a lock icon. Tapping one asks for sign-in, then carries on with that action.

---

## 4. Components

Build each one once and reuse it. Do not make one-off versions.

### 4.1 Actions

| Component | Variants and states | Rules |
| --- | --- | --- |
| Button | Primary (blue), Accent (orange), Secondary (white with border), Ghost (text only), Danger (red outline). Default, hover, focus, disabled, loading | 40 px high, 44 px on touch. The label is a verb: "Approve", "Print labels". One primary or accent button per group. Danger always asks to confirm |
| More menu | Dropdown list | Holds less-used actions once a header has more than three. Danger items go last |
| Link | Text in blue | Goes somewhere. Use a button for anything that changes data |

### 4.2 Inputs

| Component | Rules |
| --- | --- |
| Text input | Label above, helper text below. Required fields have "*" after the label. Focus is a 2 px blue ring. An error is a red border with a message below |
| Select | Plain dropdown up to 8 options, searchable above 8 |
| Text with suggestions | Free text plus 3 to 6 chips that fill the field when tapped. Use it when most answers repeat but exceptions are normal |
| Date | Stored in AD. Where the project uses both calendars, show "17 Dec 2026 · 2 Poush 2083" |
| Amount | "NPR" prefix, lakh and crore grouping, right-aligned |
| File upload | Drop area, file list, progress and error. States the allowed types and size |
| Checkbox, radio, switch | Checkbox for many, radio for one of a few, switch for settings that apply at once |
| Scan field | Camera or scanner input, with typing always available as a fallback |

### 4.3 Showing data

| Component | Rules |
| --- | --- |
| Card | White, 1 px border, 8 px corners, section title, optional link on the right |
| KPI card | Label, value, one sub-line. Selecting it opens the filtered list behind the number |
| Data table | Sticky header, sortable columns, numbers on the right, pages of 25, 50 or 100. Selecting a row opens its detail. The name column stays in view |
| Filter bar | Search plus up to 4 filters and "Clear" |
| Bulk action bar | Appears once at least one row is selected, with the count |
| Status badge | Pill, 12 px, tint background with ink text. Always has words |
| Status line | A coloured dot, the latest status in words, and when it was updated. Use it for free-text progress |
| Key facts | Label above value, in 1 to 3 columns |
| Tabs | Underline style, with counts where useful: "Waiting for me · 3" |
| Stepper | For work with a fixed order. Horizontal on desktop, vertical on mobile |
| Timeline | Icon, what happened, who, when. Newest first. Used for history and comments |
| Progress bar | 0 to 100 %, with the number in words beside it |
| Chart | Horizontal bars for comparing groups, lines for change over time. Blue for the main series. Label values directly. No 3D, no pie charts above 3 slices |
| Approval card | Approver, level, status, comment, time. Approve, Send back and Reject appear only for the current approver |

### 4.4 Messages and overlays

| Component | Rules |
| --- | --- |
| Modal | Small for confirming, medium for a short form. Cancel on the left, main action on the right. Esc and the backdrop close it, unless something was typed |
| Drawer | Opens from the right, 480 px. For a quick look or quick edit without leaving the list |
| Toast | Bottom right, 4 seconds, one line, with Undo where possible. Never covers a button |
| Banner | Top of the page, for something that affects the whole page. Info, warning or problem |
| Empty state | Icon, one line, one action: "No orders yet" and "Create order" |
| Loading | Skeletons for tables and cards. Spinners only inside buttons |

---

## 5. Page patterns

Start from one of these before inventing a layout.

| Pattern | What it has, in order |
| --- | --- |
| Sign-in | Centred card on blue: logo, sign-in options, one error line under the form |
| Dashboard | KPI row, one or two charts, then short lists of what needs action (at most 5 each, with "See all") |
| List | Header with the main action, filter bar, table, pages |
| Status board | KPI row, then a table whose last key column is the status line. For work people follow day to day |
| Detail | Back link, name, ID and status, actions. Key facts first, then tabs or cards, then history |
| Short form | Modal or drawer, up to about 6 fields |
| Long form | Stepper with 3 to 5 steps, a review step at the end, drafts saved automatically |
| Bulk import | Choose type, download template, upload, check each row, then import the rows that are ready |
| Approval | What is being asked and its effect, the route, then the decision buttons |
| Settings | Grouped sections. People who can only view see plain text, not disabled inputs |
| Public phone page | See section 3.4 |

---

## 6. Content

### 6.1 Formats

| Type | Format |
| --- | --- |
| Money | `NPR 2,45,000`. Short form in KPIs: `NPR 24.5 L`, `NPR 4.2 Cr` |
| Date | `17 Dec 2026` |
| Time | 24-hour: `14:05` |
| IDs | Same font as the text, weight 600, never broken across lines |
| Empty value | "–", never "null", "N/A" or blank |
| Counts | Number and noun, with the right plural: "1 order", "3 orders" |

### 6.2 Wording

- Plain, short and active: "Approve order", "3 orders waiting for pickup".
- Use one word for one thing across the whole product, and use role names exactly as listed in section 1.
- Spell out an abbreviation the first time it appears on a screen.
- Errors say how to fix the problem: "Phone number must have 10 digits", not "Invalid input".
- Confirmations say what will happen, in one sentence: "The customer will be told by SMS."

### 6.3 Status colours

Map every project status to one of these five and keep it the same on every screen.

| Tone | Meaning | Typical statuses |
| --- | --- | --- |
| Green | Good or finished | Active, Approved, Completed, Received, Available |
| Blue | Moving as planned | Open, Assigned, In progress, In transit, Scheduled |
| Amber | Waiting, or soon a problem | Draft, Pending approval, Sent back, On hold, Due soon |
| Red | Needs fixing | Overdue, Rejected, Failed, Expired, Damaged |
| Grey | Ended, nothing to do | Closed, Cancelled, Archived, Locked |

---

## 7. Behaviour

1. **Role first.** Each screen reads the person's role and what they may see. Hide what they cannot use, and show read-only values as plain text.
2. **Pick, don't type.** Anything that exists in a master list (location, customer, vendor, employee) is chosen from a searchable list.
3. **Scan before typing** wherever items carry a label.
4. **Confirm what cannot be undone**, and offer Undo for what can.
5. **Nobody approves their own request.** The person who raised it never sees Approve.
6. **Optional means optional.** Never block a submit on an optional field.
7. **Check inputs** when the person leaves a field and again on submit.
8. **Never lose work.** Warn before leaving an unsaved form. Save drafts of long forms automatically.
9. **Show the trail.** Detail pages say who last changed the record and when, and keep a history.
10. **Numbers lead somewhere.** A KPI opens the list behind it.
11. **Limits are settings.** Approval amounts, alert days and ID formats come from settings, not from the code.
12. **Latest status everywhere.** If a record has a current status, show the same one wherever that record appears.

---

## 8. Accessibility

- Every action works with the keyboard, with a visible focus ring (2 px `--brand`, 2 px offset; white on blue backgrounds).
- Every input has a label. Icon-only buttons have an `aria-label`.
- Colour is never the only signal.
- Tables use `<th scope>`. Modals keep focus inside and return it when closed.
- Respect `prefers-reduced-motion`.

---

## 9. Build rules

1. All colours, sizes and spacing come from the tokens in section 2.5.
2. Components are reusable functions or framework components. No copy-pasted markup.
3. A quick prototype is plain HTML, CSS and JavaScript in one file. A production app may use any framework the tech lead approves, with the same tokens and components.
4. Prototype data sits in one place and is marked as sample data on screen. Never use real customer or staff data.
5. Actions a role cannot use are removed from the page, not hidden with CSS. The server must check permissions too.
6. No browser `alert`, `confirm` or `prompt`. Use the modal and toast.
7. Keep personal data out of web addresses.

### Before a screen is done

- [ ] Uses only the components in section 4 and the tokens in section 2.5
- [ ] At most one orange button
- [ ] Works at 360, 768, 1280 and 1440 px with no sideways page scroll
- [ ] Works with the keyboard, with visible focus
- [ ] Has empty, loading and error states
- [ ] Checked for every role in section 1
- [ ] Money, dates and empty values follow section 6.1
- [ ] Statuses use the colours in section 6.3
- [ ] No console errors

---

## Appendix A. Where the rules live in this repository

| What | File |
| --- | --- |
| Tokens (section 2.5) and every class | `frontend/src/styles.css`, the only file with colours, sizes and spacing |
| Logo, product name, sign-in layout | `frontend/src/components/Brand.tsx` (`Logo`, `PRODUCT_NAME`, `AuthShell`) |
| Buttons (4.1) | `frontend/src/components/Button.tsx`: `primary`, `accent`, `secondary`, `danger`, `ghost`, `icon`; `size="sm"` in table rows |
| Card, KPI card, data table (4.3) | `frontend/src/components/Surfaces.tsx`: `Card`, `Tiles`, `StatTile`, `Table` |
| Page header, banner, status badge, empty state, loading (3.2, 4.3, 4.4) | `frontend/src/components/Feedback.tsx`: `PageHeader` (with `back`), `Alert`, `ErrorAlert`, `StatusBadge`, `Badge`, `EmptyState`, `Loading` (skeleton), `LoadMore` |
| Inputs (4.2) | `frontend/src/components/Field.tsx` (`Field`, `Checkbox`); pickers over master lists in `Pickers.tsx`. A control with `required` gets the "*" from CSS |
| Modal, toast (4.4) | `Modal.tsx` (native `<dialog>`; Esc and backdrop close it unless something was typed; `ModalActions` is a form's button row and adds Cancel on the left inside a modal), `Toast.tsx` (4 seconds, bottom right) |
| App shell (3.1, 3.3) | `frontend/src/components/Layout.tsx`, menu in `components/nav.ts` (`NAV`, the one list). A top bar replaces the sidebar (see Appendix B): categories open a panel of sub-category columns, at most three across. Groups marked `rail` (Configurations, Administration) also keep their menu beside their pages, with a trail above the title ("Configurations › Tax"), so moving between masters is one click; below 900 px that side menu folds behind a button naming the current page. Below 1200 px the top menu folds into a panel under the bar, opened from the menu button |
| Money, dates, empty value, counts (6.1) | `frontend/src/lib/money.ts` (`formatAmount`, lakh grouping by currency), `lib/dates.ts` (`formatDate` "17 Dec 2026", `formatDateTime` 24-hour, `EMPTY` "–"), `lib/text.ts` (`count`) |

How to use them:

- Every page starts with `<PageHeader title back? actions>`. Put the main action last. Detail pages pass `back={{ to, label }}`.
- Show a status only through `<StatusBadge status="…" />`. A new status is added to `STATUS` in `Feedback.tsx` and to the table in section 1. Use `statusLabel()` where a status shows outside a badge, such as a filter.
- While loading use `<Loading />`. A spinner is allowed only inside a button, as the "Saving…" label.
- Use `<span className="id">` (or `className="id"` on a link or cell) for voucher numbers and codes. `<code>` is only for technical tokens.
- Amounts go in `num` cells through `formatAmount`, `formatBalance` or `formatNonZero`. Never format money by hand.
- Use the `Badge` with a tone only for results that are not record statuses, such as "Reconciles" or "3 problems found".
- A form's button row is `<ModalActions>`, with the main action written last. Inside a modal it adds Cancel on the left.
- A new size goes into `:root` in `styles.css` as a token first; rules below `:root` use only `var(--…)`. Media query widths are the one exception, because CSS cannot read a variable there.
- `npm run check`, `npm run build` and `npm run e2e` pass before a screen is done. The e2e suite (`frontend/e2e/screens.spec.ts`) checks part of the "Before a screen is done" list on every screen: no console errors or failed API calls, no sideways scroll at 360, 768, 1280 and 1440 px, a focus ring on the first Tab stops, and, signed in as a Viewer, no menu item or action button the role cannot use. Add each new screen to its lists.

## Appendix B. Rules not met yet

These are known gaps. Close them when the screen is next worked on, or when the API supports them.

| Rule | Gap | Why it is open |
| --- | --- | --- |
| 1, roles | Roles in section 1 are the PRD defaults; the role-to-module matrix is still proposal G2 in `docs/menu-structure.md` | Needs the accountant's review |
| 2.4 | The logo is traced from the brand guide, not Marketing's official files | Ask Marketing for the SVG files and swap the paths in `Brand.tsx` |
| 2.3 | No icon set; the only glyphs are the close cross and the menu bars | Add one line-icon set when a screen needs icons (empty states, top-bar alerts) |
| 3.1 | Top bar has the user and Sign out only, no search or alerts | No search or notification API yet |
| 3.1, sidebar | The menu is a blue top bar with category dropdowns (sub-category columns), not a 248 px sidebar; content uses the full screen width. The active category has a 3 px orange underline, the active page an orange left marker in its panel | Owner decision, 29 Dec 2026: financial screens need the full width |
| 3.3, below 600 px | Tables scroll inside their box instead of becoming stacked cards; main actions do not move to a bottom bar (long forms keep a sticky action row) | Needs per-cell labels on every table |
| 4.1 | No "More" menu; the journal draft header can show up to five actions | Build the menu when a header needs it often |
| 4.3, data table | No sortable columns or 25/50/100 page sizes; lists use keyset paging with "Load more" (100 rows), and the name column does not stay in view while scrolling sideways | The API pages with cursors and sorts on the server; sorting needs API support |
| 4.3, KPI card | KPI cards on the dashboard do not open the list behind the number (rule 7.10) | Link each tile when the matching filtered list exists |
| 5, long form | The journal form is one page, not a stepper; drafts are saved by "Save draft", not automatically, and moving to another screen inside the app gives no warning; closing or reloading the tab does (rule 7.8) | Needs a decision on auto-saved journal drafts |
| 6.1, KPI short form | Dashboard figures are in full, not "NPR 24.5 L" | Add with the number format setting |
| 6.1, empty value | Debit and credit columns leave a zero side blank, which is the accounting convention; other empty values show "–" | Deliberate; confirm with the accountant |
