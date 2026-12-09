/**
 * Former-partner migration — the database run (manager-role plan PR 10, spec §6.3-6.7).
 *
 * ONE transaction, in this order (task AC 1-5):
 *   0. lock_timeout 5s; the company-account advisory lock; a SHARE ROW EXCLUSIVE lock on
 *      `transactions` / `pending_obligations` (live writers wait, readers do not); the company
 *      balance is read.
 *   1. Preflight on the locked user and project rows, then the user becomes MANAGER with
 *      `adminUntil` in ONE statement (no window where he is ADMIN with `adminUntil` set) and his
 *      four projects get him as manager at 50 %.
 *   2. Every new-period row (`periodMonth > '2026-11'`) still without a snapshot gets it from the
 *      same resolvers a new write uses, read against the state set in step 1; per-income IOUs are
 *      checked; cash rows take their income's / batch's manager snapshot (12-07 backfill logic).
 *   3. Open payout requests mixing November and December income are listed.
 *   4. The company balance is read again: any change aborts.
 * Any refusal aborts the whole transaction; `--dry-run` runs the same path and rolls back.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { projects, transactions, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import {
  computeCompanyAccountBalanceFromLedger,
  lockCompanyAccount,
} from '../finance/company-account-balance'
import { LEGACY_LAST_PERIOD_MONTH } from '../finance/period-month.util'
import { resnapshotManagerShare } from '../finance/manager-share-resnapshot.util'
import { resolveSeniorShareSnapshot } from '../finance/senior-share-snapshot.util'
import { updateUserRow } from '../users/user-write.util'
import type { MigrationArgs } from './migrate-former-partner.cli'
import {
  ADMIN_UNTIL,
  SNAPSHOT_INCOME_TYPES,
  iouDisagreement,
  managerSnapshotAction,
  preflight,
  resolveIncomeCuts,
  type CutLoaders,
  type CutProject,
  type IouRow,
  type SnapshotIncomeType,
} from './migrate-former-partner.rules'

type Db = DatabaseService['db']

/** Spec §6.4: the former partner's manager share and his projects' override. */
export const MANAGER_SHARE_PERCENT = 50

export interface MigrationCounts {
  userUpdated: number
  projectsUpdated: number
  managerSnapshots: number
  shareSnapshots: number
  cashViaIncome: number
  cashViaBatch: number
  mixedPayoutRequests: number
  refusedRows: number
}

export type AbortReason = 'PREFLIGHT' | 'REFUSED' | 'CASH_MISMATCH' | 'BALANCE_CHANGED'

/** The transaction was rolled back; `details` (row ids) go only to the root-only file. */
export class MigrationAborted extends Error {
  constructor(
    readonly reason: AbortReason,
    readonly summary: string,
    readonly counts: MigrationCounts,
    readonly details: readonly string[],
  ) {
    super(`migration aborted: ${reason}`)
  }
}

class DryRunRollback extends Error {}

export interface MigrationResult {
  dryRun: boolean
  counts: MigrationCounts
  details: readonly string[]
}

const emptyCounts = (): MigrationCounts => ({
  userUpdated: 0,
  projectsUpdated: 0,
  managerSnapshots: 0,
  shareSnapshots: 0,
  cashViaIncome: 0,
  cashViaBatch: 0,
  mixedPayoutRequests: 0,
  refusedRows: 0,
})

// Every literal below is a constant of this module, never input; ids go through bound parameters.
const NEW_PERIOD = sql.raw(`'${LEGACY_LAST_PERIOD_MONTH}'`)
const IOU_TYPES = sql`('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')`
const HAS_OBLIGATION = sql`EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)`

/** 12-07 backfill, step 1: a per-income IOU / its settled row takes its income's snapshot. */
const CASH_VIA_INCOME = sql`
  WITH updated AS (
    UPDATE transactions t
       SET manager_id = i.manager_id,
           manager_share_percent = i.manager_share_percent,
           manager_share_percent_source = i.manager_share_percent_source,
           updated_at = now()
      FROM transactions i
     WHERE t.source_income_transaction_id = i.id
       AND t.period_month > ${NEW_PERIOD}
       AND t.manager_id IS NULL
       AND i.manager_id IS NOT NULL
       AND t.type IN ${IOU_TYPES}
       AND ${HAS_OBLIGATION}
    RETURNING 1
  )
  SELECT count(*)::int AS n FROM updated`

