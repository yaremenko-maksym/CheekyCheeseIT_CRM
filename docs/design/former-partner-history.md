# Former partner history — conformance spec

design-gate: Tier 2 conformance. This is an edit to existing screens: no Claude Design round and no
`design.png`. The Mode B fidelity reference is this file, `docs/design/partner-accounts.md` and
`docs/design/foundation.md`. Theme: dark only. Breakpoints: 320 / 768 / 1024 / 1440, mobile-first.
Motion: none (static content, no new transitions).

**Token-map:** `bg-card`, `border-border`, `text-foreground`, `text-muted-foreground`, `bg-muted`,
`text-destructive` (through `PartnerBalanceFigure emphasis="strong"`). No raw hex and no new tokens.
**Components:** existing `Card` / `CardHeader` / `CardContent` (the StatCard shell),
`PartnerBalanceFigure`, `DirectionSentence`, `StaleBadge`, plus the pill classes of `DeletedBadge`.
There are two new local components: `LegacyBreakdownCard` (in `partner-accounts/`) and
`AdminPeriodBadge` (in `TransactionRow.tsx`, next to `DeletedBadge`).

## 1. `LegacyBreakdownCard` (MANAGER `/stats`)

**Where:** `ManagerStatsView.tsx`, in the loaded branch only. Place it after the direction-sentence
row and the unknown-balance `Alert`. Wrap it in the same `grid grid-cols-1 gap-4 lg:grid-cols-2` as
the balance card, so at `lg+` it sits in column 1 under the balance card, at the same width.

**Data (as given in the brief):**
`legacy: { usd: number; stale: boolean } | null`
`legacyBreakdown: { ownerHoldingUsd: number; partnerHoldingUsd: number; lateRowCount: number } | null`

Today `PartnerAccountDto.legacy` is `number | null`, and `stale` belongs to the whole account
(`packages/shared/src/schemas/finance/partner-accounts.ts`). The backend leaf decides where the new
fields live. The card reads exactly these two fields and never recomputes the figure.

**Shell:** `Card` with `CardHeader` (title `h3`: `text-sm font-medium text-muted-foreground`, plus the
lucide icon `History`, `h-4 w-4`, `aria-hidden`) and `CardContent`. The body is a `<dl>` with
`divide-y divide-border`. Each row is `flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2`.
The `dt` is `text-sm text-muted-foreground`, and the `dd` holds the figure.
(`EquationRow` in `PartnerAccountDetail` is private and carries an operator column, so it does not fit.)

Labels use the glossary words: «на руках» (`OwnerHoldings`) and «Попередній баланс» (`CONTEXT.md`).

| Row | Label uk / en                                                                    | Value                                                                                            |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1   | `Власник — на руках` / `Owner — on hand`                                         | `PartnerBalanceFigure value={ownerHoldingUsd}`                                                   |
| 2   | `Ви — на руках` / `You — on hand`                                                | `PartnerBalanceFigure value={partnerHoldingUsd}`                                                 |
| 3   | `Попередній баланс (половина різниці)` / `Earlier balance (half the difference)` | `PartnerBalanceFigure value={legacy?.usd ?? null} approximate={legacy?.stale} emphasis="strong"` |

**Direction wording**, under row 3: reuse
`<DirectionSentence account={{ ...partnerAccount, legacy: legacy.usd, legacyError: undefined, balance: legacy.usd, stale: legacy.stale }} viewer="MANAGER" />`.
It renders a plain `<p>` with no id or test id, so a second instance is safe. It produces no new copy:
«Ви винні CheekyCheeseIT {amount}», «CheekyCheeseIT винна вам {amount}» or «Розраховано».
When `legacy.stale` is true, add `StaleBadge testId="manager-legacy-stale"` next to it.

**Title:** uk `Попередній період (по 30.11)`, en `Earlier period (to 30 Nov)` (final copy after copy review). The dates are literal
because the cutoff is fixed history. They must match `LEGACY_LAST_MONTH` and `PARTNER_CUTOFF_MONTH`.

**Late-row note.** Render it only when `lateRowCount > 0`. Place it below the `<dl>` with
`mt-2 text-xs text-muted-foreground`. Write it as a module-level `msg` plural, like `LateLegacyRows`
(the `plural()` macro breaks under Stryker):

- uk: `{count, plural, one {Враховано # запис, внесений з 1 грудня} few {Враховано # записи, внесені з 1 грудня} many {Враховано # записів, внесених з 1 грудня} other {Враховано # запису, внесеного з 1 грудня}}`
- en: `{count, plural, one {Includes # entry booked on or after 1 December} other {Includes # entries booked on or after 1 December}}`
- `count` is the number of distinct transactions: a late transfer between the owner and the former
  partner is one entry, though it moves both holdings.

