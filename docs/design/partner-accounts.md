# Design Spec — Partner accounts on the stats page (list, drill-down, MANAGER view, payout warning)

> **Design tier:** 2 (edit of the existing `/stats` page + one new drill-down panel + one banner in the payout flow)
> **design-gate:** degraded — no Claude Design browser round and no fidelity scoring (Master A1, owner 2026-11-14:
> "no UI scoring before redesign v2"). The spec reuses existing shadcn/ui components and `globals.css` tokens only.
> There is **no `design.png`**; Mode B for this PR audits against this spec (all four device classes still apply,
> `design-fidelity-review.md` §Degradation).
> **Status:** coder-ready (PR 9b, web half of manager-role plan PR 9)
> **Inputs:** plan `docs/superpowers/plans/2026-11-27-manager-role-plan.md` § PR 9 (AC 1-7); spec
> `docs/superpowers/specs/2026-11-27-manager-role-design.md` §4.6, §6.1-6.2; `CONTEXT.md` (Partner account,
> Legacy balance); merged API (PR #1607).
> **For the coder:** build with OUR components and tokens listed below. There is no exported HTML; the ASCII
> wireframes are layout intent, not markup. One theme only (dark) — do not check a light theme
> (`design-gate.md`).

---

## 0. API contract this design is bound to (read before building)

Source of truth: `packages/shared/src/schemas/finance/partner-accounts.ts`.

| Fact                                                                                                                                 | Consequence for the UI                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/finance/partner-accounts` (ADMIN) returns `{ accounts[], owners[] }` — the key is **`accounts`**, not `managers`           | One account row per MANAGER (archived included). Each account already carries `drilldown` and `lateLegacyRows` — no per-account fetch to open the panel. |
| `PartnerAccountDto`: `legacy`, `balance` are `number \| null`; `legacyError?`; `negative`; `stale`; `drilldown[]`; `lateLegacyRows?` | `null` is rendered as **Unknown**, never `0`, never "not negative" (§5.4). `lateLegacyRows` is present for an ADMIN viewer only.                         |
| `GET /api/finance/summary` for a MANAGER returns `{ partnerAccount }` (`managerFinanceSummarySchema`)                                | The MANAGER view renders from this one object. `lateLegacyRows` is absent there — the late-rows block is simply not rendered.                            |
| `GET /api/finance/partner-accounts/:userId` (ADMIN any, MANAGER own)                                                                 | Not needed to open the panel. Optional: use it to refresh one account after a payout.                                                                    |
| `ownerHoldingSchema`: `{ userId, displayName, holdingAfterCutoff, stale }`                                                           | Owner block (§3.3). No `negative` flag: an owner's holding is not a debt.                                                                                |
| **No `archived` field exists on `PartnerAccountDto`** (the list includes archived managers on purpose)                               | **Open question Q1** — the "archived de-emphasised" requirement cannot render without it.                                                                |
| All figures are USD, signed, live. Positive = the company owes the manager                                                           | Direction wording in §4.2 is mandatory (a bare signed number is ambiguous).                                                                              |

---

## 1. Direction

- **Purpose.** An admin checks, per manager, what the company owes him or he owes the company, and drills into where
  it comes from. A manager checks his own account on the same page.
- **Audience.** ADMIN (owner, weekly, money decisions: pays a manager, settles a debt) and MANAGER (checks his
  own balance before asking for a payout). Both read figures, not charts.
- **Tone.** `dense / quiet / scannable` — foundation §1. Finance surface: no decoration, numbers carry the page.
- **Memorable detail.** The balance is always shown **as its own equation** — earlier balance + earned − in hand =
  balance — and the three states that must never be confused with a clean zero (negative, approximate rate,
  unknown) each carry an **icon + word**, never colour alone.
- **Constraints.** Tailwind v4 + shadcn/ui, Lingui (`uk` source, `en` pair), WCAG 2.2 AA, 320/768/1024/1440,
  dark theme only, tokens from `globals.css` only (§7).

---

## 2. Where it sits — page structure

### 2.1 ADMIN `/stats` (changed)

Today `CompanyAndPartnersCard` is one sidebar card: section 1 = USDT company account, section 2 = partner balances +
the "Для вирівнювання" (DEBT settlement) block. A six-column list does not fit a one-third-width card, so the card
is **split**:

```
┌ Finance ─────────────────────────────────────────────────────────────┐
│ KPI row 1 (unchanged)                                                  │
│ KPI row 2 (unchanged)                                                  │
│ ┌──────────── FinanceChart (lg:col-span-2) ───────┐ ┌ Company account ┐│
│ │                                                  │ │ USDT (section 1 ││
│ │                                                  │ │ only, unchanged)││
│ └──────────────────────────────────────────────────┘ └─────────────────┘│
│ ┌ Partner accounts  (NEW, full width) ───────────────────────────────┐ │
│ │ table / cards (§3.1)                                                 │ │
│ │ ───────────────────────────────────────────────────────────────── │ │
│ │ Owner — in hand since December 2026 (§3.3)                           │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
Income compliance section (unchanged) · placeholders (unchanged)
```

- `CompanyAndPartnersCard` keeps only its section 1 and is renamed `CompanyAccountCard` (same
  `data-testid="stats-company-account-balance"`); its `Баланси партнерів` section, the `partnerShare` helper and the
  settlement block ("Для вирівнювання" / "Баланси вирівняно") are **deleted**. There is no replacement for the
  "who sends money to whom" block: with a manager model there is no two-way settlement (design §4.6).
- The new section is a sibling `Card` directly under the chart grid, inside the same `Фінанси` section.

### 2.2 MANAGER `/stats` (new for this role)

Today `/stats` is ADMIN-only (`route-access.ts` `{ prefix: '/stats', roles: ['ADMIN'] }` and a bounce-to-`/` effect in
`StatsPage`). The route opens to MANAGER and the page **branches by role** — the MANAGER renders `ManagerStatsView`
only; no company-wide figure, chart, USDT card, compliance section or placeholders is rendered, and their queries do
not fire (§6.2). The nav item stays «Статистика» (same label for both roles; the page heading differs).

```
┌ My partner account ────────────────────────────────────────────┐
│ [Earlier balance] [Earned] [In hand] [Balance + markers]  (KPIs) │
│ ┌ Earned ── by project | by period ───────────────────────────┐ │
│ │ table (§4.3)                                                 │ │
│ └──────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────┘
```

---

## 3. ADMIN: the partner accounts section

### 3.1 The list

`Card` with `CardHeader` (title + info tooltip) and `CardContent`. Title «Партнерські рахунки» / "Partner accounts"
(`h3`, `text-sm font-semibold`, same as the card titles it replaces). One row per account. Columns:

| #   | Column (en)     | Column (uk)       | Align | Content                                                                                                                                                                                          |
| --- | --------------- | ----------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Manager         | Менеджер          | left  | `displayName` as the row's details button (`font-medium`, wraps, never truncated; accessible name «Деталі рахунку {name}») → opens the drill-down (§4); inline markers below it on tablet (§3.2) |
| 2   | Earlier balance | Попередній баланс | right | `PartnerBalanceFigure` of `legacy` (§3.4)                                                                                                                                                        |
| 3   | Earned          | Зароблено         | right | `earned`                                                                                                                                                                                         |
| 4   | In hand         | На руках          | right | `inHand`                                                                                                                                                                                         |
| 5   | Balance         | Баланс            | right | `balance`, `font-semibold`; this column is the only emphasised one                                                                                                                               |
| 6   | Status          | Статус            | left  | markers (§3.2); hidden as a column below `xl` (1280), markers move into a full-width row under the manager row (`aria-describedby` from the name)                                                |

- Revision 2026-12-09 (PR #1608 review round 2, QA-R2-L-1): the separate actions column is gone so the table fits at
  768/1024 without sideways scrolling; the manager's name opens the details on tablet/desktop, the mobile card keeps its
  full-width Details button. Numeric columns are `min-w-[6.5rem]`.
- Order: **active managers first, archived last**; inside each group keep the API order (`displayName` asc).
- No sorting, filtering or pagination (YAGNI: a handful of managers). If `accounts.length > 12` the table body gets
  `max-h-[480px] overflow-y-auto` with a sticky `thead` — the coder may skip this until the count is real.
- Column header tooltips (existing `Tooltip`, `HelpCircle` icon-button, **hint only — never the sole carrier of a fact**):
  Balance → "Earlier balance + earned − in hand. Positive: the company owes the manager. Negative: the manager owes
  the company."
- Section footnote (rendered only when at least one account is `stale`), `text-xs text-muted-foreground`, below the
  table: «≈ Баланс розраховано за приблизним курсом НБУ; сума може трохи змінитися.» / "≈ This balance uses an
  approximate NBU exchange rate; the amount may change slightly."

### 3.2 Markers (negative · stale · unknown · archived)

All markers are `Badge variant="outline"` with a leading 12 px lucide icon (`aria-hidden`) and visible text. Colour
is reinforcement only. Several can co-exist; they wrap.

| Marker (en)      | Marker (uk)          | When                         | Icon (lucide)  | Classes (tokens only)                               |
| ---------------- | -------------------- | ---------------------------- | -------------- | --------------------------------------------------- |
| Owes company     | Борг перед компанією | `negative === true`          | `TrendingDown` | `border-destructive/50 text-destructive`            |
| Approximate rate | Приблизний курс      | `stale === true`             | `Clock`        | `border-yellow-muted bg-yellow-subtle text-primary` |
| Balance unknown  | Баланс невідомий     | `balance === null`           | `HelpCircle`   | `border-input-border text-foreground`               |
| Archived         | В архіві             | account is archived (**Q1**) | `Archive`      | `border-border text-muted-foreground`               |

Rules:

- `Balance unknown` and `Owes company` never appear together (`balance === null` ⇒ `negative` is not rendered, even
  if the DTO says `false`). Unknown is **not** "not negative" — the Owes-company marker is simply absent and the
  Unknown marker takes its place.
- The solid `Badge variant="destructive"` is **not** used: white text on `--destructive` is below 4.5:1 at 12 px.
- Where markers sit: column 6 on `lg`+; under the name on `sm`–`lg`; under the name on mobile cards.
- The `≈` prefix: when `stale`, the **Balance** figure is prefixed `≈ ` (e.g. `≈ $1,204.10`). It marks the derived
  figure only — the DTO has one `stale` flag, so the UI cannot say which input was approximate.

**Archived rows.** Row text in `text-muted-foreground` for the name; the five figures stay `text-foreground` (a
de-emphasis must not drop figures below 4.5:1 — no `opacity-*` on rows). The `Archived` badge sits next to the name.
They keep every marker and the Details button. They are listed after all active managers.

### 3.3 Owner block

Below the table, inside the same `Card`, separated by `border-t border-border` (not a nested card). Heading `h4`,
`text-xs font-medium uppercase tracking-wide text-muted-foreground`:

- Heading: «Власник — на руках з {month}» / "Owner — in hand since {month}", `{month}` = `formatMonthLabel('2026-12', locale)` (the cutoff period; one named constant, not a literal in the string).
- Caption (`text-xs text-muted-foreground`): «Це не партнерський рахунок: гроші, що залишаються в руках власника, показано для довідки.» / "Not a partner account: money the owner holds, shown for reference."
- A `<dl>`: one row per owner — `<dt>` `displayName`, `<dd>` `holdingAfterCutoff` via `PartnerBalanceFigure` (`stale` ⇒ `≈` prefix + «Приблизний курс» marker; **no** "Owes company" marker, an owner's holding is not a debt; a negative value is just signed).
- Rendered only if `owners.length > 0`. Never a Details button (no drill-down for an owner).

### 3.4 `PartnerBalanceFigure` — the one money component (NEW)

Every figure in this feature goes through it, so sign, zero, unknown and `≈` are decided in one place.

```ts
interface PartnerBalanceFigureProps {
  value: number | null // USD; null = unknown
  approximate?: boolean // prefix "≈ "
  unknownLabel?: string // default: «Невідомо» / "Unknown"
  emphasis?: 'normal' | 'strong' // strong: font-semibold, text-sm → text-base on cards
}
```

- Money format: `$` + locale grouping + exactly 2 decimals, via the same `formatNumber(n, activeLocale(), {minimumFractionDigits: 2, maximumFractionDigits: 2})` that `fmtUsd` (`finance/constants.ts`) uses. Do **not** copy the `en-US` hard-coded `toLocaleString` of the old card.
- Negative: `−$1,234.56` with the **U+2212 minus before the `$`** (not a hyphen, not `$-1,234.56`). Positive: no `+`.
- **Zero**: round to 2 decimals first; `−0`, `0` and `|x| < 0.005` all render `$0.00` — never `−$0.00`.
- `null` → the `unknownLabel` text in `text-muted-foreground`, preceded by the `HelpCircle` icon (`aria-hidden`); never a dash alone, never `$0.00`.
- Classes: `tabular-nums whitespace-nowrap`; colour: `text-destructive` when the value is negative **and** the figure is the Balance column (other columns stay `text-foreground`: a negative `in hand` is not a debt signal); the sign glyph is always present, so colour is never the carrier.
- Screen readers read the text as rendered ("minus"-sign glyph is announced by SR as "minus"); no extra `aria-label` needed.

---

## 4. Drill-down

### 4.1 Container

- ADMIN: **`ResponsiveSheet`** (existing) — `side="right"` on tablet/desktop, bottom sheet on mobile with
  `detents={['half', 'full']}`. Title: «Рахунок: {name}» / "Account: {name}" (the accessible name on every class).
  Description: «Усі суми в USD.» / "All amounts in USD." Opened by the row's **Details** button; focus returns to
  that button on close (the sheet handles trap, Escape, swipe-down). State lives in the section (`selectedUserId`),
  so the panel reads the account from the already-loaded list — **no loading state inside the sheet**; if a
  background refetch drops the account (manager removed) the sheet closes.
- MANAGER: the same body, **inline** on the page (§5), not in a sheet.
- Both render one shared component, `PartnerAccountDetail({ account, viewer })` (NEW): `viewer: 'ADMIN' | 'MANAGER'`
  switches wording (§4.2) and whether late rows render.

### 4.2 Body, top to bottom

1. **Header strip** — name + markers (§3.2) + one direction sentence (`text-sm`, always present once `balance` is known):

   | Balance            | en                                                 | uk                       |
   | ------------------ | -------------------------------------------------- | ------------------------ |
   | `> 0` (ADMIN view) | The company owes the manager                       | Компанія винна менеджеру |
   | `< 0` (ADMIN view) | The manager owes the company                       | Менеджер винен компанії  |
   | `> 0` (MANAGER)    | The company owes you                               | Компанія винна вам       |
   | `< 0` (MANAGER)    | You owe the company                                | Ви винні компанії        |
   | `= 0` (rounded)    | Settled                                            | Розрахунок завершено     |
   | `null`             | (no sentence — the Unknown state in §5.4 explains) |                          |

2. **The equation** (`<dl>`, rows aligned on the figure column; the operator glyphs `+`, `−`, `=` are `aria-hidden` text):

   ```
   Earlier balance          $4,120.00
   ├ late entries (ADMIN only, §4.4)
   + Earned                 $2,310.55
   − In hand                $1,500.00
   ─────────────────────────────────
   = Balance           ≈ $4,930.55     [Approximate rate]
   ```

   Labels as §3.1 columns; each `dt` has a one-line hint underneath it in `text-xs text-muted-foreground`:
   - Earlier balance — «Частка менеджера в спільних грошах адмінів до {month}.» / "The manager's share of the admins' shared money up to {month}." (`{month}` = December 2026 label, the cutoff month.)
   - Earned — «Його частка прибутку з проєктів у {month} і пізніше, мінус розрахунки менеджера.» / "His share of project profit from {month} on, minus manager settlements." (Hint is a plain gloss; the coder must not extend it.)
   - In hand — «Гроші, які менеджер отримав і ще не передав або не витратив.» / "Money the manager received and has not yet handed over or spent."

3. **Earned breakdown** — `SegmentedToggle` (existing) with two options, default **By project**: «За проєктами» / "By project" · «За періодами» / "By period". One two-column table under it, `Table` (existing):
   - By project: `projectName` (null → «Без проєкту» / "No project") | `earned`. Rows = Σ of `drilldown[].earned` grouped by `projectId`, sorted by `earned` desc.
   - By period: `formatMonthLabel(periodMonth, locale)` | `earned`. Grouped by `periodMonth`, sorted by period **desc** (newest first).
   - Last row, `font-semibold`, label «Разом» / "Total": **`account.earned`** (the API's authoritative figure — do not recompute it from the rows; the UI does not assert that the rows sum to it).
   - Two columns fit 320 px, so this table does **not** collapse into cards on mobile.
   - Empty (`drilldown.length === 0`): «Зароблених сум ще немає» / "No earnings yet" in the table body (`text-muted-foreground`), the Total row shows `$0.00`.
4. Nothing else. No chart, no export, no edit actions in this PR.

### 4.3 Footer

`ResponsiveSheetClose` button «Закрити» / "Close" (`Button variant="outline"`, ≥ 44 px tall on mobile). No Pay button (see Q2).

### 4.4 Late November-period rows (ADMIN viewer only)

Rendered **inside the equation, directly under the Earlier balance row**, only when `lateLegacyRows?.length > 0`.

- Sub-heading (`text-xs`): «Пізні записи за {month} і раніше ({count})» / "Late entries for {month} and earlier ({count})" with `{month}` = November 2026 label; ICU plural for `{count}` (uk: `one/few/many/other`, en: `one/other`) — Lingui `<Plural>` / `i18n._` per the repo's rule for string props. `{count}` here is the number of distinct transactions: a transfer between the two partners renders two rows (one per holding) but counts as one entry, matching the manager card's note.
- One line of explanation (`text-xs text-muted-foreground`): «Ці записи належать до листопада 2026 або раніше, але внесені з 1 грудня. Вони змінюють попередній баланс.» / "These entries belong to November 2026 or earlier but were booked on or after 1 December. They change the earlier balance."
- A list that follows the width of the block, not the viewport (container query on the block: `Table` when the block is ≥ 24rem wide, otherwise stacked rows, two lines each — the drawer is narrower than the viewport at 768–1024): **Date** (`txDate`) · **Person** (resolve `userId` against `account.userId` and `owners[].userId`; unresolved → «—») · **Type** (existing `TYPE_LABEL_MESSAGES[type]` from `finance/constants.ts`; unknown type → raw `type`) · **Amount** (`amount` + `currency`, original currency, via the existing `fmtAmount`) · **Effect on his in-hand, USD** (`usd`, signed) — header «Вплив, USD» / "Effect, USD".
- Show the first 5 (newest first); more → `Button variant="ghost" size="sm"` «Показати всі ({count})» / "Show all ({count})" (`aria-expanded`). No pagination. This button's `{count}` is the number of rows, so it can be larger than the heading's entry count.
- `usd` is the row's signed effect on **that person's** legacy HOLDING (not on the manager's balance) — hence the "Person" column and the header «Вплив, USD»; do not relabel it "Balance effect".
- MANAGER viewer: `lateLegacyRows` is absent from the API (ADMIN-only), so this block is not rendered; no placeholder.

---

## 5. MANAGER view (`ManagerStatsView`, NEW)

Data: `GET /api/finance/summary` → `managerFinanceSummarySchema` → `partnerAccount`. Nothing company-wide is rendered.

```
h2  [Wallet icon] Мій партнерський рахунок / My partner account       (same h2 style as «Фінанси»)
KPI grid (MANAGER view: grid-cols-1 gap-4 lg:grid-cols-2, revision 2026-12-09 QA-R3-M-2 — four columns cut amounts at 1024/1280) — existing StatCard ×4:
   Попередній баланс · Зароблено · На руках · Баланс
markers row  : direction sentence (§4.2, MANAGER wording) + markers (§3.2)
Card         : «Зароблено» breakdown — the §4.2 item 3 table inside a Card (SegmentedToggle project | period)
```

- KPI values go through the string form of `PartnerBalanceFigure` (the formatter is a pure function
  `formatPartnerAmount(value, {approximate}) → string`, exported next to the component, because `StatCard.value` is a
  string). `StatCard` `color`: Balance `red` when `negative`, otherwise `blue`; the other three `blue`. The `≈` prefix
  goes on the Balance value when `stale`. `hint` text = the equation hints of §4.2.
- Markers are **not** put inside `StatCard` (its API has no slot); they sit in the row under the grid.
- "His projects' rows" = the by-project table (`drilldown`). There are no other project rows on this page.
- **Earlier balance for a manager hired after the cutoff is `$0.00`** (API: `legacy = 0` without `adminUntil`). The card
  is still shown — the equation must read the same for everyone; the hint explains it (A1-3).
- **Unknown earlier balance (MANAGER):** the Earlier-balance and Balance cards show «Невідомо» / "Unknown"; Earned and
  In hand still show their values; under the grid, an `Alert` (default variant, `HelpCircle` icon) carries the
  MANAGER-facing copy: «Ваш попередній баланс тимчасово недоступний. Зверніться до адміністратора.» / "Your earlier
  balance is temporarily unavailable. Contact an administrator." The raw `legacyError` text (about "another partner")
  is **not** shown to a manager — it is meaningless to him.

---

## 6. States

### 6.1 Per-surface states

| State                                                                          | ADMIN section (§3)                                                                                                                                                                                                                                                                                               | MANAGER view (§5)                                                                                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Loading**                                                                    | Real `CardHeader` at once; body = 3 `Skeleton` rows `h-14` (≥ `sm`) / 2 `Skeleton` cards `h-[172px]` (mobile) + owner strip `Skeleton h-12`. Heights are reserved so the page does not shift when data lands (measure on `uk` at 375/768/1440 and tune). No spinner.                                             | 4 KPI `Skeleton`s (heights as the existing KPI grid) + one `Skeleton h-56` for the table card.                              |
| **Empty** (no managers)                                                        | Body: `Users` icon, title «Менеджерів ще немає» / "No managers yet", text «Партнерські рахунки з’являться, коли в команді буде менеджер.» / "Partner accounts appear once the team has a manager." No CTA (creating a manager is another flow). The owner block still renders if `owners.length > 0`.            | n/a — a MANAGER always has an account.                                                                                      |
| **Error**                                                                      | `Alert variant="destructive"` + `AlertTriangle`: «Не вдалося завантажити партнерські рахунки» / "Couldn't load partner accounts" + `Button variant="outline" size="sm"` «Спробувати ще раз» / "Try again" (`refetch`). One query, one error state for table and owner block. Other page sections are unaffected. | `Alert variant="destructive"`: «Не вдалося завантажити ваш рахунок» / "Couldn't load your account" + the same retry button. |
| **Unknown earlier balance** (`legacyError` set; `legacy` and `balance` `null`) | §6.2.                                                                                                                                                                                                                                                                                                            | §5, last bullet.                                                                                                            |
| **Overflow**                                                                   | Long names wrap (no truncation); amounts keep `whitespace-nowrap`; numeric columns `min-w-[6.5rem]`; the `Table` wrapper's `overflow-auto` is only a last-resort net — the design target is **no** horizontal scroll at any width.                                                                               | Same.                                                                                                                       |

### 6.2 Unknown earlier balance — the rule that must not regress

`legacy === null` (⇒ `balance === null`, `legacyError` set):

1. The **Earlier balance** and **Balance** cells render `PartnerBalanceFigure value={null}` → «Невідомо» / "Unknown"
   with the `HelpCircle` icon. Never `$0.00`, never an empty cell, never a bare dash.
2. The status shows the **Balance unknown** marker; the **Owes company** marker is absent, and no "Settled" / "OK"
   state exists anywhere for this row.
3. **Earned** and **In hand** still show their numbers (they are valid).
4. ADMIN table: directly under the row, a full-width `<tr><td colSpan={6}>` message row (mobile card: a paragraph
   inside the card): `HelpCircle` icon + the API error text + «Баланс не показується, доки це не виправлено.» / "The
   balance is not shown until this is fixed." The error text is the **existing catalog message** for
   `PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS`, rendered through the same API-error translator other screens use — the
   coder does not retype it. For reference: uk «Неможливо обчислити попередній баланс: має бути рівно один інший
   партнер» / en "Can't compute the earlier balance: there must be exactly one other partner". The name `th` gets
   `aria-describedby` pointing at the message cell's `id`.
5. If `legacy === null` but `legacyError` is absent (defensive): «Попередній баланс недоступний.» / "The earlier
   balance is unavailable."
6. Drill-down panel: the equation shows Unknown on the Earlier-balance and Balance lines and the same message under the
   header strip; the earned breakdown still renders.
7. The payout warning (§7) fires for this state too.

### 6.3 Data wiring (design-level; the coder owns the code)

- ADMIN: one `useQuery(['finance','partner-accounts'])`, **separate** from the page-level `finance-summary`
  `pending` skeleton — the partner section has its own loading/error, and the KPIs/chart do not wait for it.
- MANAGER: the page-level query returns the MANAGER-shaped summary; every ADMIN-only query on the page
  (`company-account`, income compliance) is `enabled` for ADMIN only, so a MANAGER triggers no 403.
- Roles other than ADMIN/MANAGER keep today's bounce to `/`; `route-access.ts` gains `MANAGER` for `/stats`; the nav
  item shows for MANAGER. After a manager payout is recorded, invalidate `['finance','partner-accounts']` and
  `['finance-summary']`.
- `adminBalances` and `partnerShare` have no consumer after this change; remove them from the page and its tests
  (`stats.test.tsx`, the `partnerShare` re-export) instead of leaving dead code.

---

## 7. Payout warning (a warning, never a block)

**Trigger.** The receiver's partner account (an ADMIN recording a manager payout) is `negative`, `stale`, or has
`balance === null`. Data comes from the cached `['finance','partner-accounts']` query (fetched if absent) — no new endpoint.

**Component.** `PartnerBalanceWarning` (NEW) — `Alert` (default variant) with `role="status"` (overrides the
component's built-in `role="alert"`, because the content changes when the receiver changes), `AlertTriangle` icon
(`text-primary`), classes `border-yellow-muted bg-yellow-subtle text-foreground`,
`data-testid="manager-payout-balance-warning"`. It mirrors the existing `pay-salary-amount-warning` pattern in
`PaySalaryDialog` (inline, above the submit, **the submit button stays enabled**) but uses tokens instead of `amber-*`.

**Placement.** In the transaction form, after the receiver + amount/currency fields and before the receipt field. One
banner; several reasons are separate paragraphs inside it.

| Reason (en)                                                                                                          | Reason (uk)                                                                                             |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| {name}'s balance is negative ({amount}): the manager owes the company. The payout is not blocked — check the amount. | Баланс {name} від’ємний ({amount}): менеджер винен компанії. Виплату не заблоковано — перевірте суму.   |
| {name}'s balance uses an approximate NBU rate. The payout is not blocked — the amount may change slightly.           | Баланс {name} розраховано за приблизним курсом НБУ. Виплату не заблоковано — сума може трохи змінитися. |
| {name}'s balance is unknown — the earlier balance could not be calculated. The payout is not blocked.                | Баланс {name} невідомий — попередній баланс не вдалося розрахувати. Виплату не заблоковано.             |
| Couldn't check {name}'s balance. The payout is not blocked.                                                          | Не вдалося перевірити баланс {name}. Виплату не заблоковано.                                            |

- `{amount}` = `formatPartnerAmount(balance)`.
- **No positive "all clear" message exists.** A healthy balance shows nothing; while the account is loading nothing
  shows; a failed load shows the fourth line — an unchecked balance is never presented as a clean one.
- **Where the form is.** The web app has no form that records `MANAGER_PAYOUT` today (the type exists only as a label
  in `finance/constants.ts`; `CreateTransactionDialog` offers `ADMIN_INCOME · EXPENSE · SALARY · ADMIN_TRANSFER ·
DIVIDEND`). See **Q2**.

---

## 8. Token map (only `apps/web/app/styles/globals.css` tokens)

No new token. No raw hex. No `amber-*` / `emerald-*` / `red-*` / `violet-*` / `sky-*` palette classes in new code (the
old card used them; they are deleted with it). `StatCard`'s own `color` variants are existing code and stay.

| Use                                        | Token / class                                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Card surfaces                              | `bg-card`, `border-border`, `text-card-foreground` (the `Card` defaults)                                                                      |
| Figures, names                             | `text-foreground`                                                                                                                             |
| Captions, hints, archived name, units      | `text-muted-foreground` (≈ 5:1 on `--card`)                                                                                                   |
| Negative balance figure and marker         | `text-destructive`, `border-destructive/50`                                                                                                   |
| Approximate-rate marker, warning banner    | `bg-yellow-subtle`, `border-yellow-muted`, icon `text-primary`                                                                                |
| Unknown marker                             | `border-input-border`, `text-foreground`                                                                                                      |
| Row separators, section divider            | `border-border` (the `Table` defaults)                                                                                                        |
| Hover on interactive rows / Details button | `hover:bg-accent/50`                                                                                                                          |
| Focus ring                                 | `focus-visible:ring-ring` (component defaults)                                                                                                |
| Radius                                     | `rounded-md` (badges, buttons), `rounded-xl` (Card, skeletons) — as today                                                                     |
| Type                                       | Inter (`font-sans`); section title `text-sm font-semibold`; figures `text-sm tabular-nums`; captions/hints `text-xs`; nothing below `text-xs` |
| Motion                                     | none new (sheet slide and skeleton pulse are existing components'; both honour reduced motion)                                                |

Contrast figures above are estimates from the oklch values; the coder verifies the three marker colour pairs with
computed styles in Playwright (§10).

---

## 9. Components

**Existing — reuse as-is:** `Card/CardHeader/CardTitle/CardContent`, `Table` family (`table.tsx`), `Badge` (`outline`),
`Button` (`outline`, `ghost`, `sm`), `ResponsiveSheet` + `ResponsiveSheetClose`, `SegmentedToggle`, `Skeleton`,
`Alert/AlertDescription`, `Tooltip`, `StatCard` (stats), `ByDevice` / `useDeviceClass` (table ↔ cards), lucide icons
(`TrendingDown`, `Clock`, `HelpCircle`, `Archive`, `AlertTriangle`, `Users`, `Wallet`), `formatMonthLabel`, `fmtAmount`
and `TYPE_LABEL_MESSAGES` (`finance/constants.ts`).

**NEW** (all under `apps/web/app/routes/_authenticated/stats/components/partner-accounts/`):

| Component                                      | Why no existing one fits                                           | API sketch                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `PartnerAccountsSection`                       | the list + owner block + its states; one query                     | `()` — owns the query and `selectedUserId`; renders `ByDevice(mobile: cards, desktop: table)` |
| `PartnerAccountRow` / `PartnerAccountCard`     | the same account in two layouts                                    | `{ account, archived, onOpen }` (internal)                                                    |
| `PartnerBalanceFigure` + `formatPartnerAmount` | one place for sign / zero / unknown / `≈` (§3.4)                   | `{ value: number \| null, approximate?, unknownLabel?, emphasis? }`                           |
| `PartnerAccountMarkers`                        | the four markers + the null-balance exclusivity rule (§3.2)        | `{ account, archived? }`                                                                      |
| `PartnerAccountDetail`                         | the equation + breakdown, shared by the sheet and the MANAGER page | `{ account, viewer: 'ADMIN' \| 'MANAGER', people? }` (`people` = id→name map for late rows)   |
| `LateLegacyRows`                               | the late-entries list under the earlier balance (§4.4)             | `{ rows, people }`                                                                            |
| `OwnerHoldings`                                | the owner `<dl>` (§3.3)                                            | `{ owners }`                                                                                  |
| `ManagerStatsView`                             | the MANAGER page body (§5)                                         | `{ account }`                                                                                 |
| `PartnerBalanceWarning`                        | the payout banner (§7)                                             | `{ account: PartnerAccountDto \| 'error' \| undefined, name }`                                |

Pure helpers (unit-testable): `formatPartnerAmount`, `groupDrilldown(rows, 'project' \| 'period')`,
`partnerStatus(account) → { negative, stale, unknown }` (applies the §3.2 exclusivity rule).

---

## 10. Accessibility (WCAG 2.2 AA)

- **Table semantics (≥ `sm`):** a real `<table>` with a visually hidden `<caption>` («Партнерські рахунки» / "Partner
  accounts"), `<th scope="col">` headers, the manager name in `<th scope="row">`, numeric cells right-aligned. The
  message row (§6.2) is an ordinary `<tr><td colSpan>`; no `role` overrides.
- **Mobile cards:** a `<ul>` of `<li>`; the figures are a `<dl>` (`dt` label / `dd` value) — the same label↔value
  pairing a screen reader gets from the table. The card heading is the manager name (`h4`).
- **Not colour-only (SC 1.4.1):** negative = `−` glyph + «Борг перед компанією» badge with icon + the direction sentence in the
  panel; stale = `≈` + «Приблизний курс» badge; unknown = the word «Невідомо» + icon. Colour only reinforces.
- **Contrast (SC 1.4.3 / 1.4.11):** token pairs in §8 are intended ≥ 4.5:1 on `--card`; badges are outline variants
  with token text. The solid destructive `Badge` is deliberately avoided (white on `--destructive` is about 3.9:1 at
  12 px). Verify computed colours in Playwright before sign-off.
- **Target size (SC 2.5.8):** the Details button is ≥ 36 px tall on tablet/desktop (≥ 24 required) and **≥ 44 px on
  mobile** (`min-h-11`, full width in the card). The «Показати всі» toggle and the tooltip trigger are ≥ 24 × 24 px.
- **Keyboard / focus (SC 2.4.7, 2.4.11, 2.1.2):** Details → sheet (focus moves in and is trapped, `Escape` closes, focus
  returns to the Details button). Tab order in the sheet: toggle → breakdown → late-rows toggle → Close.
  `SegmentedToggle` must keep one tab stop with arrow-key movement — check its existing roles and do not wrap it in a
  second group role.
- **Tooltips are hints only:** every fact a tooltip states is also visible text (footnote, hint under the label). The
  `HelpCircle` trigger is a `button` with `aria-label` («Пояснення: {column}» / "Explain: {column}").
- **Live updates:** the payout banner is `role="status"` (polite); the list does not announce refetches. The Retry
  button has a visible label.
- **Reduced motion:** no new motion.

---

## 11. Responsive (hard gate — all four classes; breakpoints are the repo's `useDeviceClass`: mobile < 40rem, tablet 40–64rem, desktop ≥ 64rem)

| Width            | Partner accounts section                                                                                                                                                                                                                                                                                                             | Drill-down                                                                                                                              | MANAGER view                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **320** (mobile) | **Cards**, not a table. Per account: line 1 = name (wraps) + Balance (right, strong); line 2 = markers (wrap); then a `dl` of Earlier / Earned / In hand as `justify-between` rows; full-width **Details** button (`min-h-11`). The unknown message paragraph sits inside the card. Owner block: stacked `dl`. No horizontal scroll. | Bottom sheet, detents `half` → `full`; equation rows `justify-between`; the 2-column breakdown fits; late rows as 2-line stacked items. | KPI grid 2 columns (as the existing KPI grids); table card full width. |
| **375**          | Same as 320.                                                                                                                                                                                                                                                                                                                         | Same.                                                                                                                                   | Same.                                                                  |
| **768** (tablet) | **Table**, columns 1–5 (name = details button); markers move under the name (Status column hidden). Names wrap; numeric columns `min-w-[6.5rem]`.                                                                                                                                                                                    | Right `Sheet` via `ResponsiveSheet` (`side="right"`).                                                                                   | KPI grid 2 columns; table card full width.                             |
| **1024**         | Table, columns 1–5; markers in a row under the name as at 768 (Status column from 1280, revision 2026-12-09 SO-R3-3). The chart + company-card grid above is `lg:grid-cols-3` as today; this section spans the full width under it.                                                                                                  | Right sheet.                                                                                                                            | KPI grid 4 columns.                                                    |
| **1440**         | As 1024; the Card is full width like the other stats cards (dashboard exception to the `max-w` cap: a financial table reads better full-width, the name column absorbs the extra space).                                                                                                                                             | Right sheet.                                                                                                                            | As 1024.                                                               |

Before "done" the coder runs 320/375/768/1024/1280/1440/1920: `document.scrollWidth <= clientWidth`, Details targets
≥ 44 px on mobile, the sheet opens and closes by keyboard.

---

## 12. Strings (every visible string; `uk` is the Lingui source, `en` its pair)

Wrap all in Lingui macros (`<Trans>`, `` t`…` ``; string props needing plurals use `i18n._` + ICU). No literal text in
`apps/web`. Amounts, names and months are parameters, never concatenated.

| #     | uk (source)                                                                                                                    | en                                                                                                                                  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Партнерські рахунки                                                                                                            | Partner accounts                                                                                                                    |
| 2     | Рахунок кожного менеджера з компанією: попередній баланс + зароблено − на руках. Додатне значення — компанія винна менеджеру.  | Each manager's account with the company: earlier balance + earned − in hand. A positive balance means the company owes the manager. |
| 3     | Менеджер                                                                                                                       | Manager                                                                                                                             |
| 4     | Попередній баланс                                                                                                              | Earlier balance                                                                                                                     |
| 5     | Зароблено                                                                                                                      | Earned                                                                                                                              |
| 6     | На руках                                                                                                                       | In hand                                                                                                                             |
| 7     | Баланс                                                                                                                         | Balance                                                                                                                             |
| 8     | Статус                                                                                                                         | Status                                                                                                                              |
| 9     | Дії                                                                                                                            | Actions                                                                                                                             |
| 10    | Деталі                                                                                                                         | Details                                                                                                                             |
| 11    | Деталі рахунку {name}                                                                                                          | Account details for {name}                                                                                                          |
| 12    | Борг перед компанією                                                                                                           | Owes company                                                                                                                        |
| 13    | Приблизний курс                                                                                                                | Approximate rate                                                                                                                    |
| 14    | Баланс невідомий                                                                                                               | Balance unknown                                                                                                                     |
| 15    | В архіві                                                                                                                       | Archived                                                                                                                            |
| 16    | Невідомо                                                                                                                       | Unknown                                                                                                                             |
| 17    | ≈ Баланс розраховано за приблизним курсом НБУ; сума може трохи змінитися.                                                      | ≈ This balance uses an approximate NBU exchange rate; the amount may change slightly.                                               |
| 18    | Баланс = попередній баланс + зароблено − на руках. Додатний: компанія винна менеджеру. Від’ємний: менеджер винен компанії.     | Balance = earlier balance + earned − in hand. Positive: the company owes the manager. Negative: the manager owes the company.       |
| 19    | Пояснення: {column}                                                                                                            | Explain: {column}                                                                                                                   |
| 20    | Власник — на руках з {month}                                                                                                   | Owner — in hand since {month}                                                                                                       |
| 21    | Це не партнерський рахунок: гроші, що залишаються в руках власника, показано для довідки.                                      | Not a partner account: money the owner holds, shown for reference.                                                                  |
| 22    | Рахунок: {name}                                                                                                                | Account: {name}                                                                                                                     |
| 23    | Усі суми в USD.                                                                                                                | All amounts in USD.                                                                                                                 |
| 24    | Компанія винна менеджеру                                                                                                       | The company owes the manager                                                                                                        |
| 25    | Менеджер винен компанії                                                                                                        | The manager owes the company                                                                                                        |
| 26    | Компанія винна вам                                                                                                             | The company owes you                                                                                                                |
| 27    | Ви винні компанії                                                                                                              | You owe the company                                                                                                                 |
| 28    | Розрахунок завершено                                                                                                           | Settled                                                                                                                             |
| 29    | Частка менеджера в спільних грошах адмінів до {month}.                                                                         | The manager's share of the admins' shared money up to {month}.                                                                      |
| 30    | Його частка прибутку з проєктів від {month}, мінус розрахунки менеджера.                                                       | His share of project profit from {month} on, minus manager settlements.                                                             |
| 31    | Гроші, які менеджер отримав і ще не передав або не витратив.                                                                   | Money the manager received and has not yet handed over or spent.                                                                    |
| 32    | За проєктами                                                                                                                   | By project                                                                                                                          |
| 33    | За періодами                                                                                                                   | By period                                                                                                                           |
| 34    | Без проєкту                                                                                                                    | No project                                                                                                                          |
| 35    | Разом                                                                                                                          | Total                                                                                                                               |
| 36    | Зароблених сум ще немає                                                                                                        | No earnings yet                                                                                                                     |
| 37    | Пізні записи за {month} і раніше ({count}) — `{count, plural, one {# запис} few {# записи} many {# записів} other {# запису}}` | Late entries for {month} and earlier ({count}) — `{count, plural, one {# entry} other {# entries}}`                                 |
| 38    | Ці записи належать до листопада 2026 або раніше, але внесені з 1 грудня. Вони змінюють попередній баланс.                      | These entries belong to November 2026 or earlier but were booked on or after 1 December. They change the earlier balance.           |
| 39    | Дата · Особа · Тип · Сума · Вплив, USD                                                                                         | Date · Person · Type · Amount · Effect, USD                                                                                         |
| 40    | Показати всі ({count})                                                                                                         | Show all ({count})                                                                                                                  |
| 41    | Закрити                                                                                                                        | Close                                                                                                                               |
| 42    | Мій партнерський рахунок                                                                                                       | My partner account                                                                                                                  |
| 43    | Ваш попередній баланс тимчасово недоступний. Зверніться до адміністратора.                                                     | Your earlier balance is temporarily unavailable. Contact an administrator.                                                          |
| 44    | Менеджерів ще немає                                                                                                            | No managers yet                                                                                                                     |
| 45    | Партнерські рахунки з’являться, коли в команді буде менеджер.                                                                  | Partner accounts appear once the team has a manager.                                                                                |
| 46    | Не вдалося завантажити партнерські рахунки                                                                                     | Couldn't load partner accounts                                                                                                      |
| 47    | Не вдалося завантажити ваш рахунок                                                                                             | Couldn't load your account                                                                                                          |
| 48    | Спробувати ще раз                                                                                                              | Try again                                                                                                                           |
| 49    | Баланс не показується, доки це не виправлено.                                                                                  | The balance is not shown until this is fixed.                                                                                       |
| 50    | Попередній баланс недоступний.                                                                                                 | The earlier balance is unavailable.                                                                                                 |
| 51    | _(existing API-error catalog text, not retyped)_ Неможливо обчислити попередній баланс: має бути рівно один інший партнер      | Can't compute the earlier balance: there must be exactly one other partner                                                          |
| 52–55 | the four payout-warning lines of §7 (both languages in the §7 table)                                                           | (same)                                                                                                                              |

`{month}` is built from named constants through `formatMonthLabel`: the cutoff period `2026-12` (#20, #29, #30) and
`2026-11` (#37, #38), so moving the cutoff is one edit. Note for copy-reviewer: «попередній баланс» / "earlier
balance" is the product term (`CONTEXT.md`); «старий баланс», "legacy" and «баланс менеджера» are on the `_Avoid_` list.

---

## 13. `data-testid` (stable hooks for AutoTest)

`stats-partner-accounts` (section) · `partner-accounts-skeleton` · `partner-accounts-empty` · `partner-accounts-error` ·
`partner-account-row-{userId}` · `partner-account-balance-{userId}` · `partner-account-negative-{userId}` ·
`partner-account-stale-{userId}` · `partner-account-unknown-{userId}` · `partner-account-archived-{userId}` ·
`partner-account-legacy-error-{userId}` · `partner-account-details-{userId}` · `partner-account-sheet` ·
`partner-account-late-rows` · `partner-account-late-rows-list` · `partner-account-late-rows-table` · `stats-owner-holdings` · `owner-holding-{userId}` · `stats-page-manager` ·
`manager-partner-balance` · `manager-payout-balance-warning`. The old `stats-partner-balances` is removed; its tests move
to these.

---

## 14. Assumptions recorded (A1 — Master/coder carry these into the PR body "Assumptions")

1. The company USDT card stays in the chart grid; the new section is full width below it (a six-column table cannot live in a one-third card).
2. Archived rows keep full-contrast figures; de-emphasis is the muted name + `Archived` badge + sort-last (no opacity).
3. The Earlier-balance term is always shown, `$0.00` for a manager hired after the cutoff, so the equation reads the same for everyone.
4. A MANAGER does not see late legacy rows (the merged API returns them to ADMIN only); the figure is shown without them.
5. The breakdown total shows `account.earned` and is not reconciled against the sum of the rows in the UI.
6. No "pay" action inside the drill-down; no sorting, filtering, pagination or export.
7. The nav label «Статистика» is the same for ADMIN and MANAGER.

---

## 15. Open questions (decision brief)

```
🟠 Decisions from you — 2 pcs · manager-role plan PR 9b · docs/design/partner-accounts.md
Everything else in the spec is finished and waits only on these two.

❓ 1 — Archived managers: add a flag to the partner-account data?
   The list includes archived managers on purpose, but `PartnerAccountDto` has no `archived` field, so the web
   cannot grey them out or sort them last. Adding `archived: boolean` is an additive change in `packages/shared`
   (coder zone; finance critical path, so security-reviewer applies).
➡️ I recommend: add `archived: boolean` (from the user's archive timestamp being set) in the PR 9b patch — one field, no migration.
🔓 Reversible · ⏱ silence until Master dispatches the coder → I take the recommendation, record it in "Assumptions",
   rollback = drop the field and the badge/sort. Without it the list ships without de-emphasis.

❓ 2 — Which form records a manager payout, so the payout warning has somewhere to live?
   The API has `POST /api/transactions/manager-payout`, but the web has no form for it: `CreateTransactionDialog` offers
   admin income, expense, salary, admin transfer and dividend only. Plan AC 7 needs "a payout against a stale balance
   shows a warning" and an E2E for it.
➡️ I recommend: add `MANAGER_PAYOUT` («Виплата менеджеру» / "Manager payout") to the ADMIN type list of
   `CreateTransactionDialog` (receiver = a MANAGER select, amount + currency, receipt as today) and mount
   `PartnerBalanceWarning` between amount and receipt (§7). No new entry point in the partner-accounts panel.
🔓 Reversible · ⏱ silence until Master dispatches the coder → I take the recommendation, record it in "Assumptions",
   rollback = remove the type option. If the owner prefers another entry point (e.g. a Pay button in the drill-down
   footer), only the placement changes — the banner component and copy stay.
```

---

## 16. Reference assets

None: no `design.png` (tier-2, degraded gate — see the header). Mode B compares live localhost on all four device
classes against this spec; the wireframes in §2 and the state tables in §6 are the reference.