/** 12-07 backfill: the batch snapshot of each payout request whose incomes agree on one manager. */
const BATCH_ROWS = sql`
  bm AS (
    SELECT i.payout_request_id AS request_id,
           (array_agg(i.manager_id))[1] AS manager_id,
           (array_agg(i.manager_share_percent))[1] AS manager_share_percent,
           (array_agg(i.manager_share_percent_source))[1] AS manager_share_percent_source,
           bool_and(i.manager_id IS NOT NULL AND i.period_month > ${NEW_PERIOD}) AS all_after_cutoff,
           count(DISTINCT i.manager_id) AS managers,
           count(DISTINCT coalesce(i.manager_share_percent::text, '-') || '|' ||
                          coalesce(i.manager_share_percent_source, '-')) AS shares
      FROM transactions i
     WHERE i.payout_request_id IS NOT NULL
       AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
       AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
     GROUP BY i.payout_request_id
  ),
  br AS (
    SELECT t.id, b.manager_id,
           CASE WHEN b.shares = 1 THEN b.manager_share_percent END AS manager_share_percent,
           CASE WHEN b.shares = 1 THEN b.manager_share_percent_source END AS manager_share_percent_source
      FROM transactions t
      JOIN bm b
        ON b.request_id = coalesce(
             t.payout_request_id,
             (SELECT o.payout_request_id FROM pending_obligations o
               WHERE o.source_transaction_id = t.id LIMIT 1))
     WHERE b.all_after_cutoff
       AND b.managers = 1
       AND t.period_month > ${NEW_PERIOD}
       AND t.source_income_transaction_id IS NULL
       AND (t.type IN ('PAYOUT', 'PAYOUT_CONFIRMED') OR (t.type IN ${IOU_TYPES} AND ${HAS_OBLIGATION}))
  )`

/** 12-07 backfill, step 2: a batch-sized cash row takes its payout request's snapshot. */
const CASH_VIA_BATCH = sql`
  WITH ${BATCH_ROWS},
  updated AS (
    UPDATE transactions t
       SET manager_id = r.manager_id,
           manager_share_percent = r.manager_share_percent,
           manager_share_percent_source = r.manager_share_percent_source,
           updated_at = now()
      FROM br r
     WHERE t.id = r.id
       AND t.manager_id IS NULL
    RETURNING 1
  )
  SELECT count(*)::int AS n FROM updated`

/** 12-07 backfill, verify: every row of both sets holds the snapshot its source gives. */
const CASH_MISMATCHES = sql`
  WITH ${BATCH_ROWS}
  SELECT t.id
    FROM transactions t
    JOIN transactions i ON i.id = t.source_income_transaction_id
   WHERE t.period_month > ${NEW_PERIOD}
     AND i.manager_id IS NOT NULL
     AND t.type IN ${IOU_TYPES}
     AND ${HAS_OBLIGATION}
     AND (t.manager_id IS DISTINCT FROM i.manager_id
          OR t.manager_share_percent IS DISTINCT FROM i.manager_share_percent
          OR t.manager_share_percent_source IS DISTINCT FROM i.manager_share_percent_source)
  UNION ALL
  SELECT t.id
    FROM transactions t
    JOIN br r ON r.id = t.id
   WHERE t.manager_id IS DISTINCT FROM r.manager_id
      OR t.manager_share_percent IS DISTINCT FROM r.manager_share_percent
      OR t.manager_share_percent_source IS DISTINCT FROM r.manager_share_percent_source`

/** Spec §6.5 / §4.4a: open payout requests whose incomes sit on both sides of the cutoff. */
const MIXED_PAYOUT_REQUESTS = sql`
  SELECT pr.id
    FROM payout_requests pr
    JOIN transactions i ON i.payout_request_id = pr.id
   WHERE pr.status = 'PENDING'
     AND i.deleted_at IS NULL
     AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
     AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
   GROUP BY pr.id
  HAVING bool_or(i.period_month <= ${NEW_PERIOD}) AND bool_or(i.period_month > ${NEW_PERIOD})
   ORDER BY pr.id`

async function rowsOf<T extends Record<string, unknown>>(
  tx: DrizzleTx,
  query: ReturnType<typeof sql>,
) {
  const result = await tx.execute<T>(query)
  return result.rows
}

async function countOf(tx: DrizzleTx, query: ReturnType<typeof sql>): Promise<number> {
  const [row] = await rowsOf<{ n: number }>(tx, query)
  return row?.n ?? 0
}

