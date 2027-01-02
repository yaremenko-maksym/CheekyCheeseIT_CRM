# CRM Redesign — Foundation v2 (visual and interaction language)

> **Status:** v2 draft for the CRM redesign v2 program (Wave 0, Task 0.8, 2026-11-11). It replaces
> the v1 foundation (Phase 0, owner 2026-06-23). The v1 identity is kept; its execution is raised.
> **Program spec (authority):** `docs/superpowers/specs/2026-11-11-crm-redesign-v2-design.md`.
> **Benchmarks:** `docs/design/research/2026-11-11-mobile-benchmarks.md`.
> **Scoring:** `docs/design/rubric-calibration.md`.
> **Reference mockups:** `screens/_foundation/shell-v2.md` (app shell) and
> `screens/_foundation/primitives-v2.md` (primitives).
> **Token source:** `apps/web/app/styles/globals.css` stays the single source. This file proposes the
> v2 values. The Wave 0 implementation task writes them into `globals.css`, once.
> **design-gate: degraded.** Claude Design was not driven for Task 0.8. The mockups are Playwright
> renders of HTML prototypes (`screens/_foundation/assets/src/`).
>
> **Rule:** this file is the single visual and interaction language. Every screen follows it.
> Reference **semantic tokens** (`bg-background`, `text-muted-foreground`, `border-border`,
> `bg-primary` …). Never raw hex / oklch in code, never generic gradients.

---

## 0. Owner decisions OD-1 … OD-7 (2026-11-29) and the owner look of 2026-11-30

The owner set five decisions after his first look at the mockups and the live shell. They bind this file,
the primitives and every screen, and they override any earlier rule that conflicts with them. Source:
the owner decisions file (out of repo, `BUNDLE/owner-design-decisions-2026-11-29.md`). Best-practice check:
`docs/design/research/2026-11-29-owner-design-rules.md` (the verdict table and Q3 / Q4 / Q5) and
`docs/design/research/2026-11-29-wrap-vs-truncate.md` (OD-7). **OD-5 is approved by the owner (2026-11-29) as
drawn in `detail-txn-375` and `detail-panel-1440`.** The research
confirms the rules; where it refines them, the refinement is written here. The reasons below are structure,
grid and hierarchy, not taste.

| Rule                                                                                           | What it says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Why (research)                                                                                                                                                                                             | Where it is defined                                                                                   |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **OD-1** UI meta uses structure                                                                | No «·» separator in any UI text: rows, meta lines, headers, pills, toasts, accessible names. Meta facts sit in their own elements on fixed tracks (a time column, a type label, the project as the secondary text) or are left out when the screen already shows them. Accessible names join parts with commas.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The glyph is not wrong in itself (Primer and YouTube use it); a dotted meta line is what hid the missing grid. Data-heavy systems (Carbon, Polaris, GOV.UK) put facts in columns or key / value rows.      | primitives-v2 §12.0 Row anatomy; `uirules.mjs`                                                        |
| **OD-2** sentences without dashes; empty values in words                                       | No «—» and no «–» used as a dash in any uk or en UI string: a full stop, a colon, a comma or two sentences instead. An empty value is said in words («Не вказано», «Без проєкту»), never «—». The minus U+2212 and a hyphen inside a word stay. **Ranges (owner answer to A2, 2026-11-29):** an unspaced en dash is allowed for a range **inside a data cell only** («1–15 листопада», «10:00–12:00»), drawn through the one `range()` helper; in sentences, banners, confirms, toasts, empty states and labels a range is words («з 1 до 15»).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Microsoft forbids a dash for an empty table cell; Apple, Google and Atlassian say "rewrite if possible"; Microsoft and Polaris use «1–15» in dense cells.                                                  | primitives-v2 §12 Strings (F0-27); `uirules.mjs` `range()`; `uitext.mjs`                              |
| **OD-3** one grid                                                                              | One spacing scale (§4). One column template per device class, shared by the header and every row (§4.1). A badge has its own `auto` track. Names wrap inside their track (OD-7). Numbers right-aligned, never centred. Payer → receiver is a defined cell.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Carbon, Polaris and GOV.UK all align by column type, keep one row size per layout and never centre; Polaris wraps titles that share a prefix.                                                              | §4, §4.1; `od-grid-*` frames; `geometry.mjs` `tracks`                                                 |
| **OD-4** nothing jumps                                                                         | §4.2 Layout stability.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | CLS ignores shifts within 500 ms of an input, exactly when a tab, filter or label changes, so the mockups and the code are measured by geometry, not by CLS.                                               | §4.2; `od-state-*` frames; `geometry.mjs`                                                             |
| **OD-5** detail on the grid                                                                    | One detail pattern (§8.1): header with the actions, the summary line, grouped key / value sections, the history; nothing centred.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | GOV.UK summary list, Linear properties, Stripe timeline, Android list-detail. "Centred = AI-made" has no evidence; the reason is that an operator compares fields along one left line.                     | §8.1; primitives-v2 §12.0 Detail; `detail.mjs`                                                        |
| **OD-7** wrap data, fit controls (owner 2026-11-29, adjusted by the wrap-vs-truncate research) | Data (titles, text cells, projects, names) wraps inside its track and the row grows; no line limit. A number (amount, time) never wraps and is never cut: a fixed trailing track sized to the widest realistic value, right-aligned, on line 1. A control (button, tab, tab bar, segmented control) fits its label on one line at the default size, in uk, at 320; if not, the copy is shortened or the layout changes (stacked buttons, a scrolling tab row, a select); at 200 % text it may wrap and grows (`min-height`, never a fixed height). Chips and status pills come from closed lists we write, so their slot is sized to the longest value in both locales; a filter chip group wraps as a group; data chips inside a list or table row take one line and end with a «+N» chip (owner look 2026-11-30). Menu items wrap. User free text in a list may clamp to 2–3 lines with «Показати повністю» or the row opens the detail. Long tokens (email, wallet, hash, file name, URL): owner question open; until then shown in full, breaking at safe points (a copy button in the detail), through the one `token()` helper. Never «…».                                                                                                                                                                                                                                                 | Polaris: wrap, do not truncate; Carbon, Primer: never truncate focusable elements; Atlassian: a cut lozenge is never readable.                                                                             | §4.1; `uitext.mjs` (OD-7 cut, control wrap / clip); `base.mjs` `token()`                              |
| **Owner look 2026-11-30** (owner, on the final mockups)                                        | Four fixes, binding on every screen. (1) **Rows with a thumbnail or lead** are one grid on the same tracks; the lead aligns to the top of line 1; a trailing track exists only when the row has a trailing control, so a row without one gives its text the full width; an action sits on its own line in the text column; error copy fits one or two lines at 375 («Файл більший за 10 МБ»). (2) **Status in a list row** is a pill in the trailing track on line 2, ending on the amount's END edge, so every pill of a list shares one right edge; a row with a status drops the time (the day header and the detail carry it) and names the project bare («Бета»), which keeps type + project + «Очікує валідації» on two lines at 375 and in the 440 px two-pane list. (3) **The money-edit confirm** is three proximity groups: the record (title, the date as a muted caption), a comparison grid («Було» muted and struck through, «Стане» larger and bold, optional signed «Різниця»; labels left, amounts right, tabular), then the actions; groups 32 apart, rows inside 8. (4) **Data chips in a row** (skills and similar) take ONE line: as many as fit, then «+N», whose accessible name and tooltip list the rest; the full set is in the detail. Rows of one list share one height: line 2 stays empty when there are no chips. A badge («Ви») has its own slot after the name. | «Not on a grid», «does not look good», «a wall of text», «the wraps look ugly». Not an OD-7 cut: the count is explicit and the data is one tap away (Polaris and Carbon tag lists show «+N» the same way). | primitives-v2 §3 «Owner look 2026-11-30», §12.0; `geometry.mjs` `pill`, `lines`, `chips`, `proximity` |

**Roles (glossary for the foundation, R9-34).** ADMIN, SENIOR, JUNIOR, HR and DROP. ACCOUNTANT is **retired on
main**; where an older design spec still names it (`company-share-cta.md`, `junior-hub*.md`, `pending-screen.md`,
`transaction-receipts.md`, `project-status-filter.md`, `drop-*.md`, `onboarding-contract-ux.md`) or Task 0.8 does,
that mention is historical. `CONTEXT.md` and those specs are outside this PR's zone; Master reconciles them.

Reading recorded for Master to confirm with the owner (OD-5): his "this looks strange", then "the whole
thing is not good, and not on the grid either", is read as four defects of the old phone detail, all fixed
in §8.1: (1) the centred title, amount and pill had no left line shared with the rest of the app; (2) the
type, title, amount and status had no hierarchy beyond size; (3) the label / value card put labels and
values on two unrelated edges; (4) two equal large buttons in the flow hid which action is primary. Pill
buttons are **kept** as house style (the research found no evidence against them); every primary button in
the foundation is a 12 px radius, not a pill, and the segmented control and filter chips stay rounded
because they are selection controls, not actions.

---

## 1. Direction (5 questions)

| Question             | Answer                                                                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Purpose**          | Internal CRM of a recruiting / outstaffing company: teams, projects, interviews, finance, documents, contracts. A daily working tool, not marketing.                                                                                                                            |
| **Audience**         | Operators in 5 roles (ADMIN / SENIOR / HR / JUNIOR / DROP; ACCOUNTANT is retired on main). The owner works mostly from an **iPhone** (installed PWA); the other roles split between phone and desktop. They scan lists, statuses and money, and act often. Money needs clarity. |
| **Tone**             | **dense · quiet · scannable · professional.** On the phone: App Store-grade native feel (tab bar, sheets, large titles). On the desktop: a keyboard-first operations console (sidebar, Cmd+K, dense tables).                                                                    |
| **Memorable detail** | Warm amber undertone on dark neutrals (chroma ≈ 0.004–0.012, hue 85) with brand yellow as the **only** high-energy accent: a "spotlight" of hierarchy. Money always in `tabular-nums`, sign shown by `+`/`−` and position, never by colour alone.                               |
| **Constraints**      | Tailwind v4 (`@theme inline`) + shadcn/ui + Radix / Base UI Drawer · **product UI in `uk` (default) + `en`** via Lingui · WCAG 2.2 AA · **dark theme only** (owner decision 2026-08-16) · responsive 320–2560 · 3 device classes (§10).                                         |

**Domain fit:** SaaS operations tool, so dense, quiet and scannable. No landing compositions
(centered hero, blob gradient, oversized CTA) on working screens.

**Light theme:** out of scope (spec §2). The `:root` light values in `globals.css` are not designed
against in v2 and are not a parity target.

---

## 2. Device classes and navigation model

Three device classes, scored separately (spec §5). Each has its own navigation container. The
routes, RBAC and labels are the same in all three.

| Class       | Width       | Navigation                                                                                                                                                                                                                                                                                                                                                                                                    | Content layout                                                                                                  |
| ----------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Mobile**  | < 640 px    | Bottom **tab bar**: 4 role destinations + «Ще» (More sheet). Large title per tab root; inline title + in-app back on pushed screens. **Context FAB** «+» sits above the tab bar, bottom right (on Фінанси, a money list, the create action is the docked 48 px «Нова транзакція» button in a 64 px strip above the tab bar instead, so nothing floats over an amount: D-8, primitives-v2 §12 «Create entry»). | One column; list rows have one title line and a meta of up to two lines (primitives-v2 §12.0); sheets for forms |
| **Tablet**  | 640–1023 px | 80 px **navigation rail**, labels under icons: every destination that fits by height; «Ще» modal dialog only on overflow (anchored to the rail; shell-v2 §3 dismissal). Quick-add is the rail's top button.                                                                                                                                                                                                   | One pane with push at 640–899; two panes (list + detail) from ≥ 900                                             |
| **Desktop** | ≥ 1024 px   | 248 px grouped **sidebar** (collapsible to a 64 px rail with tooltips), header with breadcrumb + page action, **Cmd+K** palette, **`?`** shortcut sheet.                                                                                                                                                                                                                                                      | Dense tables, side panel for preview, dialog confirm                                                            |

Rules that hold in every class:

- **Tab bar = navigation only.** Create actions live in quick-add (FAB / rail button / page action),
  never as a tab. A role with no create action gets no «+».
- **Context «+».** On a tab that owns one create action the FAB opens it directly (ADMIN: Користувачі → «Новий користувач»; the `aria-label` names the action); on a Фінанси phone the same «Нова транзакція» is the docked button above the tab bar (D-8; the rail «+» and the header button on larger screens). On any other
  tab it opens the role's quick-add menu (`aria-label` «Створити», `aria-haspopup`).
