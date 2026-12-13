import { HttpStatus } from '@nestjs/common'
import {
  MONEY_SCALE,
  type LegacyBreakdown,
  type LegacyLateRow,
  type PartnerAccountDrilldownRow,
  type PartnerAccountDto,
  type SessionUser,
} from '@crm/shared'
import { eq, isNotNull, or } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import { convertToBase, type BalanceCurrency } from './balance.service'
import {
  computeInHand,
  computeLegacyHolding,
  type HoldingRates,
  type LegacyHolding,
  type Money,
} from './holding'
import type { ExchangeRateResult } from './nbu-currency.service'
import { readManagerEarnedRows, type ManagerEarnedRowDetail } from './profit-layer-sql'
import { anyStale, holdingRowRates } from './row-day-rates'

/**
 * Manager-role plan PR 9a (design §4.6, §6): a partner account. `balance = legacy + earned − in
 * hand`, every figure USD, signed, computed live and never stored; positive = the company owes him.
 * Only a MANAGER has one; the owner's part is the remainder (§4.6).
 */

type Role = SessionUser['role']

/** A user the legacy computation may select as a partner (design §6.2). */
export interface PartnerCandidate {
  id: string
  role: Role
  /** `users.admin_until` (`YYYY-MM-DD`): set only for a former admin partner. */
  adminUntil: string | null
}

export interface PartnerAccountTarget extends PartnerCandidate {
  displayName: string
  /** `users.archived_at`; only `archived` (set or not) reaches the account. */
  archivedAt: Date | null
}

/** The owner has no partner account (AC 2): only a MANAGER has one. */
export function hasPartnerAccount(user: { role: Role }): boolean {
  return user.role === 'MANAGER'
}

const toScaled = (usd: number): number => Math.round(usd * MONEY_SCALE)
const fromScaled = (scaled: number): number => scaled / MONEY_SCALE

/** AC 1: `(HOLDING(owner) − HOLDING(partner)) / 2`, signed; half away from zero, so swapping the
 * two partners flips the sign exactly. */
export function legacyFigure(owner: Money, partner: Money): Money {
  const diff = toScaled(owner.usd) - toScaled(partner.usd)
  return {
    usd: fromScaled(Math.sign(diff) * Math.round(Math.abs(diff) / 2)),
    stale: owner.stale || partner.stale,
  }
}

/** AC 2 + AC 5: the balance, signed, with a flag when it is below zero (a warning, never a block). */
export function partnerBalance(f: { legacy: number; earned: number; inHand: number }): {
  balance: number
  negative: boolean
} {
  const balance = fromScaled(toScaled(f.legacy) + toScaled(f.earned) - toScaled(f.inHand))
  return { balance, negative: balance < 0 }
}

/**
 * The owner of a partner's legacy split: the one OTHER user selected as a partner
 * (`role = 'ADMIN' OR adminUntil IS NOT NULL`, archived included, design §6.2). The split is
 * two-partner only, so any other count is `null` instead of picking one: the caller reports the
 * legacy figure as unknown (`legacyError`, PR #1607 SO-1).
 */
export function resolveLegacyOwner<T extends PartnerCandidate>(
  candidates: readonly T[],
  partnerId: string,
): T | null {
  const others = candidates.filter(
    (c) => c.id !== partnerId && (c.role === 'ADMIN' || c.adminUntil !== null),
  )
  return others.length === 1 ? others[0]! : null
}

/**
 * AC 4 + AC 7: `earned` in USD, each row converted at its own day's rate (`rowRates`, one batch),
 * summed on scaled integers; the drill-down groups the SAME scaled values by project and period,
 * so it always sums to the headline.
 */
export function summarizeEarned(
  rows: readonly ManagerEarnedRowDetail[],
  rowRates: ReadonlyMap<ManagerEarnedRowDetail, ExchangeRateResult>,
  live: ExchangeRateResult,
): { earned: number; stale: boolean; drilldown: PartnerAccountDrilldownRow[] } {
  const groups = new Map<string, { row: ManagerEarnedRowDetail; scaled: number }>()
  let total = 0
  for (const row of rows) {
    const usd = convertToBase(
      parseFloat(row.earned),
      row.currency as BalanceCurrency,
      'USD',
      rowRates.get(row) ?? live,
    )
    const scaled = toScaled(usd)
    total += scaled
    const key = `${row.projectId}|${row.periodMonth}`
    const group = groups.get(key)
    if (group) group.scaled += scaled
    else groups.set(key, { row, scaled })
  }
  // The reader orders rows by period, so first-seen order is already period order.
  const drilldown = [...groups.values()].map(({ row, scaled }) => ({
    projectId: row.projectId,
    projectName: row.projectName,
    periodMonth: row.periodMonth,
    earned: fromScaled(scaled),
  }))
  return { earned: fromScaled(total), stale: anyStale(rowRates), drilldown }
}