/** Step 1: preflight on locked rows, then the user and project updates. */
async function migrateUserAndProjects(
  tx: DrizzleTx,
  args: MigrationArgs,
  counts: MigrationCounts,
): Promise<void> {
  const [target] = await tx.select().from(users).where(eq(users.id, args.userId)).for('update')
  const partners = await tx
    .select({ id: users.id, role: users.role, adminUntil: users.adminUntil })
    .from(users)
    .where(sql`${users.role} = 'ADMIN' OR ${users.adminUntil} IS NOT NULL`)
  const found = await tx
    .select({ id: projects.id, managerId: projects.managerId })
    .from(projects)
    .where(inArray(projects.id, [...args.projectIds]))
    .orderBy(projects.id)
    .for('update')

  const verdict = preflight(target, partners, found, args.projectIds)
  if (!verdict.ok) {
    throw new MigrationAborted('PREFLIGHT', verdict.refusal, counts, [
      `preflight ${verdict.refusal}`,
    ])
  }
  if (target && !verdict.alreadyMigrated) {
    // One statement through the users write choke point: role and adminUntil change together
    // (SO-3); the row is locked above, so it is still the ADMIN preflight saw.
    await updateUserRow(tx, target.id, target, {
      role: 'MANAGER',
      adminUntil: ADMIN_UNTIL,
      managerSharePercent: MANAGER_SHARE_PERCENT,
      updatedAt: new Date(),
    })
    counts.userUpdated = 1
  }
  // Only a project nobody manages yet: a re-run never resets an override changed since.
  const assigned = await tx
    .update(projects)
    .set({
      managerId: args.userId,
      managerSharePercentOverride: MANAGER_SHARE_PERCENT,
      updatedAt: new Date(),
    })
    .where(and(inArray(projects.id, [...args.projectIds]), isNull(projects.managerId)))
    .returning({ id: projects.id })
  counts.projectsUpdated = assigned.length
}

const NEW_PERIOD_ROW = and(
  isNull(transactions.deletedAt),
  sql`${transactions.periodMonth} > ${NEW_PERIOD}`,
  isNull(transactions.sourceIncomeTransactionId),
  sql`NOT EXISTS (SELECT 1 FROM pending_obligations c WHERE c.closing_transaction_id = ${transactions.id})`,
)

/** Step 2a: the manager snapshot of every new-period row its writer would snapshot. */
async function fillManagerSnapshots(
  tx: DrizzleTx,
  counts: MigrationCounts,
  refusals: string[],
): Promise<void> {
  const rows = await tx
    .select({
      id: transactions.id,
      type: transactions.type,
      projectId: transactions.projectId,
      expenseScope: transactions.expenseScope,
      receiverId: transactions.receiverId,
      salaryMonth: transactions.salaryMonth,
    })
    .from(transactions)
    .where(
      and(
        NEW_PERIOD_ROW,
        isNull(transactions.managerId),
        sql`(${transactions.type} IN ('SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME', 'SALARY')
             OR (${transactions.type} = 'EXPENSE' AND ${transactions.expenseScope} = 'PROJECT'))`,
      ),
    )
    .orderBy(transactions.id)
  for (const row of rows) {
    const resnapshot = await resnapshotManagerShare(
      tx,
      { ...row, managerId: null, managerSharePercent: null, managerSharePercentSource: null },
      { periodMonthMoved: true },
    )
    const action = managerSnapshotAction(resnapshot?.patch ?? null)
    if (action === 'SKIP') continue
    if (action === 'REFUSE') {
      refusals.push(`refused MANAGER_SHARE_UNRESOLVED transaction=${row.id}`)
      continue
    }
    await tx
      .update(transactions)
      .set({ ...resnapshot!.patch, updatedAt: new Date() })
      .where(eq(transactions.id, row.id))
    counts.managerSnapshots++
  }
}

function cutLoaders(tx: DrizzleTx): CutLoaders {
  return {
    person: async (id) =>
      id === null
        ? undefined
        : tx.query.users.findFirst({
            where: eq(users.id, id),
            columns: { id: true, role: true, seniorSharePercent: true, dropSharePercent: true },
          }),
    seniorShare: (project, senior) =>
      resolveSeniorShareSnapshot(tx as unknown as Db, project, senior),
  }
}

async function loadIous(tx: DrizzleTx, incomeId: string): Promise<IouRow[]> {
  const rows = await tx
    .select({
      type: transactions.type,
      amount: transactions.amount,
      seniorSharePercent: transactions.seniorSharePercent,
      dropSharePercent: transactions.dropSharePercent,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.sourceIncomeTransactionId, incomeId),
        isNull(transactions.deletedAt),
        inArray(transactions.type, [
          'SENIOR_PENDING_PAYOUT',
          'DROP_PENDING_PAYOUT',
          'SENIOR_INCOME',
          'PAYOUT_DROP',
        ]),
      ),
    )
  return rows.map((r) => {
    const senior = r.type === 'SENIOR_PENDING_PAYOUT' || r.type === 'SENIOR_INCOME'
    return {
      kind: senior ? 'SENIOR' : 'DROP',
      amount: r.amount,
      percent: senior ? r.seniorSharePercent : r.dropSharePercent,
    }
  })
}