- **Density follows the pointer, not the width.** `(pointer: coarse)` gets touch density (44 targets,
  48 inputs, 16 px input text, 52 table rows) in every class, including an iPad at 1180 that gets the
  desktop layout (`shell-v2/shell-touch-1180.png`). `(pointer: fine)` gets desktop density.
- **«Ще» carries the badge** for destinations it hides (for example «Чекають рішення»).
- **Role-aware:** every destination list is `route-access ∩ nav items` for the role. Tab sets per role,
  More contents and quick-add actions: `screens/_foundation/shell-v2.md`.
- **Sidebar / More groups:** Огляд · Гроші · Люди · Робота · Найм · Система (new headings, copy-reviewer
  gate in the Wave 0 implementation).
- **Standalone PWA has no browser back.** Every pushed screen shows an in-app back control (44 px).
- **No left-edge swipe gesture** of our own where the system has one (it collides with the system back
  gesture). **The one exception (R3-28):** the installed standalone PWA on iOS, which has no system back
  gesture: there a pushed page gets the app's own edge-swipe back (the storyboard «Назад» row), from the
  left 20 px only and never on a tab root; in a browser tab and on Android it is off. **The standalone PWA has
  no browser reload either (R6-28, R7-09; the one rule for a manual refresh):** in a browser tab the manual refresh
  at ≥ 640 is the browser's reload, and a phone has pull-to-refresh; when `display-mode: standalone`, on every
  class, the list-level trigger — a 44 px «…» `aria-label="Дії зі списком"` at the trailing end of the list toolbar
  (the phone: in the top bar, left of the magnifier) — opens a menu whose first item is «Оновити» (the same refetch
  as pull-to-refresh: the list's query only, never a page reload), so a refetch never depends on a gesture or on
  browser chrome. primitives-v2 §7 points here. Swipe actions on
  list rows come from the trailing edge only.

---

## 3. Layout chrome

- **Top bar (mobile):** 44 px plus the safe area. Tab roots use a large title (28/34) that collapses into
  the 44 px bar on scroll. Pushed screens use the inline title (17/22, centred) with back on the left.
- **Tab bar (mobile):** 50 px plus the bottom safe area (34 px on Face ID iPhones). **A solid near-card fill**
  (no transparency, no blur, r10 R9-21: list text never shows through it) and a top `border-border`. Blur is
  allowed only on sticky section headers (92%); never on the tab bar, bottom action bars, cards, sheets or dialogs.
  Active tab:
  yellow icon + white semibold label (weight is the non-colour cue).
- **Header (desktop):** `flex-none`, sticky, opaque, `z-20` (the `StickyPageHeader` pattern). Left:
  breadcrumb (group / page). Right: bell, then the page's primary action with its single-key hint.
- **Content width:** lists and details cap at a readable `max-w` on ≥ 1440; tables and dashboards may go
  full width. No stretched line length at 2560.
- **Safe areas:** `env(safe-area-inset-*)` on the top bar, tab bar, FAB, sheets and toasts. Nothing
  interactive sits under the home indicator.
- **PWA viewport:** `<meta name="viewport" content="…, viewport-fit=cover">`; the shell height is
  **`100dvh`, never `100vh`** (iOS counts the hidden toolbar in `vh`); the tab bar and every bottom bar
  (submit bar, sheet footer) pad by `env(safe-area-inset-bottom)`, the top bar by
  `env(safe-area-inset-top)`, and the landscape sides by the left / right insets.
- **Floating-layer stacking (mobile).** The FAB (56, inset 16) owns the bottom-right corner. Toasts and
  the upload pill sit to its left: inset 12 left, **80 right**, 16 above the tab bar. They never cover
  the FAB, and the FAB never covers them. Bottom padding of every phone scroller: the one formula of shell-v2 §2 (R3-12). A money list (Фінанси) on a phone has no FAB: its create action is the docked 64 px «Нова транзакція» strip above the tab bar, and the pill and the toast span the width 16 px above the dock (D-8). Order: tab bar < FAB / toast / pill < sheet; a toast raised from inside a sheet or popover sits in that layer, above its pinned link (primitives-v2 §12 D-3, R3-17).
  With a pill showing, a toast stacks 8 px above it; at most one timed snackbar at a time (undo toasts stack, newest on top, R12-02)
  (`primitives-v2/toast-pill-stack-375.png`).
- **FAB and pill on scroll:** the one rule is `shell-v2.md` «FAB and pill on scroll» (R5-06: an unacknowledged money result never slides). On a Фінанси phone the dock is a fixed strip and never hides, so no trailing amount ever sits under a
  floating control (`shell-v2/state-scrolled-375.png`).

---

## 4. Spacing rhythm and density

**The scale (OD-3, binding): 4 / 8 / 12 / 16 / 24 / 32 / 48 px.** These are the only values for padding,
gap, margin and inset. Rhythm follows hierarchy: dense inside a block, spacious between blocks.

| Level                     | Value                                                        | Tailwind               |
| ------------------------- | ------------------------------------------------------------ | ---------------------- |
| Page gutter               | 16 (phone) / 24 (tablet) / 32 (desktop)                      | `px-4 sm:px-6 lg:px-8` |
| Inside a control          | 12 horizontal (16 for a full-width or primary button), gap 8 | `px-3` / `px-4 gap-2`  |
| Inside a card / sheet     | 16                                                           | `p-4`                  |
| Between related items     | 8 or 12                                                      | `gap-2` / `gap-3`      |
| Between sections          | 24 (phone) / 32 (desktop)                                    | `gap-6 lg:gap-8`       |
| **List row (phone)**      | 64 minimum, two lines always (§4.1); inset 16                | `min-h-16`             |
| **Table row (desktop)**   | 40; header 36 (coarse pointer: 52; 44)                       | `h-10` / `h-9`         |
| Sidebar row (desktop)     | 36 (coarse pointer: 44)                                      | `h-9`                  |
| Top bar / tab bar (phone) | 44 / 50 + safe area                                          | none                   |
| Touch target              | ≥ 44 × 44 coarse pointer; ≥ 24 × 24 fine                     | none                   |

**Proximity (OD-3, owner 2026-11-29): related closer, unrelated farther.** The gap between two groups is at least
**twice** the largest gap inside either group (inside 8 or 12; between 24 or 32). No element floats on its own: every
control belongs to the group it acts on, and the order of groups follows the order of the decision. `geometry.mjs`
`proximity` asserts it on every form (`[data-form]` with `[data-fgroup]` groups). First applied to the money form
(primitives-v2 §4): Вид, Сума with its currency, Чек, Деталі, then the save bar directly under them.

**Where another value is allowed, and only there:** (1) **sizes are not spacing**: control heights
(32 / 36 / 44 / 48 / 52 / 56), row heights, icon and avatar sizes, radii and type line-heights come from
their own tables (§3, §5, §6); (2) **optical insets inside a control**: a button's 14 / 18 px side padding
and a chip's 6 px are kept where the label must sit optically centred in its height, and each is stated in
primitives-v2 §12.0; (3) **a 1 px hairline** and the 2 px selection bar; (4) **values the platform owns**:
safe-area insets, the system keyboard, the status bar. Any other value needs a stated reason in the spec
that uses it, or it is a review finding.

### 4.1 Column tracks per device class (OD-3)

One `grid-template-columns` per list and device class, applied to the header and every row (one shared
template or CSS subgrid). Every element of a row sits on its track; nothing flows after a name that can
wrap. Drawn with guides in `od-grid-375`, `od-grid-768`, `od-grid-1000`, `od-grid-1024`, `od-grid-1440`,
`od-grid-1440-panel`; `geometry.mjs` `tracks` asserts that every track starts (or, for a trailing track,
ends) on the same x in every row of every list frame.

| Class                                                   | Template (money list)                                                                                                                                                                                                                                                                                                                                                                                                               | Notes                                                                                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Phone, and any list under 552 px (the two-pane pane)    | one grid `[lead 0] [main 1fr] 8 [amount max-content] [act 44, only when the row has a «…»]` (R12-01: the amount track is each row's own amount, aligned on the trailing edge; title and amount 15 px); no lead tile (the type label names the kind); line 1 title / amount; line 2 one line: the type, then the project when both fit (else the project wraps under the type), and status, clip, time at the trailing edge (R11-03) | Every track has one x and one width in every row of every section (`geometry.mjs` `tracks`, list-wide). Typical titles fit one line.                                                                   |
| A list ≥ 552 px (the tablet one-pane list, wide boards) | the same grid with the 36 px lead tile, the project back on line 2 at the type slot + 80 (a container query on the list, never on a card: containment breaks the subgrid), plus `[act 44]`                                                                                                                                                                                                                                          | Status and clip slots are reserved in the trailing track.                                                                                                                                              |
| Desktop table, every width (owner R9-06, option b)      | one column order: `Дата 72 · Опис · Сума 168 · Чек 56 · Тип 96 · Проєкт · дії 48`; «Опис» is sized once per main width and takes the slack: up to 420 px, never under 340 (a column leaves by the priority until it has 340), so the typical titles stay one line at 1024, 1180 and 1440; «Проєкт» takes what is left (≥ 150). No `1fr` changes width when the panel opens (R12-01, `geometry.mjs` `oneline`)                       | Columns leave from the right by a fixed priority: «Проєкт», then «Тип», then «Чек». «Дата», «Опис» and «Сума» always stay. Nothing rides in «Опис».                                                    |
| Desktop with the 480 side panel open                    | the closed-panel tracks, minus the right-most columns by that priority until the table fits (at 1440: «Проєкт» and «Тип» leave, and «дії», whose actions are the panel header's)                                                                                                                                                                                                                                                    | Every surviving column keeps its x; the page header and its primary action stay; the panel opens under the header. `geometry.mjs` `panel` tests the pair `desktop-sidebar-1440` / `detail-panel-1440`. |

- **Badges and chips** have their own `auto` track (phone: before the time; table: the 72 px status slot at
  the end of «Опис», reserved on every row). A lozenge never truncates; its label stays short (≤ 200 px,
  Atlassian).
- **Long names and text cells wrap** inside their track, with no line limit, in lists and in the desktop table
  (OD-7, Polaris: rows that share a prefix must stay distinguishable); the row grows (`min-height`, never a fixed
  height). Nothing is cut with «…». Typical values are sized to fit one line (R10-06).
- **Numbers** are right-aligned and tabular, never centred; text is left-aligned; headers align with their
  data.
- **Payer → receiver** (finance «Учасник / Проєкт»): tablet, one cell of two lines, the payer on line 1 and
  the receiver on line 2 behind a fixed 16 px direction slot, so both names start on one x; each line wraps
  inside its track (OD-7). Desktop: two columns «Платник» and «Отримувач». The project has its own column.
  It never wraps into a staircase (`od-payer-768`, `od-payer-1024`).
- **Toolbar and pagination heights follow the row size** of the layout (Carbon): a 40 px table has a 36 px
  toolbar control and a 40 px footer; a coarse pointer raises all three together.
- **Side panel width (batch review against OD-3):** the widths stay as primitives-v2 §2 sets them: **400** at
  640 to 1023, **420** at 1024 to 1439 (both modal), **480** at ≥ 1440 (non-modal, under the page header). The
  open 480 panel follows the column priority above (owner decision on R9-06, 2026-11-29). Cascade reasons in the
  400 / 420 panel wrap because they are sentences in a 352 / 372 px measure, the intended measure for prose.

### 4.2 Layout stability (OD-4)

1. **One screen header** on every screen: the same component, the same height, the title on the same left
   line. The **primary action** has one fixed place: the phone Фінанси dock or the FAB, the desktop header's
   trailing slot, the detail's header (pane / panel) or bottom bar (phone). The slot exists even when empty.
2. **Switching a tab or a filter** does not move the header, the toolbar or any column position.
3. **A button keeps its width** for all its labels: every label is stacked in one grid cell
   (`grid-area: 1 / 1`), the inactive ones `visibility: hidden`, so the width is the longest label in the
   current locale («Зберегти» / «Зберігаємо…»). No hard-coded width (it breaks in `en`); a `min-width` is
   only the fallback (`od-button-stack`).
4. **Asynchronous content reserves its space.** The skeleton is the same row component with placeholder
   bars: the same tracks, the same row height, the same line count. Loading, empty, error and loaded share
   the header, the toolbar and the column positions; the empty and error message sits in the list's first
   row slot, on the lead track (`od-state-loaded-375`, `-loading-`, `-empty-`, `-error-`).
5. **Tabular figures** for every amount, time, date and count. The shipped Inter build must carry the
   `tnum` OpenType feature (Task 0.15 checks it), or `tabular-nums` does nothing.
6. **Banners and toasts.** A toast is `position: fixed` in its reserved layer above the tab bar and the safe
   area, so it never moves content. A banner enters the flow only at the one slot under the anchored title
   and toolbar, on every class (primitives-v2 §12 Banner stack, R10-03), and the spec of that banner states how the content below moves (it is
   pushed down by the banner's height in one 200 ms step; nothing else moves).
7. **Stable scrollbar gutter on desktop:** `scrollbar-gutter: stable` on every scroll container. It has no
   effect with macOS / iOS overlay scrollbars and does no harm there.
8. **Full-height screens** use `100svh` (`min-height`), never `100vh`, so the iOS toolbar does not resize
   the layout; fixed bars pad by `env(safe-area-inset-*)`.
9. **Media** (avatars, receipt thumbnails, logos) have fixed width and height or an `aspect-ratio`.

**How it is checked.** Mockups: `geometry.mjs` (tracks, the state group's header / toolbar / chips /
primary / first-column boxes, the skeleton-loaded pair, the stacked button, the keyboard constant).
**Code (Task 0.15 and every screen wave):** a Playwright spec records `boundingBox()` of the screen header,
the toolbar, the first column's first cell and the primary action in each state (loading, empty, error,
loaded, each tab, each filter) and asserts equal x / y / width / height, ±0.5 px; CLS from
`PerformanceObserver('layout-shift')` on load stays the separate load-time gate (target 0, fail above 0.1).

**Principle:** rhythm contrast creates scannability better than one uniform padding.

**Coarse-pointer hit areas (binding).** Every control reachable by a coarse pointer has a hit area of
at least **44 × 44**, whatever its drawn size: segmented controls, the currency pill, filter chips,
search fields, the stats period control, «Скасувати» in the undo toast, small buttons (`.btn.sm`),
chevrons and «✕» icons. A smaller visual (a 36 px segment fill, an 18 px icon) gets padding or a
pseudo-element to reach 44. Measured in Playwright with `(pointer: coarse)` emulation.

**File names and other long tokens are shown in full (OD-7, supersedes R4-16).** A file name, email or URL wraps at
safe points (after «.», «-», «_», «/», «@») and the row grows; it is never middle- or end-truncated. One helper,
`token()` in `base.mjs` (`fileName()` calls it), so a different display costs one line. Wallet addresses and hashes:
§11.1.

**No card inset under 360 (R4-27).** Below 360 px every grouped list is full-bleed (no side margin, no
side border, no corner radius), in every frame and component sheet (`tabbar-admin-320`, `list-footer-320`).

---

## 5. Radius

The existing scale is kept (`--radius` = 10 px; `globals.css` already derives sm 6 / md 8 / lg 10 /
xl 14). One step is added for sheets.

| Token                      | Value | Use                                                  |
| -------------------------- | ----- | ---------------------------------------------------- |
| `--radius-sm`              | 6     | badges, kbd keys, small chips                        |
| `--radius-md`              | 8     | desktop buttons, desktop inputs, table toolbar chips |
| `--radius-lg`              | 10    | mobile inputs and buttons, list group containers     |
| `--radius-xl`              | 14    | cards, popovers, toasts, dialogs, inline alerts      |
| `--radius-sheet` **(NEW)** | 20    | top corners of bottom sheets and the More sheet      |

**Concentricity:** outer radius = inner radius + padding. A card (14) holding an input (10) needs
≈ 4 px padding to look concentric; with 16 px padding treat them as separate surfaces.

---

## 6. Type scale (Inter)

`--font-sans` = `'Inter', system-ui, sans-serif`. Hierarchy comes from scale and weight, not colour.
**`tabular-nums` on every number** (money, counts, dates, IDs). **Money is always `<amount> <CODE>`**
(«−1 250,50 USD», «320,00 USDT»): uk grouping and a decimal comma, U+2212 for the minus, the ISO code
after a non-breaking space; never a `$` symbol (USD and USDT would both read as `$`). This is the
product formatter `formatMoney` (`packages/shared/src/i18n/format.ts`); every frame, header and row
uses it. A compact amount (a chart total or a KPI caption with no room) keeps the code and the uk
compact word: «+25,9 тис. USD», «1,2 млн USD», never «25,9k $». Chart bars and ticks carry bare numbers
(«4,2», «8»); the chart caption states the unit once («тис. USD»).

| Role         | Mobile (size/line, weight) | Desktop (size/line, weight) | Use                                         |
| ------------ | -------------------------- | --------------------------- | ------------------------------------------- |
| Large title  | 28/34, 700                 | —                           | tab root title (collapses on scroll)        |
| Title        | 20/26, 600                 | 20/28, 600                  | sheet and dialog titles, desktop page title |
| Headline     | 17/22, 600                 | 15/22, 600                  | inline top-bar title, section heads         |
| Body         | **16/22**, 400             | **14/20**, 400              | rows, forms, text                           |
| Subhead      | 15/20, 400                 | 13/18, 400                  | row secondary line                          |
| Footnote     | 13/18, 400                 | 12/16, 400                  | hints, timestamps, helper text              |
| Caption      | 12/16, 500                 | 12/16, 500                  | chart axes, badges, meta                    |
| Tab label    | 10.5/13, 500 (10 at 320)   | —                           | tab bar and rail labels (iOS-sized)         |
| Overline     | 12/16, 600, uppercase, +4% | 11/16, 600, uppercase, +4%  | section headers in lists and the sidebar    |
| Money (hero) | 24–34, 700, tabular        | 24–28, 600, tabular         | amount field, KPI value                     |

- **Inputs are ≥ 16 px on mobile.** Under 16 px iOS Safari zooms the page on focus.
- `text-wrap: balance` on titles; `text-wrap: pretty` on short descriptions.
- Controls fit their label on one line at the default size (copy or layout changes, OD-7); data wraps; nothing is
  cut and nothing overflows.

---

## 7. Colour

### 7.1 Surface ladder (dark only)

Depth comes from surface steps and borders, not shadows. Each step is +0.03–0.04 L.

| Step  | Token          | v2 value               | Use                                                     |
| ----- | -------------- | ---------------------- | ------------------------------------------------------- |
| 0     | `--background` | `oklch(0.08 0 0)`      | page canvas                                             |
| 1     | `--card`       | `oklch(0.12 0 0)`      | cards, tab bar, sheets, sidebar                         |
| 1.5   | `--popover`    | `oklch(0.13 0 0)`      | popovers, menus, Cmd+K                                  |
| 2     | `--surface`    | `oklch(0.16 0.006 85)` | inputs, grouped list rows, segmented control track      |
| 3     | `--accent`     | `oklch(0.19 0.012 85)` | **raised:** active nav item, pressed row, selected chip |
| —     | `--secondary`  | `oklch(0.2 0 0)`       | secondary button                                        |
| scrim | `--scrim` NEW  | `oklch(0 0 0 / 0.6)`   | behind sheets and dialogs                               |

### 7.2 Text, lines and brand

| Token                | v1 → v2                              | Contrast (measured)                                          |
| -------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `--foreground`       | `oklch(0.97 0 0)` (unchanged)        | ≥ 16:1 on every step                                         |
| `--muted-foreground` | **0.58 → `oklch(0.64 0 0)`**         | 6.18 bg / 6.03 card / 5.77 surface / 5.38 raised             |
| `--placeholder` NEW  | `oklch(0.6 0 0)`                     | 4.92 on surface (input background)                           |
| `--border`           | `oklch(0.22 0.004 85)` (unchanged)   | decorative separation only                                   |
| `--separator` NEW    | `oklch(0.2 0.004 85)`                | hairline between list rows (inset 16)                        |
| `--input-border` NEW | `oklch(0.52 0.006 85)`               | 3.77 bg / 3.68 card / 3.52 surface / 3.29 raised (SC 1.4.11) |
| `--primary`          | `oklch(0.84 0.183 85.3)` (unchanged) | 12.6 on bg; `--primary-foreground` 0.08 on it 12.6           |
| `--yellow-muted`     | unchanged                            | hover rings                                                  |
| `--yellow-subtle`    | unchanged                            | selected-row tint; yellow text on it 10.5                    |
| `--ring`             | = `--primary`, 2 px + 2 px offset    | focus indicator ≥ 3:1 on every step                          |

Why `--muted-foreground` moves: at 0.58 it measured below 4.5:1 on the raised step, and v2 puts
secondary text on raised rows and sheets. Why `--input-border` is new: `--border` (0.22) is under
3:1 against every surface, so input outlines failed SC 1.4.11 (non-text contrast). `Input`,
`Textarea`, `SelectTrigger`, the `ShareSlider` number field and the `outline` button use `--input-border`; `--border` stays decorative.
**Banned:** `border-border` as the outline of an input or an outlined button. It measured 1.17:1 against
the card, and SC 1.4.11 asks for 3:1. Use `border-input-border`.

`text-muted-foreground` on `bg-secondary` is the tightest text pair: 4.59:1 at `oklch(0.6 0 0)`,
the value in `globals.css`. At 0.58 it was 4.23:1, under the 4.5:1 of SC 1.4.3, so do not go below 0.6.

### 7.3 Semantic status

| Token                     | Value                   | Contrast on card | Use                                                               |
| ------------------------- | ----------------------- | ---------------- | ----------------------------------------------------------------- |
| `--destructive`           | `oklch(0.65 0.21 22.2)` | 5.67             | errors, delete, debt                                              |
| `--destructive-solid` NEW | `oklch(0.52 0.2 24)`    | white on it 6.12 | every **filled** destructive surface that carries text or a glyph |
| `--positive` NEW          | `oklch(0.76 0.14 160)`  | 10.0             | income amounts (always with `+`), success states                  |
| `--warning` NEW           | `oklch(0.78 0.15 55)`   | 9.7              | pending, needs attention                                          |
| `--info` NEW              | `oklch(0.74 0.11 245)`  | 8.9              | neutral notices, in-progress                                      |

**Status is never colour alone** (SC 1.4.1): every status carries a sign, icon or word.

**Ink vs fill (council r1, F0-01).** `--destructive` is an **ink**: destructive text, icons and borders on
the dark surfaces (5.67:1 on the card). White text on a `--destructive` fill measures only **3.58:1**, so
every filled destructive surface that carries a label or glyph (the swipe «Видалити» tile, a filled
dialog action, the FAB draft count) uses **`--destructive-solid`** (white on it **6.12:1**, computed from
the oklch values by `assets/src/contrast.mjs`). A bare dot with no text may stay `--destructive`.

### 7.4 Chart palette

| Token              | Value                  | Role                                                  |
| ------------------ | ---------------------- | ----------------------------------------------------- |
| `--chart-1` NEW    | = `--primary`          | the series the question is about (one per chart)      |
| `--chart-2` NEW    | `oklch(0.7 0.14 250)`  | comparison series (blue: safe against yellow for CVD) |
| `--chart-3` NEW    | `oklch(0.75 0.12 175)` | third series                                          |
| `--chart-4` NEW    | `oklch(0.68 0.17 40)`  | fourth series                                         |
| `--chart-5` NEW    | `oklch(0.62 0 0)`      | "other" / baseline / previous period                  |
| `--chart-grid` NEW | `oklch(0.22 0 0)`      | gridlines and zero line                               |

All five series colours are ≥ 4.97:1 on every surface step. Chart rules:

- **One chart per mobile viewport**, answer visible in 2 s. A second chart on the same screen sits below
  the fold (`primitives-v2/chart-mobile-375.png` / `chart-mobile-scrolled-375.png`). Max 3 series per
  chart; label series directly (partner series by **initials** under their bars, e.g. «ВК» / «ОШ», no
  legend; the full names are in the chart's accessible summary).
- **Negative values:** hatched fill + `−` label below the zero line. Sign, not colour, carries meaning.
- A tap (any coarse pointer) or a click / arrow-key focus selects a bar; the selected month shows in the card's
  **value-line slot, reserved at rest** under the period total, so selecting never moves the plot; a hover on a
  fine pointer only previews it in a tooltip. One rule: primitives-v2 §6 (R6-05). **A bar's hit area is its
  full-height column band** (the whole slot from the top of the plot to the axis), not the painted bar, so a short
  bar is as easy to hit as a tall one. When a band is narrower than 44 px (the 12-bar «Рік» on a phone), tap
  targets give way to **drag-scrub**: a finger moving across the plot selects the band under it, and the same
  slot reads it (never a tooltip under the finger).
- Desktop: the net-profit chart follows the period control and the table filters on the same screen; the partner-payouts chart is a fixed calendar year by quarter and is titled as one (R2-16).

### 7.5 Brand-yellow discipline

Yellow marks **action or attention** only: the primary action (one per context), the active nav item
indicator, focus, the chart series in question. Never a large fill, never a decorative section
background, never body text on a yellow background other than `--primary-foreground`.

---

## 8. Containers (which surface for which job)

| Job                                       | Mobile                                              | Tablet                                                     | Desktop                                                                        |
| ----------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Short form, filters, pickers (≤ 4 fields) | Medium **detent sheet** (≈ 54% height)              | Side panel (short form); popover (filters, pickers, F0-13) | Popover or side panel                                                          |
| Long form, edit                           | Large sheet (Скасувати left, primary in bottom bar) | Side panel (width: primitives-v2 §2)                       | Side panel (width: primitives-v2 §2)                                           |
| Destructive confirm                       | **Action sheet** from the bottom                    | Centred alert dialog                                       | Centred alert dialog (width and focus: primitives-v2 §12 «Every alert dialog») |
| Detail                                    | Pushed screen                                       | Pushed page 640–899, second pane from 900                  | Side panel (preview) or page                                                   |
| Navigation overflow                       | More sheet                                          | Rail modal dialog (anchored)                               | Sidebar (always visible)                                                       |

- Sheets: drag handle, drag-to-dismiss, Esc / scrim tap closes. **A dirty form asks before it closes** (and before any route change, §11 «Navigate away with a dirty form»),
  except an armed save (§11), which is kept and carried by the upload pill.
- **Mobile form chrome (one shape).** «Скасувати» top-left, title centred, nothing top-right; the
  primary sits in a bottom bar that rides on the keyboard (it tracks `visualViewport`) or sits above the
  home indicator. A pushed form page uses the same bottom bar. Never a top-right «Готово».
  **The one exception (F0-12):** the full-screen TextEditor (`primitives-v2/form-longtext-375`) puts
  «Зберегти» top-right, because the keyboard and its chip row own the whole bottom edge there; it is
  the only top-right action in the product.
- **Picker container by width and pointer (F0-13).** One `Picker` primitive, three containers: below
  640 always the PickerSheet; from 640 a popover anchored to its field or filter chip, a **listbox** for
  ≤ 7 options and a **combobox with a search row** for more; row height 44 under a coarse pointer, 36
  under a fine one. Dates use the same split (`DateField`: a typed input plus a calendar popover; on the
  phone a sheet). Primitives §12.
- **The primary is always enabled**, except while its own request is in flight. A tap with invalid
  values validates, moves focus to the first invalid field and shows the inline errors. No "disabled
  until valid" state.
- Sheets and dialogs trap focus, restore it to the trigger on close, and are escapable (SC 2.1.2).

---

### 8.1 Record detail, the one pattern (OD-5)

Redesigned from scratch on the owner's 2026-11-29 answer ("the whole thing is not good, and not on the grid
either"). Defined once in `detail.mjs`; frames `detail-txn-375`, `detail-txn-scrolled-320`,
`detail-person-375`, `tablet-two-pane-1000`, `detail-readonly-1000`, `detail-panel-1440`.

1. **Header.** Phone: the shared top bar (back, one trailing utility such as «Поділитися»). Pane and panel:
   a 56 px header with the type label above the title on the left and the actions on the right
   («Редагувати» secondary, «…» for the rest). The actions never move between states.
2. **Identity** (phone; in the pane header on wider classes): the type label, then the title (two lines at
   most), on the container's left line.
3. **Summary line:** one grid `[amount minmax(0,1fr)] [status auto]`. The amount is large (32 / 40, tabular,
   left); the status lozenge has its own trailing slot, so it never moves with the amount's length. The date
   and time below in muted text.
4. **Sections as `<dl>`**, in a fixed order: **Сторони** (payer, receiver), **Гроші** (account, receipt,
   salary parts), **Контекст** (project, period, comment), **Аудит** (created by, created at). Phone: the key
   above the value, both on one left line, rows on the card surface. Pane / panel: a fixed key track
   (144 px pane, 128 px panel) so every value starts on one x. A fact the summary already shows (the amount,
   the type) is not repeated. An empty value is «Не вказано» in muted text, or a link that adds it when the
   role may.
5. **History:** a timestamped list (a 96 px tabular time track, the event, the actor), oldest first.
6. **Actions.** Phone: a sticky bottom bar (the dock geometry: 8 px padding, 48 px controls, hairline top,
   safe-area padded) with **one** primary and «Інші дії». Never two equal big buttons in the flow. A
   row-specific edit sits with its section as a row action. Read-only roles get no bar and no header action
   («Лише перегляд» on wider classes).
7. **Placement by class:** phone, a pushed page; tablet ≥ 900, the right pane of the two-pane list;
   desktop, the 480 px panel next to the table at ≥ 1440 (§4.1: it takes width from «Опис» only).

**Section-header action slot (owner 2026-11-29).** The trailing side of a section header («Сторони», «Гроші»,
«Контекст», «Аудит») carries one per-section action when the viewer's role can act: Гроші «Замінити чек»,
Контекст «Змінити» (opens the edit form at that group), Аудит «Уся історія» (scrolls to the history). Otherwise it is
empty. A text button on the header's baseline, right-aligned to the card's trailing edge, with a 44 px hit area on a
coarse pointer drawn by negative margins, so a header has one height with or without it (`detail-txn-375`,
`tablet-two-pane-1000`, `detail-panel-1440`).

Nothing in the pattern is centred. A screen's person or project detail uses the same pattern (identity on the
left with a fixed 56 px avatar, sections, history), never a centred hero.

## 9. Motion

Compositor-only (`transform`, `opacity`). High-signal, never decorative. **No `transition: all`.**

| Kind                                 | Duration   | Easing                                                |
| ------------------------------------ | ---------- | ----------------------------------------------------- |
| Micro (press, hover, focus, toggle)  | 120–150 ms | ease-out                                              |
| Standard (popover, toast, row state) | 200 ms     | enter `cubic-bezier(0.2, 0, 0, 1)`                    |
| Sheet / page push                    | 280 ms     | enter `cubic-bezier(0.2, 0, 0, 1)`                    |
| Any exit                             | 150 ms     | ease-in, quieter than the enter                       |
| Drag release (sheet, swipe row)      | spring     | the only place for springs (`m.*` under `LazyMotion`) |

- **Push / back:** View Transitions (slide 30% + fade). **Tab switch: instant**, no animation.
- **Desktop:** route changes are a 150 ms crossfade; no slides.
- **`prefers-reduced-motion`:** every movement becomes a 120 ms crossfade; drag still follows the finger.
- Press feedback: `scale(0.97)` on buttons and rows, removable if it distracts.
- Loading: skeletons that match the final layout (no layout jump); no blocking spinner over content.
- Storyboard: `screens/_foundation/assets/primitives-v2/transition-storyboard.png`.

---

## 10. Responsive

**Hard gate** (`.claude/rules/common/responsive-design.md`): every screen is fully usable at the five
reference widths below. Mobile-first: the base is mobile, scale up with `sm` / `md` / `lg` / `xl`.

| Width | Class   | Check                                                                                                              |
| ----- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| 320   | mobile  | nothing overflows; tab labels fit; sheets reach 36% top; long row titles follow primitives-v2 §12.0                |
| 375   | mobile  | the reference phone (iPhone 13 mini / SE 3 layout width; 812 tall frame)                                           |
| 768   | tablet  | rail + one pane with push (two panes from 900); touch heights (48 inputs, 44)                                      |
| 1024  | desktop | sidebar 248 (or collapsed 64) + dense table; the narrowest desktop                                                 |
| 1440  | desktop | wide table columns appear (≥ 1280); the side panel turns non-modal (width: primitives-v2 §2); content `max-w` caps |

- **Wide screens (1920 and up, F0-06).** The page content is capped at **1280 px and left-aligned**
  next to the sidebar; the space to its right stays empty background, never a stretched table. The
  ≥ 1440 non-modal side panel (width: primitives-v2 §2) sits in the flex row at the right edge of the window and the main
  area gives up its width: on 1920 with the panel open, main is 1920 − 248 − 480 = 1192 px and the table
  fills it beside the panel, never under it (`primitives-v2/sheet-panel-1920`). The row being edited
  keeps the selection cue (inset yellow edge + `--raised`).
- Dense tables on mobile become 2-line list rows (key value right-aligned), never silently cut columns.
- Stable toolbar, grid and counter sizes: nothing jumps on hover, label change or class change.
- **Verification:** Playwright at each width: `scrollWidth ≤ clientWidth`, everything reachable,
  touch targets measured.

---

## 11. Interaction rules (spec §4.5b, binding for every screen)

- **Never block.** Input feedback < 100 ms. Writes are optimistic where the action is reversible.
- **Finance writes** are sent immediately. No double submit (while in flight the submit control is
  `aria-disabled="true"`, never `disabled`: it ignores taps and stays announced; primitives-v2 §4). **No auto-retry of money creates.** A form that already sends an idempotency key is shown
  optimistically, with rollback and a visible error, and an unknown outcome may be resubmitted only with
  the same key.
- **Carve-out — the four forms without a key** (expense, admin-income, admin-transfer, company
  deposit) keep today's behaviour until the first Wave 1 task ships the key: **no optimistic insert**
  (the row appears after the server confirms) and **no automatic or one-tap resubmit**: the unknown
  alert itself never offers a resubmit. The one way to send the money again is a **user-confirmed new
  create after seeing the refreshed list**: «Немає: створити ще раз» under that list, then a confirm
  that names the amount, then exactly one new request (see the unknown-outcome row of the table below).
- **Save failures, never merged.**
  - **422 (the values are wrong):** an inline error on the field, focus moved there, **no retry
    button**; the primary stays «Зберегти» (`primitives-v2/save-failure-definite-375.png`).
  - **Definite, not about a field:** a 4xx other than 422, a 500 / 503 returned by the app itself, or
    the app knew it was offline before sending. Wrote nothing. An inline `role="alert"` above the form,
    values and receipt kept, a manual «Повторити збереження»
    (`primitives-v2/save-failure-offline-375.png`).
  - **Both definite cases at ≥ 640 (R4-31)** happen in the open side panel, the same way: the alert tops
    the panel body and takes focus, a field error sits inline under its field, the primary stays enabled,
    no toast and no pill, and the panel never closes on its own (`primitives-v2/save-error-offline-768`,
    `primitives-v2/save-error-definite-1024`). **The primary per case (R5-15), every class:** offline or a
    server error with no field → «Повторити збереження» (the same payload is resent); a field error →
    «Зберегти» (the user changes the field first). A create says «Транзакцію не надіслано»; an edit says
    «Зміни не збережено» («Немає з’єднання. Зміни залишились у формі.»).
  - **Unknown** — it may have committed: a 502 / 504 from the gateway, a Cloudflare 524 (prod sits behind
    Cloudflare), a connection dropped after sending, or a client timeout. On a form without a key the
    alert reads «Відповідь не надійшла. Форма й чек залишились. Перевірте список: якщо транзакції там
    немає, її можна створити ще раз.»; the form and receipt stay; **no retry button on the alert**.
    **An unknown draft is read-only:** from send until it leaves the unknown state the form shows the
    sent values, with the line «Надіслано о 14:32. Змінити не можна»; every control is dimmed and
    `aria-disabled="true"` (shown and announced, never hidden, never the `inert` attribute). The check
    sheet, «Шукаємо: …» and «Немає: створити ще раз» use exactly the sent payload. To change a value
    the user discards the draft (`save-failure-unknown-375.png`). **A failed draft stays editable**:
    nothing was saved, so saving it again sends one new request with no gate; only an unknown draft
    carries the duplicate risk.
    «Перевірити список» is the filled primary of a locked unknown draft (the form is read-only) and opens
    the **check sheet** «Нові записи», which replaces the form sheet (the form stays in memory and returns when it closes; primitives-v2 §12 Dismissal), refetched on open.
    It names what to look for («Шукаємо: −1 250,50 USD», «Витрата», «без опису», «надіслано 14:32»; the line carries the sent description («без опису» when it is empty), the project when one is set and the business date when it is not today, so the user can compare the field a «Схожа» tag names. Row titles in the check sheet follow the one row rule, primitives-v2 §12.0 «Title») and lists **only
    the current user's own rows created from `t − 5 хв`, newest created first** (sub-header «Лише ваші
    записи з 14:27»: ADMIN sees every row, so a
    colleague's equal amount, a salary for example, must never read as «Збіг»), without the list's
    filters or date sections; each row shows its business date and its server creation time («Нова», «14:33»). **The bound tolerates a wrong device clock:** `t` is the device send time and `created_at`
    is server time, so a device clock that runs ahead would hide the committed row, show the empty text
    and unlock a duplicate; the query starts 5 minutes before `t`, and the sub-header names that real
    bound. **«Збіг», «Схожа», «Раніше» and «Нова» have one definition: primitives-v2 §5 (the time test first, R3-07; the payload test, the warning tone of a «Схожа» after the send, the `Date`-header fallback); this file does not restate them.** Every other new row shows only «Нова», «14:33» in `--muted-foreground`: only «Збіг» uses the brand yellow (§7.5). With
    new rows but no match the line «Збігів немає» sits above the exits; with no new rows the body reads
    «Нових записів з 14:27 немає» (`save-failure-unknown-empty-375.png`). A 44 px «Оновити»
    refetches. **A failed refetch** (likely: an unknown outcome usually means bad connectivity) shows
    `role="alert"` «Не вдалося оновити список» with a 44 px «Повторити» in place of the status line and
    the list; it never shows the empty text or «Збігів немає», and the hint reads «Список не оновився.
    Створити транзакцію ще раз можна лише після того, як він оновиться.»
    (`save-failure-unknown-refetch-failed-375.png`). Two exits under the list: «Є в списку: закрити чернетку» and «Немає: створити ще раз». **A
    match changes their weight:** with a «Збіг» row, «Є в списку: закрити чернетку» becomes the filled
    primary (`save-failure-unknown-match-375.png`), the hint names the row («Схоже, це ваша транзакція: −1 250,50 USD, створена о 14:33. Перевірте її, перш ніж створювати ще раз.») and the
    recreate confirm adds «У списку є збіг о 14:33» to its description. **With a «Збіг» or a warning «Схожа» row,
    «Створити ще раз» in the recreate confirm is neutral on every class and «Скасувати» keeps the initial focus**
    (R6-01, the mirror of the close weight; generator assert `closeWeight`); only a list with neither may draw it
    filled. **Without a «Збіг» row «Є в
    списку: закрити чернетку» confirms first** (the list is empty, failed to load or has no match),
    because it drops the frozen payload: «Закрити чернетку −1 250,50 USD? У списку її не знайдено» (`save-failure-unknown-empty-375.png`); with a warning «Схожа» and no «Збіг» it reads «Закрити чернетку −1 250,50 USD? Збігу немає, але є схожа о 14:33.». With a match
    it stays one tap.
  - **The 60 s gate counts from the moment the failure arrived**, never from the send: nginx closes an
    upstream read after 60 s (`proxy_read_timeout 60s`) and Cloudflare after 100 s, so a timeout can
    reach the client after a send-based gate has already passed while the origin may still commit.
    Until the gate, «Немає: створити ще раз» is `aria-disabled` (described by the hint line «Сервер міг
    зберегти транзакцію із запізненням. Через хвилину після помилки список оновиться сам, і тоді її
    можна буде створити ще раз.») and shows the countdown «Можна через 0:42», which is **never in a live
    region**. «Немає: створити ще раз» unlocks only after a **successful** refetch that ran at least
    60 s after the failure arrived. At the gate the sheet runs **one automatic refetch**; when it
    returns, the sheet's one
    `role="status"` announces the unlock once («Оновлено о 14:34:01. Тепер можна створити ще раз»;
    with a «Збіг» the status reads «Оновлено о 14:34:01. Знайдено збіг» and never announces the unlock; the unlock text shows only when there is no match)
    (`primitives-v2/save-failure-unknown-375.png`, `save-failure-unknown-list-375.png`). Both exits are owner-approved 2026-11-12. Reached from elsewhere, the kept form is the pinned row «−1 250,50 USD» · «Результат невідомий», «14:32», «Витрата» with a tonal «Відкрити»
    (`primitives-v2/listrow-draft-375.png`).
  - App 500/503 counts as definite only for endpoints that commit in one DB transaction and swallow post-commit errors; Wave 1 verifies this per endpoint (AC + test) before the form shows a retry.
  - **Wave 1 AC (check sheet):** the list API takes a created-after time and returns the current
    user's rows created from it, ordered by creation time, newest first (the sheet passes `t − 5 хв`). The list response exposes `Date` (`Access-Control-Expose-Headers` if the API is cross-origin). The check-sheet fetch is a network request with `cache: 'no-store'`, excluded from every service-worker route and from the TanStack cache: a cached or service-worker fallback never unlocks the recreate and never gives the offset. Only a 2xx response counts as a successful refetch, and `offset` comes only from that response's `Date`. «Збіг» compares the server-normalised values (as the list returns them), never the values the form sent. The columns exist (`transactions.created_by`,
    `transactions.created_at`, with an index on `created_at`); the API filter itself is Wave 1 work.
  - **Wave 1 AC (session; mandatory security review):** the session slides. Any authenticated request
    whose token is older than 24 h gets a fresh 7-day cookie, so an active user is never signed out, and a
    user away for 7 days is, as today (owner decision 2026-11-12). No session probe runs when a form opens:
    the renewal makes a mid-use expiry rare, and it adds no request. The 401 interceptor
    (`apps/web/app/lib/axios.ts`, today a hard `window.location.href` to `/login` on every 401) redirects
    directly only when no draft exists in any state and no form is dirty; otherwise it raises the «Сесія
    завершилася» state (the session row below). A create that got a 401 writes its marker as `failed`, and
    «Увійти знову» turns `armed` markers into `failed`.
  - **Wave 1 AC (search on paged lists):** where a list API accepts a search parameter, the search goes to
    the server and the «Пошук охопив записи з …» line never appears (primitives-v2 §3).
- **Offline** never disables creation: the create control (the FAB, the docked button on a Фінанси phone, or the tablet and desktop create control) stays enabled (no dim, no `aria-disabled`). Saving while
  offline gives the inline definite alert above with every value kept.
- **Money drafts: one state model for any number of drafts.** A **draft** is a money create the user
  saved or armed that has no acknowledged result yet. Several can exist at once (an armed draft blocks
  nothing). Each draft is in exactly one state: **armed**, **in flight**, **failed**, **unknown** or
  **saved**; a saved draft leaves the model at once, announced by the snackbar (6 s), so the slot never holds a success. **In flight is a UI state, not a marker phase:** the create has left
  and its response (or the client timeout) has not reached this page. Each draft has its own marker, a
  `localStorage` entry under its own key (`crm.moneyDraft.<random id>`) holding `{ t, phase: 'armed' |
'sent' | 'failed', amount, currency }` (D-5: the signed amount and the currency, never a payload, a description or a receipt). While the receipt uploads the primary reads
  «Зберегти після завантаження чека»; a tap **freezes the payload** and arms. The table below is the
  single source; every frame and every other paragraph agrees with it.

  | Event                                                                                                                                                                                                              | Button / pill / list show                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | What is sent; the marker                                                                                                                                                                                                                                                                                                                                                                       | How the user leaves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
  | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | **Arm** (tap the primary while the receipt uploads)                                                                                                                                                                | Primary «Збережеться −1 250,50 USD після завантаження чека», «чек 62%» as a `progressbar`; one announcement «Збереження заплановано». Under it the 44 px text button «Не зберігати автоматично». The leading control reads **«Згорнути»** (`shell-v2/quick-add-txn-armed-375.png`, `-320.png`). The armed primary is `aria-disabled="true"` (never `disabled`, so it keeps focus and its name); a repeat tap toggles nothing (no `aria-pressed`) and shows the hint «Чек ще завантажується. Транзакція збережеться сама, щойно він завантажиться»                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Nothing yet; the payload is frozen in memory. The marker `{ t, phase: 'armed' }` is written                                                                                                                                                                                                                                                                                                    | «Згорнути», a drag down or a scrim tap close the sheet and keep the save armed (the **Dismiss** row)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | **Send** (every money create: a plain save with the receipt already uploaded or a link, or an armed draft whose receipt reached 100%)                                                                              | **In flight.** Sheet open: the primary keeps its label, shows a 16 px spinner and is `aria-disabled="true"`. Sheet closed: the pill reads «Зберігаємо −1 250,50 USD…» · «Відкрити», and the pinned row «Зберігаємо…», «Витрата» (`primitives-v2/upload-pill-inflight-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Exactly **one** create. At the moment it is sent the marker is written (plain save) or switched (armed) to `{ t: <send time>, phase: 'sent' }`                                                                                                                                                                                                                                                 | Nothing to do: discard is unavailable only now, while the request is in flight                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
  | **Edit** of an armed draft (any field, the currency included), **replacing or removing the receipt**, or **«Не зберігати автоматично»**                                                                            | The primary returns to «Зберегти після завантаження чека»; one announcement «Автоматичне збереження вимкнено»; the leading control reads «Скасувати» again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Nothing; the upload continues. The marker is removed (no save is pending)                                                                                                                                                                                                                                                                                                                      | Stays in the form; the draft is kept                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | **Currency change** (an edit: everything in the Edit row applies)                                                                                                                                                  | Switching to USDT with a file attached, uploading or armed: the file card **stays**, red, with the inline error «Для USDT лише посилання з експлорера» and two exits, «Замінити посиланням» and «Видалити чек» (`primitives-v2/form-receipt-usdt-file-375.png`). **Nothing is deleted silently.** Switching to USDT with an empty receipt: the explorer-link field directly, no «Файл» mode (`form-receipt-usdt-empty-375.png`). Leaving USDT keeps the explorer link (a link is valid for any currency)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Nothing; an upload in progress continues. The marker is removed (no save is pending)                                                                                                                                                                                                                                                                                                           | Stays in the form; a save tap focuses the card and repeats the error until the file is replaced by a link or removed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | **Receipt upload fails while armed**                                                                                                                                                                               | The draft becomes **failed**, never a silent disarm. Sheet open: the receipt card turns red with «Чек не завантажився: з’єднання перервалося» and «Повторити» / «Замінити»; the primary reads «Зберегти»; the leading control reads «Згорнути» (`primitives-v2/form-receipt-failed-375.png`). Sheet closed: the pill «Не збережено −1 250,50 USD» / «14:32», «Відкрити» (`upload-pill-failed-375.png`) and a pinned row «Не збережено», «14:32», «Витрата»; one announcement «Транзакцію не збережено»                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Nothing was sent. The marker switches from `armed` to `failed` (the **Definite failure while hidden** row)                                                                                                                                                                                                                                                                                     | The pill or the row reopens the draft. «Повторити» re-arms it: the payload and the intent are kept, so one tap retries the upload and arms the same save again. «Замінити» restarts with a new file, then «Зберегти» (or arming again) saves. «Згорнути» keeps it; «Видалити чернетку» discards it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
  | **Dismiss** while armed                                                                                                                                                                                            | The sheet closes. The pill reads «Збережеться −1 250,50 USD» / «62%», «Відкрити чернетку» (`primitives-v2/upload-pill-armed-375.png`); a toast stacks above it (`toast-pill-stack-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Nothing until the receipt reaches 100%; then the **Send** row                                                                                                                                                                                                                                                                                                                                  | A pill tap reopens the same draft. «+» opens a **new** form; two armed drafts read «Збережуться 2 транзакції» / «Після завантаження чеків», «Відкрити», with each draft's percentage on its own pinned row (`upload-pill-multi-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
  | **Success**                                                                                                                                                                                                        | Sheet open: it closes. A **snackbar** «Збережено −1 250,50 USD» with «Відкрити» (the Snackbar rule below: 6 s, `upload-pill-saved-375`); it is the announcement (`role="status"`). The row appears in the list after the server confirms. **Whatever the slot already holds (failed, unknown, armed, in flight)**, a success is still a snackbar in its own layer above the pill (R9-24, owner 2026-11-29); it never becomes a pill and never queues (`upload-pill-saved-over-failed-375`, `upload-pill-saved-over-armed-375`). A confirmed edit is a snackbar too, with «Відкрити» as its next step (R6-23, `toast-pill-stack-375`; the record exists and its sheet showed the saved values)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | The one create, 2xx. The marker is removed                                                                                                                                                                                                                                                                                                                                                     | The pill body opens the transaction; ✕ or a swipe only dismisses; either way the draft is gone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
  | **Definite failure** (422 or any definite case above)                                                                                                                                                              | Sheet open: a 422 puts its error on the field and focus on the first invalid field, with no alert (R10-11, §11.1); any other definite case shows the inline alert, which takes focus. Sheet closed: the pill holds «Не збережено −1 250,50 USD» / «14:32», «Відкрити» **until tapped** (`upload-pill-failed-375.png`); one announcement «Транзакцію не збережено». Фінанси pins the draft row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | The one create wrote nothing. The marker switches to `{ t: <failure time>, phase: 'failed' }` (no finance data) for as long as the draft exists (the **Definite failure while hidden** row)                                                                                                                                                                                                    | A pill or row tap reopens the draft with the alert; the draft stays editable and a save sends one new request with no gate. «Згорнути» keeps it (the **Close** row); «Видалити чернетку» discards it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | **Definite failure while hidden** (the PWA is in the background when it arrives, or the OS kills it afterwards)                                                                                                    | Nothing new on screen: the pill, the pinned row and the FAB dot wait for the next visible moment. After a kill the next boot shows the `failed` page-kill dialog: its text and answers are primitives-v2 §12 «Page kill dialog», the one rule (`primitives-v2/alert-pagekill-failed-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Nothing is sent. The marker stays `failed` for as long as the draft exists: only a save, «Видалити чернетку» or the acknowledged boot alert removes it. Opening the draft, seeing the failure or «Згорнути» never does, so an iOS kill after «Згорнути» still raises the boot alert                                                                                                            | «Зрозуміло» removes every `failed` marker and the alert; without a kill, the pill or the row opens the draft                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
  | **Unknown outcome**                                                                                                                                                                                                | Sheet open: the unknown alert. Sheet closed: the pill holds «Результат невідомий» / «−1 250,50 USD», «14:32», «Відкрити» until tapped (`upload-pill-unknown-375.png`); Фінанси pins the draft row (`listrow-draft-375.png`). Inside the draft, «Перевірити список» opens the check sheet (the failure rules above; `save-failure-unknown-list-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | The one create; it may have committed. **Nothing is re-sent automatically.** The marker stays `sent`                                                                                                                                                                                                                                                                                           | «Є в списку: закрити чернетку»: one tap with a «Збіг» row; without one the confirm «Закрити чернетку −1 250,50 USD? У списку її не знайдено» comes first («…? Збігу немає, але є схожа о 14:33.» when a warning «Схожа» is listed). The draft closes, nothing is sent, the marker is removed. «Немає: створити ще раз» unlocks by the 60 s gate above, then the confirm «Створити −1 250,50 USD ще раз?» (`confirm-recreate-375.png`) and exactly **one** new create (the **Send** row again, a new `t`), built from the sent payload. «Згорнути» keeps the draft (the **Close** row); «Видалити чернетку» discards it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
  | **Unknown draft: edit** (any attempt to change a field, the currency, the type or the receipt)                                                                                                                     | Nothing changes: from send until the draft leaves the unknown state the form shows the sent values read-only, with «Надіслано о 14:32. Змінити не можна», and the optional fields expanded as read-only text (Дата, Проєкт, Опис) with no «змінити» link, so the user can recognise the row in the check sheet; every control is dimmed and `aria-disabled="true"`, still shown and announced (`primitives-v2/save-failure-unknown-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Nothing. The marker stays `sent`. The check sheet, «Шукаємо: …» and «Немає: створити ще раз» use exactly the sent payload                                                                                                                                                                                                                                                                      | To change a value the user discards the draft («Видалити чернетку») and creates a new one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
  | **Check sheet: the refetch fails** (on open, at the gate or on «Оновити»)                                                                                                                                          | `role="alert"` «Не вдалося оновити список» with a 44 px «Повторити» replaces the status line and the list; never the empty text, never «Збігів немає». The hint reads «Список не оновився. Створити транзакцію ще раз можна лише після того, як він оновиться.»; «Немає: створити ще раз» stays `aria-disabled` with no countdown (`primitives-v2/save-failure-unknown-refetch-failed-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Nothing. The marker stays `sent`                                                                                                                                                                                                                                                                                                                                                               | «Повторити» refetches. «Немає: створити ще раз» unlocks only after a **successful** refetch that ran at least 60 s after the failure arrived. «Є в списку: закрити чернетку» stays available, always behind its confirm (no row can match)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
  | **Session expired** (any request returns 401: a save, a receipt upload, a refetch or a read; rare, because the session slides, see the Wave 1 AC)                                                                  | Its own state «Сесія завершилася», never «Не вдалося зберегти», «Не вдалося оновити список» or «Чек не завантажився». The app goes to sign-in directly **only when no draft exists in any state (armed, in flight, failed, unknown) and no form is dirty**. Otherwise, on any tab, sheet open or closed: `role="alertdialog"` «Сесія завершилася. Увійдіть знову, щоб продовжити.» with «Увійти знову» and «Не зараз» (never «Скасувати»: the form behind it uses that word to discard). The body says what happens to each item, one line each, and never says «втрачено» (owner decision D-1: the typed data is kept on this device and comes back after sign-in): a dirty money form with a receipt «Дані форми та вибраний чек збережуться на цьому пристрої й повернуться після входу.», any other dirty form «Введені у формі «{form}» дані збережуться на цьому пристрої й повернуться після входу.»; an armed money draft stays armed (D-1) and needs no line; another draft that was sent and has an unknown result «Інша чернетка {amount}, надіслана о {time}: після входу перевірте список, перш ніж створювати її знову.» (its marker survives the sign-in, and the server may have the record). All three are in the strings table (primitives-v2 §12: `session-alert-money-form.1`, `session-alert.3`, `money-save-and-drafts-r4.1`). When the body names anything, the initial focus is on «Не зараз» and Enter does not sign in. A 401 on the receipt upload raises this alert, and the armed row reads «Сесія завершилася», never «з’єднання перервалося», «Повторити». While a create is in flight, the alert waits until that request returns. An open check sheet shows this alert, never «Повторити» (`primitives-v2/alert-session-expired-375.png`) | A save that got a 401 did not commit (the server refused it before the handler): its marker becomes `failed`, never `sent`. «Увійти знову» turns every `armed` marker into `failed` (t = now), so the boot alert after sign-in reads «збереження не вдалося», never «застосунок закрився під час завантаження чека». Every marker survives the sign-in, and the boot rules pick it up after it | «Увійти знову» goes to sign-in (the named input is kept on this device per D-1; the markers stay). «Не зараз» closes the alert and keeps the screen. The app then **pauses its background requests** (polls such as the bell's 30 s feed, guard refetches, focus refetches) and shows the persistent `role="status"` banner «Сесія завершилася», «Увійти знову» in the offline-banner slot (`shell-v2/session-banner-375`). The alert comes back only on a user-started request (a save, an upload, «Оновити», opening a page). **While the banner shows, opening any create or edit form («+», `C`, an edit action) and the banner's «Увійти знову» run the loss check first:** if anything would be lost, the alert shows again and names it; otherwise sign-in starts directly. The banners follow the one stack order (primitives-v2 §12, Banner stack): impersonation pinned first, then «Сесія завершилася», then the newest of the rest; two show and the others fold into «Ще N», but the session banner and the page-kill alert never fold                                                                                                                        |
  | **Open a notification** (a row in the bell's panel deep-links to its target)                                                                                                                                       | The panel closes and the target page is pushed; drafts, markers and the upload pill stay, as on any navigation. With a form open the bell can still be reachable (the ≥ 1440 side panel is non-modal, and the header stays live beside it), so opening a row with a dirty form first runs the dirty-close confirm (row «Navigate away with a dirty form»)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Nothing money-related: opening the row marks it read (`PATCH /api/notifications/:id/read`); every marker is unchanged                                                                                                                                                                                                                                                                          | Back returns to the page the bell was opened on, never to the panel (shell-v2 §2, Notifications panel)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
  | **Navigate away with a dirty form** (any route change while a form holds unsaved input: a tab-bar tab, the sidebar, a notification row, the `G` keys, Cmd+K, «Відкрити Фінанси», browser back or the back gesture) | Nothing new on the form: the router blocker (TanStack Router `useBlocker`) holds the navigation and runs the same dirty-close confirm as closing the sheet («Вийти без збереження?» · «Вийти» / «Залишитися», primitives-v2 §4); «Залишитися» keeps the form and the URL, «Вийти» discards the input and completes the navigation. A clean form never asks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Nothing is sent. **Money drafts keep their own rules, unchanged:** an armed save is kept and carried by the upload pill, and a failed or unknown draft keeps its marker, so neither asks here                                                                                                                                                                                                  | The navigation completes after «Вийти», or is cancelled by «Залишитися»; browser back that is cancelled restores the current history entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
  | **Page kill** (tab closed, OS kill, crash)                                                                                                                                                                         | At the next boot: **one alert per phase**, never one per marker (the boot rules below; `state-page-kill-375.png`, `alert-pagekill-sent-375.png`). Each names the marker's signed amount and time (D-5); `sent` **offers no resubmit**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `armed`: nothing, the request never left. `failed`: nothing was saved. `sent`: the one create; it may have committed. Nothing is re-sent                                                                                                                                                                                                                                                       | «Зрозуміло» removes every marker of that phase and the alert (on `sent` the button reads «Закрити» and keeps the markers until the late-commit guard's refetch succeeds); on `sent`, «Оновити список» / «Відкрити Фінанси» also opens the check sheet «Нові записи» filtered from the earliest `t − 5 хв` with the same server-time test: a row created before `earliest t + offset − 5 s` reads «Раніше», «14:29»; when `t` is not today every boot time carries the date («10.11 о 14:32», «з 10.11 14:27», «Раніше», «10.11 14:29»); the marker holds the signed amount and currency, so a later row of the same signed amount and currency is tagged «Схожа», «та сама сума», never «Збіг» (description, type and project are not stored). **Late-commit guard:** app-owned from boot, sheet open or not (the boot rules below): «Закрити» until its background refetch at `max(boot, latest sent t + 160 s)` succeeds, then «Зрозуміло». No draft form is behind it: the sheet names the time, not an amount, and offers no resubmit (`primitives-v2/check-sheet-boot-375.png`); a failed refetch there reuses the «Не вдалося оновити список» alert with «Повторити» |
  | **Close a failed or unknown draft**                                                                                                                                                                                | The leading control reads **«Згорнути»**; a drag down and a scrim tap do the same. No confirm: nothing is lost (`primitives-v2/save-failure-offline-375.png`, `save-failure-unknown-375.png`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Nothing. The marker is unchanged: a `failed` or `sent` marker survives a page kill, so the next boot still reports the draft                                                                                                                                                                                                                                                                   | The sheet closes and the draft stays: the pill and its pinned row reopen it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
  | **Explicit discard**: the 44 px control «Видалити чернетку» under the primary of a **failed or unknown** draft; **unavailable only while its request is in flight**                                                | A confirm that names the amount: «Видалити чернетку −1 250,50 USD?» with «Видалити» and «Залишити» (`primitives-v2/confirm-discard-draft-375.png`). For an unknown draft the description adds «Якщо транзакцію вже збережено, вона залишиться в списку.»                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Nothing; any upload is aborted. The marker is removed                                                                                                                                                                                                                                                                                                                                          | «Видалити»: the draft, its pill state, its row and its marker are gone. «Залишити»: back to the draft                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
  - **The pill is one button (R4-15, R5-34).** Its whole body opens the draft (or the record); the trailing «Відкрити…» of its second line is that button's label, drawn in accent ink, and the status before it («62%», a time) stays muted (`upload-pill-*-375`). No other control sits inside a pill; «Ще {n}» is its sibling (§11 queue).
  - **One pill slot, one precedence.** The pill shows the highest state among all drafts: **unknown >
    failed > in flight > armed**. It names the amount when one draft is in that state and a
    count when more: in flight «Зберігаємо 2 транзакції…»; armed «Збережуться 2 транзакції» / «Після завантаження чеків», «Відкрити» (never one merged percentage: each pinned row shows its own); a success leaves the slot at once as the snackbar (R12-02). **Unresolved** drafts (failed and unknown, counted together): one shows its own pill
    («Не збережено −1 250,50 USD» / «14:32», «Відкрити», «Результат невідомий» / «−1 250,50 USD», «14:32», «Відкрити»); two or
    more read **«2 потребують перевірки» · «Відкрити»**, and a tap opens Фінанси scrolled to the pinned rows
    (`drafts-two-unresolved-375.png`). «+2 чеки» counts only uploads that belong to no draft. Without a
    draft the slot shows the plain upload indicator.
  - **Money results queue (R6-02, amended by the owner on R9-24, 2026-11-29).** A **success** (a create or a
    confirmed edit) is a **snackbar** (the next rule), never a queued result. A **failure or an unknown outcome** is
    kept **by its write ID** until it is acknowledged; a later write never replaces, merges or dismisses an earlier
    one. The slot shows the draft by precedence (unknown > failed > in flight > armed); every other hidden write (an
    unresolved result, or an armed / in-flight draft, which is no longer a pinned row, R9-08) is counted by **one
    control «Ще {n}»**, a **sibling** of the active pill, never inside it. **One placement at
    every width (R9-09):** a reserved 72 px slot right of the pill, so the pill keeps one width whether «Ще {n}»
    shows or not, its ✕ and «Відкрити» never move, and the chip never covers another control (`queue-unresolved-375`,
    `queue-unresolved-320`, `upload-pill-saved-queue-375`, `upload-pill-saved-queue-320`; `geometry.mjs` `covered`).
    It never times out, survives scroll, tab changes and further writes, and opens the chooser «Результати
    збереження». Drafts stay pinned rows. The queue lives in memory for the tab; a page kill is the marker's job.
  - **Snackbar (owner on R9-24, 2026-11-29: snackbar best practice), the one rule for every success.** It
    dismisses itself after **4 s**, or **6 s** when it carries an action; the timer **pauses on hover, on keyboard
    focus and while the tab is hidden**, and restarts in full. **One snackbar on screen at a time**, the rest queue
    behind it in order. It floats in its own layer (`position: fixed`) above the tab bar, the dock and the result
    pill, so it **never covers the primary action or the dock and never pushes content** (OD-4). Its action
    («Відкрити», «Скасувати») is **optional and reachable elsewhere**: the saved or updated row is in the list. It
    is a polite live region (`role="status"`). **Nothing that needs a decision is a snackbar**: a failure, an unknown
    outcome, a conflict or a confirmation is a pill, a banner or a dialog (`upload-pill-saved-375`,
    `upload-pill-saved-over-failed-375`, `toast-pill-stack-375`).
  - **Results chooser «Результати збереження» (R7-01, the one rule).** **Content:** one row per unresolved
    write ID (failures and unknown outcomes; a success is a snackbar, R9-24), newest first, the shown pill's included: a
    `txnRow` (the state as its title, the signed amount in the trailing track, the send time) and «Відкрити» as accent text (R12-12) (a
    failed draft's takes the destructive tint). A row has no ✕: a draft is discarded inside the draft. **Container:** phone (< 640) a content-sized modal
    sheet with the grabber, the title and ✕ «Закрити» (`results-chooser-375`); ≥ 640 a **non-modal popover** anchored
    above the pill stack, right edge on the pills' edge, 360 wide, no scrim (`results-chooser-768`). The popover is
    chosen over a wide dialog because the user compares the rows with the pinned rows and the list it leaves visible,
    as the bell's popover does. **Dismissal:** Esc, system Back, an outside press, ✕ «Закрити», a drag down (phone)
    or «Ще {n}» again close it; closing acknowledges nothing. **Focus:** on open, the first row's «Відкрити» (no
    ring on touch); the sheet traps focus, the popover does not (Tab past its last control closes it). On close focus
    returns to «Ще {n}»; when «Ще {n}» is gone, to the draft pill, else the page
    heading. **A row's «Відкрити»** closes the chooser and opens the record
    or the draft (it stays until resolved). `aria-expanded` on «Ще {n}» follows the chooser.
  - **Pinned rows (amended r10, R9-08: §11.1).** Фінанси pins a row for every unresolved draft (failed,
    unknown; armed and in-flight writes live in the pill only), ordered by the slot precedence, each with its state line and one 44 px «Відкрити» in accent text (R12-12)
    (`drafts-two-375.png`: one failed draft pinned, one armed draft in the pill only). A lower state the pill does not show is never
    lost: its row is there. A pinned row is never a primary: its «Відкрити» is accent text (one primary per context, §7.5; R6-19). The 2 px leading bar and the border are `--destructive` for a failed draft and `--warning` for an unknown one. The phone row carries no icon tile, so the state line has the full width beside «Відкрити»; the desktop row keeps its icon. **Desktop pinned row (R4-08):** it keeps the table's column grid: the icon and send time in «Дата», the state and «Відкрити» as accent text (R12-12) text button in «Опис», the type in «Тип», the amount in «Сума», and the fine-pointer «…» in the action slot (its menu: «Відкрити» · «Видалити чернетку»); a click on the row opens the draft too, «…» is the only other way in (`drafts-desktop-1440`). In the «+» chooser menus (`drafts-chooser-768`, `drafts-chooser-1440`) the menu item itself is the control, so «Відкрити» is drawn as a tonal label inside it (accent ink on the yellow tint, `aria-hidden`), never muted text, and discarding is reached inside the opened draft or from the pinned row's «…». **Up to three pinned rows** show, unresolved first by the slot precedence; the block collapses only when it saves a row: from four drafts on, two show and the rest collapse into one row «Ще N чернеток», «Показати» (N ≥ 2), which expands them in place; its label then toggles to «Згорнути», it keeps `aria-expanded`, and it resets to collapsed on a route change (`drafts-two-unresolved-375`; four drafts, collapsed: `drafts-four-collapsed-375`, two rows and «Ще 2 чернетки», «Показати» with `aria-expanded="false"`; the count takes the Lingui plural, «Ще 5 чернеток»). Each row has two lines: the signed amount alone on one line with no wrap («−1 250,50 USD»), then the state line, status · send time · type («Результат невідомий», «14:32», «Витрата»); it is a `txnRow`: the title and the meta wrap with no line limit, the time and the amount never wrap (primitives-v2 §12.0). An armed row has no send time: «Збережеться після завантаження чека», «Витрата».
  - **«+» never blocks.** Armed and in-flight drafts change nothing: «+» opens a new form. With unresolved drafts (failed or unknown), **on Фінанси every «+» opens a new form directly** (the docked button on the phone, the rail «+», the header «Нова транзакція» and `C`): the pinned rows and the pill already show the drafts there, and `C` stays one key on the main money page. On the other pages a money draft **never hides other actions**: the drafts join the existing «+» menus and never replace them. The quick-add sheet (phone) and the rail «+» menu (tablet) keep the role's normal action list; with unresolved drafts a «Чернетки» section sits on top, each draft row is the row anatomy (the state as the title, the amount, the send time and the type) and the **whole row is the menu item that opens the draft**, so it carries no separate «Відкрити» and no count line (R12-02, `drafts-chooser-768`); **any menu shows at most 2 draft rows** (the quick-add sheet, the rail «+» menu and the header compact menu): from 3 drafts, the ≥ 640 menus show the first 2 by the slot precedence and **the phone quick-add sheet shows only the first one (R6-10)**, so the new-action entries stay above the fold at 320 (`primitives-v2/quick-add-drafts-three-375`); in both the «Чернетки» section header keeps its state count («Чернетки», «2 потребують перевірки»; at 320 it wraps, R7-03) and gains a trailing text button «Усі чернетки (N)» (a 44 px hit area; the phone sheet's initial detent holds the header, the draft row and **every** create row fully above the safe area, R7-03, asserted by measure.mjs `reach` on `[data-detent-row]`; at 320 × 568 the menu body scrolls: `shell-v2.md` More sheet «Reachability», the menu fits whole at 320 × 568 (R10-17)), which opens Фінанси scrolled to the pinned rows (`primitives-v2/quick-add-drafts-three-320`), then the normal actions in `role="group"` with a visually hidden label «Дії» (the drafts group is labelled by its «Чернетки» header), «Нова транзакція» among them (`primitives-v2/quick-add-drafts-375` from Статистика and `drafts-chooser-768` from Співбесіди, both with the 4 ADMIN actions); in the rail menu «Нова транзакція», the first normal action, takes the initial focus without a drawn ring: the tablet is touch, and the ring shows only on `:focus-visible` (a keyboard). A page FAB whose action is not money (Користувачі «Новий користувач», Співбесіди «Нова співбесіда», Вакансії «Нова вакансія») never changes and gets no dot. The header «Нова транзакція» and `C`, a money trigger by name, open a compact menu: the «Чернетки» section above, «Нова транзакція» last with the initial focus, so `C` then Enter still creates (`primitives-v2/drafts-chooser-1440` on Статистика). Every menu off the phone is `role="menu"` with the trigger `aria-haspopup="menu"`; ↑ / ↓ move between the items, and Esc closes it and returns focus to the trigger; under `(pointer: coarse)` the key hints («↑ ↓», «Enter») are hidden and a draft's state line is at least 13 px. The docked «Нова транзакція» button on a Фінанси phone and the quick-add «+» on the other tabs keep their button or «+» and gain a red dot (with the count from two); the accessible name says the count: «Нова транзакція, 1 чернетка потребує уваги» on Фінанси, «Створити, 2 чернетки потребують уваги» on the quick-add «+»
    (`upload-pill-failed-375.png`, `listrow-draft-375.png`, `drafts-two-unresolved-375.png`). No draft
    forces a wait or a discard before another expense.
  - **Replacing or removing the receipt disarms**, like any field edit: the frozen payload named the
    old receipt. **A currency change is an edit too** (the **Currency change** row above): it disarms,
    and a switch to USDT never deletes a file silently; the file card stays with the USDT error and
    the user picks «Замінити посиланням» or «Видалити чек». Leaving USDT keeps the explorer link.
  - **The result stays until acknowledged.** A sheet is **never opened automatically** over what the user
    is doing; the pill holds the result. A toast timer **pauses while the page is hidden**.
  - **Generic success toast:** superseded by the Snackbar rule above (one rule, one duration set: 4 s / 6 s; the undo
    toast IS an action snackbar, and its undo window is the same 6 s, R10-05: «Скасувати» never outlives the window).
  - **Empty states, every list (owner 2026-11-29).** All on the first-row slot pattern (§4.2, R9-04), never a
    centred hero; one text per state at every class (`state-*-375`, `state-*-768`, `state-*-1440`):
    (a) **empty**: typed quick actions, only the kinds the role may create (Фінанси: «Додати витрату», «Додати
    дохід», «Переказ»); a role that creates nothing gets one line («Нові транзакції з’являться тут»);
    (g) **filtered or search-empty**: a line naming what is filtered and «Скинути фільтри»; the applied filters stay visible as set chips and the count slot counts the result («0 транзакцій»); in the error state the count slot reads «Кількість недоступна» (R12-09);
    (b) **first run only** (no records ever): a 3-step "how it works", then the quick actions;
    **error**: what failed, that nothing changed on the server, and «Повторити».
  - **No `visibilitychange` disarm:** backgrounding keeps the save armed. A page kill is **reported, not
    hidden** (the boot rules). **Finance data is persisted client-side in two places only:** a marker
    `{ t: <timestamp>, phase: 'armed' | 'sent' | 'failed', amount, currency }` under a random key (D-5: the signed amount
    and the currency, never a payload, a description or a receipt), and the restore copy of an open form kept across a
    session expiry (D-1: the field values and the receipt, for the same user, on this device only). The restore copy is
    deleted on a save, on «Очистити» (only after its named confirm «Очистити відновлене?» · «Очистити» · «Залишити», focus on
    «Залишити», as the dirty-close guard; R6-03, `form-restored-clear-375`), on sign-out (D-2) and after 24 hours.
  - **A marker has one meaning everywhere.** It exists while a save is pending or an unsaved
    draft could be lost by a page kill. It is written as `armed` on arm; it is **written at send for every money
    create** as `sent` (a plain save writes it then; an armed draft switches to it, `t` becoming the
    send time); «Створити ще раз» writes `sent` again with the new send time. A definite failure, and a
    receipt upload that fails on an armed draft, switch it to `failed` (`t` = the failure time). It is
    removed on success, on disarm (an edit, replacing or removing the receipt), on «Є в списку: закрити
    чернетку», on an explicit discard, and when its boot alert is acknowledged. **A `failed` marker lives as long as its draft:** only a
    save, a discard or the acknowledged boot alert removes it; opening, seeing or closing the draft never
    does.
    An unknown outcome keeps it `sent`.
  - **Boot: one dialog per phase, with a count and the earliest time.** The container, the strings of the
    three phases (`armed`, `failed`, `sent`), the buttons and the dismissal are the ONE rule in
    primitives-v2 §12 «Page kill dialog» (`state-page-kill-375`, `page-kill-768`, `page-kill-1440`); this
    section does not restate them. The time is the earliest `t` of that phase; a one-marker text names the signed
    amount (D-5), a several-marker text names the count. `sent` never claims that the app closed and never offers a resubmit; on
    the Фінанси tab it adds «Оновити список» (on another tab «Відкрити Фінанси»). **Either opens the same
    check sheet «Нові записи»** (the user's own rows, newest created first, each «Нова» or «Раніше»), filtered from the earliest `t − 5 хв` with the same server-time test: a row created before `earliest t + offset − 5 s` reads «Раніше», «14:29»; when `t` is not today every boot time carries the date («10.11 о 14:32», «з 10.11 14:27», «Раніше», «10.11 14:29»); the marker holds the signed amount and currency, so a later row of the same signed amount and currency is tagged «Схожа», «та сама сума», never «Збіг» (description, type and project are not stored). **Late-commit guard (app-owned; the one definition).** The app owns the guard from boot, whether the check sheet is open or not, on any tab. It waits for the **latest** send: one background no-store refetch runs at `max(boot, latest sent t + 160 s)` (Cloudflare's 100 s origin timeout plus the in-app 60 s gate; both times come from the device, so skew does not matter). Example: markers at 14:32 and 14:40 and a boot at 14:41 refetch at 14:42:40; a boot the next morning refetches at once. While it waits, an open sheet's hint reads «Сервер міг зберегти транзакцію із запізненням. Список оновиться о 14:35:12» (`check-sheet-boot-375`). The query bound and the alert copy keep the earliest `t`. **Until that refetch succeeds, nothing clears the markers:** the boot alert's button and the sheet's footer button read «Закрити» and keep the markers, like ✕ (`check-sheet-boot-375`, `alert-pagekill-sent-375`). Its 2xx flips both to «Зрозуміло» and the sheet hint to «…створіть її знову», whether the sheet was open or not. «Зрозуміло» acknowledges the alert and removes the `sent` markers, while ✕ still closes the sheet and keeps them, so the boot alert returns on the next boot; the dated list is never scrolled. **Any 2xx no-store refetch at or after the guard time satisfies the guard**, the user's own «Оновити» or «Повторити» included. A failed or offline guard retries once the next time the app comes to the foreground and once on the `online` event (once per event, never a loop); an open sheet still offers «Повторити» through «Не вдалося оновити список», and a 401 raises «Сесія завершилася» instead. A 2xx while the boot alert is closed shows one toast «Список оновлено», «Перевірити», which opens the check sheet. No draft stands
    behind it, so it has no «Шукаємо» line; its exits are ✕ and «Закрити» / «Зрозуміло». With several
    phases present the dialogs open one at a time, `sent` first, then `failed`, then `armed` (§12).

- **Pull-to-refresh** (spec §4.2) is an in-app gesture on the list scroller only: it refetches that
  list's query, **never reloads the page**, and is **off while a sheet is open**. Wave 0 proves on the
  iOS Simulator that a sheet drag at `scrollTop` 0 and a pull on a list never reload the page.
- **Undo** only where a reversible action already exists (an action snackbar with «Скасувати», 6 s: the toast lives exactly as long as the undo window, R10-05).
- **Filters live in the URL.** No saved filter views.
- **Search covers loaded data only** (and Cmd+K navigation / page actions), except where the list API takes a search parameter (§11 Wave 1 AC). No cross-entity server search.
- **Uploads** are in-memory and non-blocking with a global progress indicator. Nothing survives an app
  close. An armed money save lost this way is reported at the next boot (the page-kill rows above).
- **Keyboard (desktop):** Tab order follows reading order; Enter submits; Esc closes; single-key
  shortcuts (including `[` and `?`) can be turned off in the shortcut sheet (stored on the device, SC 2.1.4)
  and never fire inside a text field; the sheet stays reachable on ⌘/ / Ctrl+/ (one rule: shell-v2 «Shortcut
  sheet», R6-07).

---

### 11.1 Council r9 rules (r10, 2026-11-30)

- **Wallet addresses and transaction hashes (owner 2026-11-29; `docs/design/research/2026-11-29-wallet-address-display.md`).**
  Address poisoning copies the first and last characters, so a middle «…» is the attack surface. **Lists and tables
  never show a wallet address.** A **detail** shows the full value in a monospace face, breaking anywhere, in its stored
  case (EIP-55 for ERC-20, Base58 for TRC-20), the network label beside it (TRC-20 / ERC-20) and a copy button whose
  label stacks «Копіювати адресу» / «Скопійовано» (one width). A **money confirm** (a payout and the like) shows the
  person's full **stored** address and its network inside the confirm, never a pasted value. Never «…». One helper,
  `wallet()` in `base.mjs` (`detail-person-375`, `detail-person-panel-1440`). Other long tokens (emails, file names,
  URLs) follow OD-7: in full, wrapping at safe points, through `token()`.
- **Pinned rows hold only unresolved drafts (R9-08).** A failed or unknown draft is a pinned row until it is resolved;
  an armed or in-flight write lives in the pill only, so the list never moves while a write goes armed, in flight,
  saved. A pinned row is a `txnRow` (a short state as its title, «Невідомо» or «Не збережено» (R11-03), the amount in the trailing track, «Відкрити» on line 3 of
  that track), so it shares every track with the list below; on desktop it is built from the table's column list.
- **Focus after a 422 (R9-16).** The first invalid field takes focus (and is scrolled 16 px above the riding bar);
  the error alert is only for a failure with no field to point at (a network error, a conflict). One rule for the
  sheet, the page and the wide panel.
- **Keyboard shortcuts on any layout (R9-22, matches CR-M-2 on PR #1547).** `C` and the `G` chords bind to the
  **physical key** (`KeyboardEvent.code`: `KeyC`, `KeyG` then `KeyF` …), never to `event.key`, so they work on the
  Ukrainian layout; the hint shows the Latin cap. Text inputs never receive them.
- **Batch delete of notifications (R9-23).** Each id settles on its own: the rows the server deleted leave, a row
  that failed comes back in place with its error, and the undo window (6 s) is shared by the batch. At the shared
  deadline the successful ids commit and the failed ones roll back; the snackbar names the count that left
  («Видалено 2 сповіщення») and a separate inline error names the rest. Never a transient alert for a partial
  failure.
- **Charts (R9-19, R9-20).** A tapped or selected point opens the tooltip's own key / value grid (labels left,
  amounts right-aligned, tabular), never a centred or flowed amount. On the tablet the net profit comes first and the
  partner payouts plot sits below it, never two plots competing in one viewport. **Rule-only in this round**: the chart
  frames are redrawn by the Статистика wave.
- **Board move button (R9-18) and pull-to-refresh (R9-32).** Every board card reserves its move-button slot whether it
  is focused or not, so a card never reflows when focus lands on it; «Оновлено щойно» shows inside the pull area, which
  closes without moving the toolbar. **Rule-only in this round**: the board and the PTR frames follow in their waves.
- **One form fixture (R9-30).** Every user-form frame draws the same field set (Ім’я та прізвище, Робочий email,
  Особистий email, Телефон (необов’язково), Роль, Команда). **Rule-only in this round.**

### 11.2 Council r10 rules (r11 prep, 2026-11-30)

- **Spec = frames (R10-01).** Every rule in this file, shell-v2 and primitives-v2 states the r10 behaviour; `mdtext.mjs`
  lints every quoted UI string (also across a line break) and the Strings table, `uitext.mjs` the drawn captions too.
- **The money sheet never moves once open (R10-02, R11-02).** Empty, uploading, done and link are one 60 px receipt
  slot for every currency (USDT's label and helper inside it); the currency trigger is sized to the longest code. A
  receipt state that must grow (a file on USDT, an invalid link, a failed upload) keeps the sheet's top where the
  60 px slot put it and pushes the groups below into the body scroll (`geometry.mjs` `sheet-currency`
  `od-sheet-usd-375` / `form-receipt-usdt-empty-375`; `sheet-receipt-file` `od-sheet-file-375` /
  `form-receipt-usdt-file-375`; `sheet-receipt-usdt` empty / `form-receipt-usdt-375`; `sheet-receipt-done`
  `od-sheet-done-375` / `form-receipt-failed-375`).
- **One banner slot on every class (R10-03):** under the anchored title and toolbar (primitives-v2 §12 Banner stack).
- **The snackbar (R10-04, R10-05).** It has its own width (the pill's and the «Ще {n}» slot's), keeps an amount and its
  code on one line, and on every class the scrollport ends 8 px above the floating stack, so it never covers an action
  (`geometry.mjs` `covered`, with a planted self-test). An action snackbar and its undo window are one number: **6 s**.
- **Rows (R10-06).** The trailing track is the widest amount of the list; a list under 552 px drops the lead tile, so
  typical titles («Оплата від клієнта», «Хмарний хостинг», «Не збережено») fit one line at 320 and 375.
- **Tablet two-pane (R10-07).** Search and filters are sticky at the head of the list pane; both pane scrollports end
  above a 20 px home-indicator strip.
- **Rail labels (R10-08, A1).** A rail label fits one line: «Чекають рішення» shows «Рішення», «Черга зовнішніх
  вакансій» shows «Черга»; the full name is the accessible name and the tooltip (`nav.mjs` `RAIL_LABEL`).
- **Skeleton (R10-10).** It breaks into sections where the loaded list does (3 rows, a header, the rest); the pair
  check compares every row's y through the first break. A status chip is 18 px, the meta line's height.
- **Charts (R10-12).** The selected month is the key / value grid in every class; on the tablet the net-profit plot
  fills the first viewport and the partner plot starts below it.
- **Pull to refresh (R10-13).** «Оновлено щойно» overlays the pull area; the settled toolbar keeps its y
  (`geometry.mjs` `ptr-settled`).
- **Filter chips (R10-14).** The chip group wraps as a group; no chip is cut at the edge.
- **One user-form fixture and message (R10-16):** primitives-v2 §12 Forms; «Введіть email, як name@firma.ua».
- **Message states (R10-20).** Empty, filtered, first run and error keep the section-header slot but draw no
  invented header text.

## 12. Redesign principle (relaxed for v2 — spec §4.5)

v1 said "restyle existing blocks, add nothing". **For the v2 program this is relaxed:** interaction
patterns may change. Allowed: the navigation model, quick-add, sheets, inline edit, the command
palette, progressive disclosure, merged or split views.

**Still forbidden:**

- new business data or new KPIs;
- removing a capability;
- changing business rules or RBAC; API changes only through the Wave 1 ACs listed in §11.

Every screen brief stays capture-grounded: the real screen is captured, its blocks and actions are
listed, and anything the v2 screen shows must trace back to that list.

---

## 13. A11y (WCAG 2.2 AA)

- **Targets:** ≥ 44 × 44 for every coarse-pointer control, by pointer type, not width (HIG; §4);
  ≥ 24 × 24 for a fine pointer (SC 2.5.8). Small icons get an enlarged hit area.
- **Hover never hides a control:** every control that hover or focus reveals at a fine pointer (the board's
  «Змінити етап», a row's trailing delete, a table row's actions) is always visible under
  `(pointer: coarse)`, with a 44 px hit area. Nothing depends on hover alone (primitives-v2 §3, §9).
- **Contrast:** text 4.5:1, large text and UI parts 3:1. Measured values: §7. Do not lower them.
- **Focus:** visible 2 px yellow ring with offset on every interactive element (SC 2.4.11 / 2.4.7);
  focus never hidden under the sticky header, tab bar or a toast (SC 2.4.11).
- **Gestures:** every swipe or drag has a single-pointer alternative (SC 2.5.1 / 2.5.7): swipe actions
  are also in the row's detail page, or, on a row without a pushed detail, a visible «…» button and a
  long-press menu; sheets also close by button and Esc.
- **Names:** icon-only controls have an `aria-label`; tab bar is a `nav` with `aria-current="page"`;
  badges are announced ("3 нових").
- **Live regions, one rule:** progress UI (the receipt ring, the upload pill, the armed fill) is
  `role="progressbar"` with `aria-valuenow`, never a live region. Each surface (a form, the floating
  pill slot) has **one** visually hidden `role="status"` that announces milestones only: started,
  finished, failed (and arm / disarm for the armed save). Toasts are `role="status"`; save errors are
  `role="alert"`.
- **Zoom** is never disabled (`user-scalable` stays on); reflow works at 320 CSS px.
- **Product language:** visible text is `uk` (default) + `en` through Lingui catalogs; no literals.

---

## 14. Anti-patterns (AI-slop guardrails — Mode C)

- Purple gradients, decorative blobs, oversized hero, glass / blur cards, marketing copy on working screens.
- Card in a card; one radius / spacing / shadow everywhere.
- Yellow as a fill of large areas or a background under text.
- A blocking full-screen spinner; a toast that covers the field it is about.
- Colour-only status or sign.
- Raw hex / oklch in code.
- `border-border` as the outline of an input or an outlined button (§7): use `border-input-border`.

---

## 15. Assumptions (A1, Task 0.8)

- `--muted-foreground` 0.58 → 0.64, `--input-border` (0.52) and `--placeholder` (0.6) are new: the
  measured contrast in §7 required them. The Wave 0 coder decides whether shadcn's `border-input`
  points at `--input-border`.
- `--accent` is the "raised" step; no separate `--raised` token is added.
- Tab labels reuse the existing nav strings («Дашборд» for Home). «Ще» and the six group headings are
  new strings (copy-reviewer gate).
- The FAB sits above the tab bar, not inside it. The tablet rail shows every destination that fits by
  height and a modal «Ще» dialog only on overflow (the fit is a height estimate; Wave 0 measures it).
- ADMIN tab 4 is «Адмін» (`/admin` redirects to `/admin/contracts`, the contract editor); «Дашборд»
  moves to «Ще» for ADMIN (council R1).
- Money create errors show inline above the form, not as a floating toast (the toast covered the
  amount field at 375).
- Status-code split (Master ruling, fix round 2, supersedes the round-1 "any 5xx is definite"):
  definite = 4xx + 500 / 503 returned by the app; unknown = 502 / 504 / 524, a drop after send, a client
  timeout. The Wave 1 client tells an app-originated 500 / 503 from a gateway one by the app's error
  envelope (a gateway page has none); without the envelope the response counts as unknown.
- The sidebar collapse shortcut is `[` (single key, so it sits behind the SC 2.1.4 toggle), not ⌘\.
- Owner-approved 2026-11-12 (final rulings): the unknown-outcome draft, «+» never blocks, the check
  sheet, the app-owned boot guard, the 401 state, paged search and the detail pane.
