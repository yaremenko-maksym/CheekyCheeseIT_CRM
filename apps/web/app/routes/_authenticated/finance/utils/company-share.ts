import { msg } from '@lingui/core/macro'
import { i18n } from '@lingui/core'
import { MONEY_SCALE, roundShareAmount, type TransactionDto } from '@crm/shared'
import { fmtAmount } from '../constants'

/** Same non-component pattern as `constants.ts`'s `activeLocale()` — a
 * plain (non-component) function reads the active catalog through the
 * `@lingui/core` singleton directly, not `useLingui()`. */
const MIXED_CURRENCY_PLACEHOLDER = msg`Понад 3 валюти, точна сума у вікні`

/**
 * task-company-share-cta — shared calculation/grouping helpers for the
 * company-share payout CTA strip (`CompanySharePayoutStrip`) and the
 * two-step payout modal (`CompanySharePayoutModal`).
 *
 * Both SENIOR_INCOME and DROP_INCOME rows flow through the SAME modal (see
 * design spec §9 — DROP keeps using this flow via InProgressPanel), so the
 * share-percent resolution here is generic across both income types instead
 * of assuming `seniorSharePercent` like the old `PayoutDialog.tsx` did.
 *
 * Default share fallbacks mirror the backend:
 *   - SENIOR: a legacy row without a snapshot is paid at 26% server-side
 *     (`LEGACY_SNAPSHOT_SENIOR_SHARE_PERCENT` in
 *     `apps/api/src/finance/drop-distribution.util.ts`). It stays 26 even
 *     though the `users.seniorSharePercent` default is now 40: moving it would
 *     re-price income already earned.
 *   - DROP: `DEFAULT_DROP_SHARE_PERCENT` = 5
 *     (`apps/api/src/finance/drop-share-resolver.ts`). The frontend
 *     `SessionUser` does not carry `dropSharePercent`, so a DROP caller falls
 *     back to this constant when a legacy row has no per-tx snapshot.
 */

export const LEGACY_SNAPSHOT_SENIOR_SHARE_PERCENT = 26
export const DEFAULT_DROP_SHARE_PERCENT_FALLBACK = 5

/**
 * A payout_request's `transactions` array (as returned by the backend) is
 * NOT homogeneous — it includes the income rows (SENIOR_INCOME /
 * DROP_INCOME) that were bundled into it AND the PAYOUT ledger row itself
 * (project_id NULL). Any count/group derived from that array MUST filter to
 * income rows FIRST, by role-agnostic type — never assume SENIOR_INCOME only
 * (that undercounts/misses DROP payouts, the same modal's other caller) and
 * never skip the filter (the stray PAYOUT row pollutes counts — regression:
 * fidelity-review finding, project count off-by-one on every payout).
 */
export function isIncomeTransaction(
  t: Pick<TransactionDto, 'type'>,
): t is Pick<TransactionDto, 'type'> & { type: 'SENIOR_INCOME' | 'DROP_INCOME' } {
  return t.type === 'SENIOR_INCOME' || t.type === 'DROP_INCOME'
}

/**
 * task-split-payouts-and-obligations (backlog 174). A transaction genuinely
 * BUNDLED INTO this payout — money the SENIOR/DROP paid IN that financed the
 * outgoing company-share transfer. Requires BOTH the income type AND
 * `payoutRequestId` pointing at THIS payout — the second half matters
 * because `payout.transactions` (as `findPayoutRequest` returns it) also
 * carries "recovered" company-obligation rows that share the SAME income
 * type after `settleByAdmin` flips them in place
 * (task-settle-payout-link-lost) but move the OPPOSITE direction of money
 * (COMPANY → recipient, not recipient → COMPANY) — see
 * `isPayoutObligationTransaction` below. `isIncomeTransaction` alone cannot
 * tell the two apart (both are SENIOR_INCOME/DROP_INCOME after the flip);
 * without the `payoutRequestId` check those recovered rows silently inflated
 * "Транзакции в выплате" with money the company OWES, not money that
 * financed the payment.
 */
export function isBundledIncomeTransaction(
  t: Pick<TransactionDto, 'type' | 'payoutRequestId'>,
  payoutId: string,
): t is Pick<TransactionDto, 'type' | 'payoutRequestId'> & {
  type: 'SENIOR_INCOME' | 'DROP_INCOME'
} {
  return isIncomeTransaction(t) && t.payoutRequestId === payoutId
}

/**
 * task-split-payouts-and-obligations (backlog 174). The mirror of
 * `isBundledIncomeTransaction` — a row `findPayoutRequest` recovered via
 * `pending_obligations.payoutRequestId` rather than the transaction's own FK
 * (which `settleByAdmin` resets to null on settle, task-settle-in-place
 * ADR 2026-07-14). Represents a COMPANY → senior/drop obligation tied to
 * this payout (still owed, or already settled) — the OPPOSITE money
 * direction from the incomes above, so it renders in its own section and
 * must never fold into the same count. `payoutRequestId !== payoutId` is
 * the discriminator regardless of the row's transaction type or settle
 * status: the live `payoutRequests.transactions` relation only ever returns
 * rows whose own `payoutRequestId` equals this payout's id (the PAYOUT
 * ledger row + the bundled incomes), so anything else in the array is, by
 * construction, a recovered obligation.
 */
export function isPayoutObligationTransaction(
  t: Pick<TransactionDto, 'payoutRequestId'>,
  payoutId: string,
): boolean {
  return t.payoutRequestId !== payoutId
}