/** Step 2b: senior% / drop% of every new-period income still without them, and the IOU check. */
async function fillShareSnapshots(
  tx: DrizzleTx,
  counts: MigrationCounts,
  refusals: string[],
): Promise<void> {
  const incomes = await tx
    .select({
      id: transactions.id,
      type: transactions.type,
      projectId: transactions.projectId,
      receiverId: transactions.receiverId,
      amount: transactions.amount,
      seniorSharePercent: transactions.seniorSharePercent,
      dropSharePercent: transactions.dropSharePercent,
    })
    .from(transactions)
    .where(and(NEW_PERIOD_ROW, inArray(transactions.type, [...SNAPSHOT_INCOME_TYPES])))
    .orderBy(transactions.id)
  const loaders = cutLoaders(tx)
  const projectCache = new Map<string, CutProject | undefined>()
  const loadProject = async (id: string | null): Promise<CutProject | null> => {
    if (id === null) return null
    if (!projectCache.has(id)) {
      projectCache.set(
        id,
        await tx.query.projects.findFirst({
          where: eq(projects.id, id),
          columns: {
            seniorId: true,
            managerId: true,
            dropId: true,
            seniorSharePercentOverride: true,
            dropSharePercentOverride: true,
          },
        }),
      )
    }
    return projectCache.get(id) ?? null
  }

  for (const income of incomes) {
    let senior = income.seniorSharePercent
    let drop = income.dropSharePercent
    const patch: Partial<typeof transactions.$inferInsert> = {}
    if (senior === null || drop === null) {
      const cuts = await resolveIncomeCuts(
        income.type as SnapshotIncomeType,
        income.receiverId,
        await loadProject(income.projectId),
        loaders,
      )
      if (!cuts.ok) {
        refusals.push(`refused ${cuts.refusal} transaction=${income.id}`)
        continue
      }
      if (senior === null) {
        senior = cuts.senior.value
        patch.seniorSharePercent = cuts.senior.value
        patch.seniorSharePercentSource = cuts.senior.source
      }
      if (drop === null) {
        drop = cuts.drop.value
        patch.dropSharePercent = cuts.drop.value
        patch.dropSharePercentSource = cuts.drop.source
      }
    }
    const kind = iouDisagreement(income.amount, { senior, drop }, await loadIous(tx, income.id))
    if (kind !== null) {
      refusals.push(`refused IOU_DISAGREES_${kind} transaction=${income.id}`)
      continue
    }
    if (Object.keys(patch).length === 0) continue
    await tx
      .update(transactions)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(transactions.id, income.id))
    counts.shareSnapshots++
  }
}

async function runInTransaction(
  tx: DrizzleTx,
  args: MigrationArgs,
  counts: MigrationCounts,
): Promise<string[]> {
  await tx.execute(sql`SELECT set_config('lock_timeout', '5s', true)`)
  await lockCompanyAccount(tx)
  await tx.execute(sql`LOCK TABLE transactions, pending_obligations IN SHARE ROW EXCLUSIVE MODE`)
  const balanceBefore = await computeCompanyAccountBalanceFromLedger(tx)

  await migrateUserAndProjects(tx, args, counts)

  const refusals: string[] = []
  await fillManagerSnapshots(tx, counts, refusals)
  await fillShareSnapshots(tx, counts, refusals)
  counts.refusedRows = refusals.length
  if (refusals.length > 0) {
    throw new MigrationAborted('REFUSED', `${refusals.length} row(s) refused`, counts, refusals)
  }

  counts.cashViaIncome = await countOf(tx, CASH_VIA_INCOME)
  counts.cashViaBatch = await countOf(tx, CASH_VIA_BATCH)
  const mismatched = await rowsOf<{ id: string }>(tx, CASH_MISMATCHES)
  if (mismatched.length > 0) {
    throw new MigrationAborted(
      'CASH_MISMATCH',
      `${mismatched.length} cash row(s) hold a snapshot other than their income or batch gives`,
      counts,
      mismatched.map((r) => `cash-mismatch transaction=${r.id}`),
    )
  }

  const mixed = await rowsOf<{ id: string }>(tx, MIXED_PAYOUT_REQUESTS)
  counts.mixedPayoutRequests = mixed.length

  const balanceAfter = await computeCompanyAccountBalanceFromLedger(tx)
  if (balanceAfter !== balanceBefore) {
    throw new MigrationAborted('BALANCE_CHANGED', 'company-account balance changed', counts, [
      'company-account balance changed inside the migration',
    ])
  }
  return mixed.map((r) => `mixed-payout-request id=${r.id}`)
}

/**
 * Runs the migration in one transaction (a savepoint when `db` is itself a transaction).
 * Throws `MigrationAborted` on any refusal, with nothing written.
 */
export async function runMigration(
  db: Db | DrizzleTx,
  args: MigrationArgs,
): Promise<MigrationResult> {
  const counts = emptyCounts()
  let details: string[] = []
  try {
    await db.transaction(async (tx) => {
      details = await runInTransaction(tx, args, counts)
      if (args.dryRun) throw new DryRunRollback()
    })
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error
  }
  return { dryRun: args.dryRun, counts, details }
}
