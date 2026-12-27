import { MONEY_SCALE } from '@crm/shared'
import { eq } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { resolveDropShare } from './drop-share-resolver'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
import { resolveSeniorShare, type ResolverTeam } from './senior-share-resolver'
import { resolveSeniorShareSnapshot } from './senior-share-snapshot.util'

/**
 * Manager-role plan PR 5b. Every income row of the new model (period after the cutoff) carries
 * the senior and drop percents the company books from it, 0 when there is no such cut, so the
 * drop payout can size each income's cut from the income itself.
 */

export type SeniorShareSource = 'PROJECT' | 'TEAM' | 'USER_DEFAULT'
export type DropShareSource = 'PROJECT' | 'USER_DEFAULT'

export interface SeniorCutSnapshot {
  value: number
  source: SeniorShareSource | null
}
export interface DropCutSnapshot {
  value: number
  source: DropShareSource | null
}

export const NO_SENIOR_CUT: SeniorCutSnapshot = { value: 0, source: null }
export const NO_DROP_CUT: DropCutSnapshot = { value: 0, source: null }

/** Owner decision 2026-12-03: a project whose senior is its manager. Senior% there is always 0. */
export function isManagerOwnedProject(project: {
  seniorId: string | null
  managerId: string | null
}): boolean {
  // typeof, not `!== null`: a row read without its managerId must not drop the senior cut.
  return typeof project.managerId === 'string' && project.seniorId === project.managerId
}

/** An income of this period carries the senior% / drop% snapshots (legacy rows are not backfilled). */
export function carriesShareSnapshots(periodMonth: string): boolean {
  // `YYYY-MM` compares lexically in calendar order.
  return periodMonth > LEGACY_LAST_PERIOD_MONTH
}

/**
 * The company owes the project's senior a cut only when the senior is not an ADMIN partner and
 * the project is not manager-owned.
 */
export function owesSeniorCut(
  project: { seniorId: string | null; managerId: string | null },
  senior: { role: string },
): boolean {
  return senior.role !== 'ADMIN' && !isManagerOwnedProject(project)
}

/** The senior cut from rows already loaded: 0 when the company owes none, else the resolved share. */
export function resolveSeniorCut(
  project: {
    seniorId: string | null
    managerId: string | null
    seniorSharePercentOverride: number | null | undefined
  },
  senior: { role: string; seniorSharePercent: number | null },
  teams?: ResolverTeam[],
): SeniorCutSnapshot {
  if (!owesSeniorCut(project, senior)) return NO_SENIOR_CUT
  return resolveSeniorShare(project, senior, teams)
}

/** The senior cut the company books from this project's income, 0 when it owes none. */
export async function resolveSeniorCutSnapshot(
  db: DatabaseService['db'] | DrizzleTx,
  project: {
    seniorId: string | null
    managerId: string | null
    seniorSharePercentOverride: number | null
  },
  senior: { id: string; role: string; seniorSharePercent: number | null },
): Promise<SeniorCutSnapshot> {
  if (!owesSeniorCut(project, senior)) return NO_SENIOR_CUT
  return resolveSeniorShareSnapshot(db, project, senior)
}

/** The project's senior cut, reading the senior row on `db`; 0 when the senior row is gone. */
export async function readSeniorCutSnapshot(
  db: DatabaseService['db'] | DrizzleTx,
  project: {
    seniorId: string | null
    managerId: string | null
    seniorSharePercentOverride: number | null
  },
): Promise<SeniorCutSnapshot> {
  if (!project.seniorId) return NO_SENIOR_CUT
  const senior = await db.query.users.findFirst({
    where: eq(users.id, project.seniorId),
    columns: { id: true, role: true, seniorSharePercent: true },
  })
  if (!senior) return NO_SENIOR_CUT
  return resolveSeniorCutSnapshot(db, project, senior)
}

/** The drop cut booked from this project's income, 0 on a project without a drop. */
export function resolveDropCutSnapshot(
  project: { dropId: string | null; dropSharePercentOverride: number | null },
  drop: { dropSharePercent: number | null } | null | undefined,
): DropCutSnapshot {
  if (!project.dropId || !drop) return NO_DROP_CUT
  return resolveDropShare(project, drop)
}

/** The project's drop cut, reading the drop row on `db`; 0 when the drop row is gone. */
export async function readDropCutSnapshot(
  db: DatabaseService['db'] | DrizzleTx,
  project: { dropId: string | null; dropSharePercentOverride: number | null },
): Promise<DropCutSnapshot> {
  if (!project.dropId) return NO_DROP_CUT
  const drop = await db.query.users.findFirst({
    where: eq(users.id, project.dropId),
    columns: { dropSharePercent: true },
  })
  return resolveDropCutSnapshot(project, drop)
}

export interface ShareSnapshotColumns {
  seniorSharePercent: number
  seniorSharePercentSource: SeniorShareSource | null
  dropSharePercent: number
  dropSharePercentSource: DropShareSource | null
}

/**
 * AC 1: the senior% / drop% columns of an income in `periodMonth`. A legacy period keeps the
 * columns its writer wrote before (`legacy`) and `resolve` is not called, so a legacy write
 * reads nothing new.
 */