/**
 * Company-share preview formula — 1:1 copy of the calculation that lived in
 * `PayoutDialog.tsx` (§4.3 of the design spec). This is a CLIENT-SIDE preview
 * only; the authoritative amount is computed server-side at
 * `createPayoutRequest` time. Do NOT change this formula without a business
 * sign-off — it is the one place in this feature where showing the wrong
 * number (gross income instead of the payable company share) has real
 * financial-confusion consequences for the SENIOR/DROP.
 */
export interface CompanySharePreviewRow {
  tx: TransactionDto
  sharePercent: number
  isApproximate: boolean
  /** Amount the SENIOR/DROP keeps (their share). */
  ownShare: number
  /** Amount payable to CheekyCheeseIT (the company share) — NOT gross income. */
  payable: number
}

/**
 * Resolves the effective share % for a single income row. Prefers the
 * immutable per-transaction snapshot (`seniorSharePercent` for SENIOR_INCOME,
 * `dropSharePercent` for DROP_INCOME); falls back to the
 * server's own default (26 for SENIOR_INCOME, never the share the user has now;
 * the constant for DROP_INCOME) for legacy rows that pre-date the snapshot column.
 */
export function resolveSharePercent(
  tx: Pick<TransactionDto, 'type' | 'seniorSharePercent' | 'dropSharePercent'>,
): { sharePercent: number; isApproximate: boolean } {
  const isDrop = tx.type === 'DROP_INCOME'
  const snapshot = tx.seniorSharePercent ?? (isDrop ? tx.dropSharePercent : null) ?? null
  if (snapshot !== null) return { sharePercent: snapshot, isApproximate: false }
  return {
    sharePercent: isDrop
      ? DEFAULT_DROP_SHARE_PERCENT_FALLBACK
      : LEGACY_SNAPSHOT_SENIOR_SHARE_PERCENT,
    isApproximate: true,
  }
}

export function buildPreviewRows(txs: TransactionDto[]): CompanySharePreviewRow[] {
  return txs.map((tx) => {
    const { sharePercent, isApproximate } = resolveSharePercent(tx)
    const amount = parseFloat(tx.amount)
    return {
      tx,
      sharePercent,
      isApproximate,
      // Rounded per row, as `createPayoutRequest` rounds each income before it adds them.
      ownShare: roundShareAmount(amount, sharePercent),
      payable: roundShareAmount(amount, 100 - sharePercent),
    }
  })
}

/** Sum of `payable` across a set of preview rows — the "к оплате" total. */
export function sumPayable(rows: CompanySharePreviewRow[]): number {
  return sumMoney(rows.map((r) => r.payable))
}

/** Adds amounts of one currency in whole millionths: 0.70 and 0.105 make 0.805, not 0.80499…. */
export function sumMoney(amounts: (string | number)[]): number {
  return (
    amounts.reduce<number>((sum, a) => sum + Math.round(Number(a) * MONEY_SCALE), 0) / MONEY_SCALE
  )
}

/** One total for each currency, in the order the currencies first appear. */
export function sumByCurrency(
  rows: { currency: string; amount: string | number }[],
): Map<string, number> {
  const currencies = new Set(rows.map((r) => r.currency))
  return new Map(
    [...currencies].map((cur) => [
      cur,
      sumMoney(rows.filter((r) => r.currency === cur).map((r) => r.amount)),
    ]),
  )
}

/** The "к оплате" total of each currency. */
export const payableByCurrency = (rows: CompanySharePreviewRow[]): Map<string, number> =>
  sumByCurrency(rows.map((r) => ({ currency: r.tx.currency, amount: r.payable })))

// ---------------------------------------------------------------------------
// Project grouping (modal step 1 — §6.1 of the design spec)
// ---------------------------------------------------------------------------

export interface ProjectIncomeGroup {
  projectId: string
  projectName: string
  incomes: TransactionDto[]
}

/**
 * Groups incomes by project, newest-first (ordered by the most recent
 * income's date within each project) — matches the rest of the app's
 * newest-first convention.
 */
export function groupByProject(txs: TransactionDto[]): ProjectIncomeGroup[] {
  const map = new Map<string, ProjectIncomeGroup>()
  for (const tx of txs) {
    const projectId = tx.projectId ?? 'unassigned'
    const projectName = tx.projectName ?? i18n._(msg`Без проєкту`)
    const existing = map.get(projectId)
    if (existing) existing.incomes.push(tx)
    else map.set(projectId, { projectId, projectName, incomes: [tx] })
  }
  return [...map.values()].sort((a, b) => {
    const newest = (g: ProjectIncomeGroup) =>
      Math.max(...g.incomes.map((t) => new Date(t.txDate ?? t.createdAt).getTime()))
    return newest(b) - newest(a)
  })
}

// ---------------------------------------------------------------------------
// Banner amount label (§4.5 — single currency vs mixed-currency edge case)
// ---------------------------------------------------------------------------

/**
 * Builds the banner's amount label. Single currency → simple formatted
 * amount. 2-3 currencies → joined per-currency breakdown («820 USDT + 300
 * EUR»). 4+ currencies → a fixed, non-overwhelming placeholder pointing the
 * user at the modal for the exact breakdown (design spec §4.5).
 */
export function buildAmountLabel(byCurrency: Map<string, number>): string {
  const entries = [...byCurrency.entries()]
  if (entries.length === 0) return fmtAmount(0, 'USDT')
  if (entries.length === 1) {
    const [currency, sum] = entries[0]!
    return fmtAmount(sum, currency)
  }
  if (entries.length <= 3) {
    return entries.map(([currency, sum]) => fmtAmount(sum, currency)).join(' + ')
  }
  return i18n._(MIXED_CURRENCY_PLACEHOLDER)
}