/** The reads a partner account needs; `partnerAccountDeps` binds them to the database. */
export interface PartnerAccountDeps {
  earnedRows(managerId: string): Promise<ManagerEarnedRowDetail[]>
  rowRates(
    rows: readonly ManagerEarnedRowDetail[],
  ): Promise<ReadonlyMap<ManagerEarnedRowDetail, ExchangeRateResult>>
  inHand(userId: string): Promise<Money>
  /** HOLDING over `periodMonth <= '2026-11'` only (`computeLegacyHolding`), with its late rows. */
  legacyHolding(userId: string): Promise<LegacyHolding>
  /** The partner set; `partnerAccountDeps` reads it once per deps (one request). */
  legacyPartners(): Promise<PartnerCandidate[]>
  live: ExchangeRateResult
}

export async function buildPartnerAccount(
  target: PartnerAccountTarget,
  deps: PartnerAccountDeps,
  opts: { includeLateRows: boolean },
): Promise<PartnerAccountDto> {
  if (!hasPartnerAccount(target)) {
    throw apiError('PARTNER_ACCOUNT_NOT_FOUND', HttpStatus.NOT_FOUND)
  }
  const rows = await deps.earnedRows(target.id)
  const earned = summarizeEarned(rows, await deps.rowRates(rows), deps.live)
  const inHand = await deps.inHand(target.id)

  // AC 2: a legacy figure only for a former admin partner; a manager hired after the cutoff has 0.
  // SO-1: an ambiguous owner leaves it (and so the balance) unknown, for this account only.
  let legacy: Money | null = { usd: 0, stale: false }
  let lateRows: LegacyLateRow[] = []
  let legacyBreakdown: LegacyBreakdown | null = null
  if (target.adminUntil !== null) {
    const owner = resolveLegacyOwner(await deps.legacyPartners(), target.id)
    if (owner === null) {
      legacy = null
    } else {
      // Design §6.2: BOTH partners' rows are restricted to `periodMonth <= '2026-11'`, so the
      // owner's own December rows never move the legacy figure.
      const [ownerHolding, partnerHolding] = await Promise.all([
        deps.legacyHolding(owner.id),
        deps.legacyHolding(target.id),
      ])
      legacy = legacyFigure(ownerHolding, partnerHolding)
      lateRows = [...ownerHolding.lateRows, ...partnerHolding.lateRows]
      legacyBreakdown = {
        ownerHoldingUsd: ownerHolding.usd,
        partnerHoldingUsd: partnerHolding.usd,
        // QA-MED-1: a late transfer between the two partners is a late row of both HOLDINGs.
        lateRowCount: new Set(lateRows.map((r) => r.transactionId)).size,
      }
    }
  }

  const total =
    legacy === null
      ? { balance: null, negative: false }
      : partnerBalance({ legacy: legacy.usd, earned: earned.earned, inHand: inHand.usd })
  return {
    userId: target.id,
    displayName: target.displayName,
    legacy: legacy === null ? null : legacy.usd,
    earned: earned.earned,
    inHand: inHand.usd,
    balance: total.balance,
    negative: total.negative,
    stale: earned.stale || inHand.stale || legacy?.stale === true,
    archived: target.archivedAt !== null,
    drilldown: earned.drilldown,
    legacyBreakdown,
    ...(legacy === null ? { legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS' as const } : {}),
    ...(opts.includeLateRows ? { lateLegacyRows: lateRows } : {}),
  }
}

type Db = DatabaseService['db']

export function partnerAccountDeps(db: Db, rates: HoldingRates): PartnerAccountDeps {
  // SO-1: one partner-set read per request, however many accounts the request builds.
  let partners: Promise<PartnerCandidate[]> | undefined
  return {
    earnedRows: (managerId) => readManagerEarnedRows(db, managerId),
    rowRates: (rows) =>
      holdingRowRates(rows, () => true, rates.nbu, rates.live, 'partnerAccount.earned'),
    inHand: (userId) => computeInHand(db, userId, rates),
    legacyHolding: (userId) => computeLegacyHolding(db, userId, rates),
    legacyPartners: () =>
      (partners ??= Promise.resolve(
        db
          .select({ id: users.id, role: users.role, adminUntil: users.adminUntil })
          .from(users)
          .where(or(eq(users.role, 'ADMIN'), isNotNull(users.adminUntil))),
      )),
    live: rates.live,
  }
}

/** The columns `buildPartnerAccount` reads from a user row. */
export const PARTNER_ACCOUNT_TARGET_COLUMNS = {
  id: users.id,
  displayName: users.displayName,
  role: users.role,
  adminUntil: users.adminUntil,
  archivedAt: users.archivedAt,
} as const

/** One user's partner account; 404 `PARTNER_ACCOUNT_NOT_FOUND` for an unknown or non-MANAGER id.
 * No RBAC here: the caller decides who may read whose account. */
export async function readPartnerAccount(
  db: Db,
  rates: HoldingRates,
  userId: string,
  opts: { includeLateRows: boolean },
): Promise<PartnerAccountDto> {
  const [target] = await db
    .select(PARTNER_ACCOUNT_TARGET_COLUMNS)
    .from(users)
    .where(eq(users.id, userId))
  if (!target) throw apiError('PARTNER_ACCOUNT_NOT_FOUND', HttpStatus.NOT_FOUND)
  return buildPartnerAccount(target, partnerAccountDeps(db, rates), opts)
}
