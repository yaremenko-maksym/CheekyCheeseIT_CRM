import { z } from 'zod'

// ---------------------------------------------------------------------------
// Manager-role plan PR 9a (design §4.6, §6): partner accounts. Every figure is USD, signed,
// computed live (never stored); positive = the company owes the partner.
// ---------------------------------------------------------------------------

const periodMonth = z.string().regex(/^\d{4}-\d{2}$/)

/** One drill-down row: his `earned` on one project in one period (`projectId` null = no project). */
export const partnerAccountDrilldownRowSchema = z.object({
  projectId: z.string().uuid().nullable(),
  projectName: z.string().nullable(),
  periodMonth,
  earned: z.number(),
})
export type PartnerAccountDrilldownRow = z.infer<typeof partnerAccountDrilldownRowSchema>

/**
 * A November-period (`periodMonth <= '2026-11'`) row booked or dated on or after 2026-12-01 that
 * moves the legacy figure (design §6.7). `usd` is its signed effect on `userId`'s legacy HOLDING.
 */
export const legacyLateRowSchema = z.object({
  transactionId: z.string().uuid(),
  userId: z.string().uuid(),
  type: z.string(),
  periodMonth,
  txDate: z.string(),
  amount: z.string(),
  currency: z.string(),
  usd: z.number(),
})
export type LegacyLateRow = z.infer<typeof legacyLateRowSchema>

/** The inputs of a computed legacy figure (former partner history §5.2): both legacy HOLDINGs, USD,
 * as `computeLegacyHolding` read them, and how many late November rows they contain. */
export const legacyBreakdownSchema = z.object({
  ownerHoldingUsd: z.number(),
  partnerHoldingUsd: z.number(),
  lateRowCount: z.number().int().nonnegative(),
})
export type LegacyBreakdown = z.infer<typeof legacyBreakdownSchema>

export const partnerAccountSchema = z
  .object({
    userId: z.string().uuid(),
    displayName: z.string(),
    /** `(legacy HOLDING(owner) − legacy HOLDING(partner)) / 2`; 0 without `adminUntil`; null when
     * it cannot be computed (`legacyError` says why). */
    legacy: z.number().nullable(),
    earned: z.number(),
    inHand: z.number(),
    /** `legacy + earned − inHand`; null with `legacy`, never a sum that silently drops a term. */
    balance: z.number().nullable(),
    /** The balance is below zero: the partner owes the company (a payout warns, never blocks). */
    negative: z.boolean(),
    /** Set only when `legacy` is null: the legacy owner is not exactly one other partner. */
    legacyError: z.literal('PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS').optional(),
    /** A row of a figure was converted at a stale or fallback NBU rate (approximate). */
    stale: z.boolean(),
    /** The manager is archived (`users.archived_at` set); the ADMIN list sorts the row last (PR 9b Q1). */
    archived: z.boolean(),
    drilldown: z.array(partnerAccountDrilldownRowSchema),
    /** Set only when `legacy` was computed from the two legacy HOLDINGs (a former partner with a
     * resolved owner); null for a manager hired after the cutoff and for an unknown legacy. */
    legacyBreakdown: legacyBreakdownSchema.nullable(),
    /** ADMIN viewer only. */
    lateLegacyRows: z.array(legacyLateRowSchema).optional(),
  })
  // PR 9b (SO2-3 of #1607): one consistent unknown shape, so a client never reads a null figure as
  // known (or a known one as unknown) because the three fields disagree.
  .superRefine((a, ctx) => {
    const unknown = a.legacyError !== undefined
    if ((a.legacy === null) !== unknown || (a.balance === null) !== unknown) {
      ctx.addIssue({
        code: 'custom',
        message: 'legacy and balance must be null exactly when legacyError is set',
      })
    }
    if (a.legacyBreakdown !== null && a.legacy === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'legacyBreakdown is set only with a known legacy figure',
      })
    }
  })
export type PartnerAccountDto = z.infer<typeof partnerAccountSchema>

/** An owner (ADMIN without `adminUntil`): no partner account, his HOLDING from 2026-12 on. */
export const ownerHoldingSchema = z.object({
  userId: z.string().uuid(),
  displayName: z.string(),
  holdingAfterCutoff: z.number(),
  stale: z.boolean(),
})
export type OwnerHoldingDto = z.infer<typeof ownerHoldingSchema>

/** Backlog 509: a profit row that a figure leaves out because a snapshot is missing. `NO_SHARES`: an
 * income without its senior or drop share, in no figure. `NO_MANAGER_SHARE`: not in the manager's
 * `earned`, still in the project's net profit. */
export const uncountedProfitRowSchema = z.object({
  transactionId: z.string().uuid(),
  type: z.string(),
  managerId: z.string().uuid().nullable(),
  projectName: z.string().nullable(),
  periodMonth,
  amount: z.string(),
  currency: z.string(),
  reason: z.enum(['NO_SHARES', 'NO_MANAGER_SHARE']),
})
export type UncountedProfitRow = z.infer<typeof uncountedProfitRowSchema>

/** `GET /finance/partner-accounts` (ADMIN only). */
export const partnerAccountsListSchema = z.object({
  accounts: z.array(partnerAccountSchema),
  owners: z.array(ownerHoldingSchema),
  // A tab of the new web can meet an older API during a deploy.
  uncountedRows: z.array(uncountedProfitRowSchema).default([]),
})
export type PartnerAccountsListDto = z.infer<typeof partnerAccountsListSchema>

/** `GET /finance/summary` for a MANAGER: his own partner account only. */
export const managerFinanceSummarySchema = z.object({
  partnerAccount: partnerAccountSchema,
})
export type ManagerFinanceSummaryDto = z.infer<typeof managerFinanceSummarySchema>