**States**

| State          | Condition                                      | Render                                                                                                                                                                   |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Normal         | both fields are not null                       | three rows, the direction wording, and the note if any                                                                                                                   |
| Hidden         | `legacyBreakdown === null`                     | nothing: no placeholder and no empty card                                                                                                                                |
| Loading        | query pending                                  | nothing; the existing balance skeleton is unchanged                                                                                                                      |
| Error          | query error or no account                      | nothing; the existing destructive `Alert` with retry covers the page                                                                                                     |
| Unknown legacy | `legacyBreakdown` is set and `legacy === null` | Rows 1–2 as normal. Row 3 shows `PartnerBalanceFigure value={null}` (the existing «Невідомо» + `HelpCircle`). No direction wording. The note shows if `lateRowCount > 0` |
| Stale          | `legacy.stale`                                 | row 3 shows the `≈` prefix, with `StaleBadge` next to the wording                                                                                                        |

Test ids: `manager-legacy-breakdown`, `manager-legacy-owner-holding`, `manager-legacy-partner-holding`,
`manager-legacy-figure`, `manager-legacy-late-note`. The card has no interactive element. The `h3`
sits under the page `h2`, and contrast comes from existing token pairs (AA).

## 2. "ADMIN period" badge + read-only rows

Condition: `tx.adminPeriod === true`.

- **`AdminPeriodBadge`:** the `DeletedBadge` pill classes
  (`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap`)
  with neutral tokens `border-border bg-muted text-muted-foreground`. It is not a status, so it gets
  no status colour. Copy (final, after copy review): uk `Попередній період`, en `Earlier period`. Test id: `tx-admin-period-badge`.
- **List row (`TransactionRow.tsx`):** put the badge in the status cell's
  `flex flex-wrap items-center gap-1`, after `StatusBadge`. The row renders **no** buttons in the
  actions cell: no edit, approve, payout, restore or attach-receipt. Keep the `<td>` for column
  alignment. A row click still opens the detail dialog (read-only viewing). The participant cell
  uses the ADMIN sender → receiver layout on these rows, also for a MANAGER viewer, so transfer
  direction and expense rows read as they did in the ADMIN period.
- **Detail dialog (`TransactionDetailDialog.tsx`):** put the same badge in `DialogTitle`, after the
  type pill. The footer keeps only `Закрити`. Hide attach/replace receipt and `Виплатити`.
- Hiding these buttons only changes the screen. The API must reject edits to these rows itself.

## 3. `ADMIN_TRANSFER` label

Change `TYPE_LABEL_MESSAGES.ADMIN_TRANSFER` in `finance/constants.ts`. Final copy after copy review:
uk `Переказ`, en `Transfer`. The type
pill renders everywhere (row, dialog title, `LateLegacyRows`, filters). It is `whitespace-nowrap`. At
320 the transactions table sits in an `overflow-x-auto` wrapper (`TransactionsTable.tsx`), so the
longer pill scrolls and never clips.

## 4. Responsive

| Width | Behaviour                                                                                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 320   | Card full width (page `px-4`). Rows wrap: label on top, value below, right-aligned. Figures `whitespace-nowrap tabular-nums`. Wording wraps. Badges wrap in the status cell. No page-level horizontal scroll |
| 768   | Card full width (`sm:px-6`). Label and value fit on one line                                                                                                                                                 |
| 1024  | Card in grid column 1 under the balance card. Column 2 stays empty, as it already is beside the balance card                                                                                                 |
| 1440  | Same as 1024. The half-width column keeps lines short                                                                                                                                                        |

There is no new interactive element. Existing buttons keep their size; none may shrink below 44px on
mobile.

## 5. Edge cases

- **Large numbers** (for example `$1,234,567.89`): `formatPartnerAmount` groups the digits. The
  `flex-wrap` row drops the value under its label, so a long value never overflows at 320.
- **Negative legacy:** with `emphasis="strong"`, row 3 uses the destructive colour, and the wording is
  «Ви винні CheekyCheeseIT …». Assumption: `legacy.usd` follows the balance sign convention
  (negative = the manager owes).
- **Zero legacy:** the figure is `$0.00`, and the wording is «Розраховано».
- **Zero late rows:** the note is not rendered. Never show "0 rows".
- **Negative or zero holdings:** shown as they are, with no special state.
- **Every new string** goes through Lingui (`uk` source, `en` catalog), and copy-reviewer checks both.