export async function shareSnapshotColumns(
  periodMonth: string,
  legacy: Partial<ShareSnapshotColumns>,
  resolve: () => Promise<{ senior: SeniorCutSnapshot; drop: DropCutSnapshot }>,
): Promise<Partial<ShareSnapshotColumns>> {
  if (!carriesShareSnapshots(periodMonth)) return legacy
  const { senior, drop } = await resolve()
  return {
    seniorSharePercent: senior.value,
    seniorSharePercentSource: senior.source,
    dropSharePercent: drop.value,
    dropSharePercentSource: drop.source,
  }
}

/** One payout-batch slice whose incomes share the same senior% and drop% snapshots. */
export interface ShareGroup {
  gross: number
  senior: SeniorCutSnapshot
  drop: DropCutSnapshot
}

export interface SnapshotIncomeRow {
  amount: string
  currency: string
  seniorSharePercent: number | null
  seniorSharePercentSource: string | null
  dropSharePercent: number | null
  dropSharePercentSource: string | null
}

const isSeniorSource = (s: string | null): s is SeniorShareSource =>
  s === 'PROJECT' || s === 'TEAM' || s === 'USER_DEFAULT'
const isDropSource = (s: string | null): s is DropShareSource =>
  s === 'PROJECT' || s === 'USER_DEFAULT'

/** USD and USDT convert 1:1, so they count as one currency for a batch. */
export function currencyClass(currency: string): string {
  return currency === 'USD' ? 'USDT' : currency
}

/**
 * The row's snapshot pair and its group key, `null` for a legacy row. The one key builder of
 * `groupBatchByShareSnapshot` and `mixesSharesAcrossCurrencies`, so the guard and the grouping
 * always agree on what one group is (values and sources).
 */
function rowShareSnapshot(
  row: SnapshotIncomeRow,
): { key: string; senior: SeniorCutSnapshot; drop: DropCutSnapshot } | null {
  if (row.seniorSharePercent === null || row.dropSharePercent === null) return null
  const senior: SeniorCutSnapshot = {
    value: row.seniorSharePercent,
    source: isSeniorSource(row.seniorSharePercentSource) ? row.seniorSharePercentSource : null,
  }
  const drop: DropCutSnapshot = {
    value: row.dropSharePercent,
    source: isDropSource(row.dropSharePercentSource) ? row.dropSharePercentSource : null,
  }
  return { key: `${senior.value}|${senior.source}|${drop.value}|${drop.source}`, senior, drop }
}

/**
 * AC 4: splits a payout batch's USDT gross (`incomeTotal`, the request's `incomeAmount`) into
 * groups of incomes with the same senior% / drop% snapshots. Returns `null` when any income has
 * no snapshot (a legacy row): the caller keeps the legacy sizing for the whole batch.
 *
 * One group takes the whole gross, so a uniform batch sizes exactly as before. Several groups
 * split the gross in proportion to the incomes' own amounts; the payout request refuses a batch
 * that mixes percents across currencies (FINANCE_PAYOUT_MIXED_SHARE_CURRENCIES), so the amounts
 * are in one currency and the proportion is exact. The last group takes the rounding residual, so
 * the groups always sum to `incomeTotal`.
 */
export function groupBatchByShareSnapshot(
  incomeTotal: number,
  rows: readonly SnapshotIncomeRow[],
): ShareGroup[] | null {
  if (rows.length === 0) return null
  const groups = new Map<
    string,
    { weight: number; senior: SeniorCutSnapshot; drop: DropCutSnapshot }
  >()
  for (const row of rows) {
    const snapshot = rowShareSnapshot(row)
    if (!snapshot) return null
    const weight = Math.round(parseFloat(row.amount) * MONEY_SCALE)
    const group = groups.get(snapshot.key)
    if (group) group.weight += weight
    else groups.set(snapshot.key, { weight, senior: snapshot.senior, drop: snapshot.drop })
  }
  const list = [...groups.values()]
  const totalScaled = Math.round(incomeTotal * MONEY_SCALE)
  const totalWeight = list.reduce((sum, g) => sum + g.weight, 0)
  let assigned = 0
  return list.map((g, i) => {
    const scaled =
      i === list.length - 1
        ? totalScaled - assigned
        : totalWeight === 0
          ? 0
          : Math.round((totalScaled * g.weight) / totalWeight)
    assigned += scaled
    return { gross: scaled / MONEY_SCALE, senior: g.senior, drop: g.drop }
  })
}

/**
 * The guard for `groupBatchByShareSnapshot`: a batch it would split into several groups must be
 * in one currency, because the request does not store the per-income exchange rate the payout
 * would need to split it. A batch with a legacy row is never grouped, so it is never refused.
 */
export function mixesSharesAcrossCurrencies(rows: readonly SnapshotIncomeRow[]): boolean {
  const groups = new Set<string>()
  const currencies = new Set<string>()
  for (const row of rows) {
    const snapshot = rowShareSnapshot(row)
    if (!snapshot) return false
    groups.add(snapshot.key)
    currencies.add(currencyClass(row.currency))
  }
  return groups.size > 1 && currencies.size > 1
}
