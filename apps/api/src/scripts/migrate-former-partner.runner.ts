/**
 * Former-partner migration — the database run (manager-role plan PR 10, spec §6.3-6.7).
 *
 * ONE transaction, in this order (task AC 1-5):
 *   0. lock_timeout 5s, statement_timeout 30s; an EXCLUSIVE lock on `transactions` /
 *      `pending_obligations` (live writers and `FOR UPDATE` wait, plain reads do not), THEN the
 *      company-account advisory lock; the company balance is read.
 *   1. Preflight on the locked user, legacy-partner and project rows, then the user becomes MANAGER with
 *      `adminUntil` in ONE statement (no window where the user is ADMIN with `adminUntil`
 *      set) and the four projects get the user as manager at 50 %.
 *   2. Every new-period row (`periodMonth > '2026-11'`) still without a snapshot gets it from the
 *      same resolvers a new write uses, read against the state set in step 1; per-income IOUs are
 *      checked; cash rows take their income's / batch's manager snapshot (12-07 backfill logic,
 *      except that a batch whose incomes disagree on the manager or the share is listed, not
 *      stamped). A manager with a NULL percent is written only where the API itself writes one
 *      (the resolver's pass-through, an income's own snapshot); every such row is counted and
 *      listed (`managerUnknownCut`).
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
import {
  MigrationAborted,
  type MigrationArgs,
  type MigrationCounts,
} from './migrate-former-partner.cli'
import {
  ADMIN_UNTIL,
  SNAPSHOT_INCOME_TYPES,
  iouDisagreement,
  managerSnapshotAction,
  preflight,
  resolveIncomeCuts,
  type CutLoaders,
  type CutPerson,
  type CutProject,
  type IouRow,
  type SnapshotIncomeType,
} from './migrate-former-partner.rules'

type Db = DatabaseService['db']

/** Spec §6.4: the former partner's manager share and the projects' override. */
export const MANAGER_SHARE_PERCENT = 50

class DryRunRollback extends Error {}

export interface MigrationResult {
  dryRun: boolean
  counts: MigrationCounts
  details: readonly string[]
}

/** A lock the run cannot take within this fails it (55P03) with nothing written. */
const LOCK_TIMEOUT = '5s'
/**
 * Per statement, not per run (57014 on expiry). The largest statement is one set-based UPDATE
 * over the new-period rows, milliseconds at today's volume; 30 s caps how long a runaway
 * statement can hold the table locks every live finance write waits on.
 */
const STATEMENT_TIMEOUT = '30s'

const emptyCounts = (): MigrationCounts => ({
  userUpdated: 0,
  projectsUpdated: 0,
  managerSnapshots: 0,
  shareSnapshots: 0,
  cashViaIncome: 0,
  cashViaBatch: 0,
  cashBatchShareConflicts: 0,
  cashBatchManagerConflicts: 0,
  managerUnknownCut: 0,
  mixedPayoutRequests: 0,
  refusedRows: 0,
})

// Every literal below is a constant of this module, never input; ids go through bound parameters.
const NEW_PERIOD = sql.raw(`'${LEGACY_LAST_PERIOD_MONTH}'`)
const IOU_TYPES = sql`('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')`
const HAS_OBLIGATION = sql`EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)`

/**
 * The stamped rows: their count, and those left with a manager but a NULL percent (an unknown cut,
 * copied as the API holds it). Ids are text: node-postgres parses a text[] but not a uuid[].
 */
const STAMPED = sql`
  SELECT count(*)::int AS n,
         coalesce(array_agg(id::text ORDER BY id) FILTER (WHERE manager_share_percent IS NULL),
                  '{}') AS unknown_cut
    FROM updated`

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
       AND t.deleted_at IS NULL
       AND i.deleted_at IS NULL
       AND t.manager_id IS NULL
       AND i.manager_id IS NOT NULL
       AND t.type IN ${IOU_TYPES}
       AND ${HAS_OBLIGATION}
    RETURNING t.id, t.manager_share_percent
  )
  ${STAMPED}`

/**
 * 12-07 backfill: the batch snapshot of each payout request whose live incomes are all after the
 * cutoff (a batch with a November income is old-model: no manager, design §4.4a).
 *   bm — per request: the manager and share its incomes agree on, and whether they agree.
 *   bc — every new-period batch-sized cash row of such a request.
 *   br — the rows to stamp: one manager on every income and one share. Unlike the 12-07 backfill
 *        and the live `batchManagerSnapshot`, a batch whose incomes disagree on the share is NOT
 *        stamped here (SO-1): no conflicting batch is stamped; it is listed instead
 *        (BATCH_CONFLICTS). A batch whose incomes agree on one manager with a NULL percent IS
 *        stamped with that NULL, as the live batch stamp does, and the row is listed as an
 *        unknown cut (STAMPED).
 */
const BATCH_ROWS = sql`
  bm AS (
    SELECT i.payout_request_id AS request_id,
           (array_agg(i.manager_id))[1] AS manager_id,
           (array_agg(i.manager_share_percent))[1] AS manager_share_percent,
           (array_agg(i.manager_share_percent_source))[1] AS manager_share_percent_source,
           bool_and(i.period_month > ${NEW_PERIOD}) AS all_after_cutoff,
           bool_or(i.manager_id IS NULL) AS has_unmanaged,
           count(DISTINCT i.manager_id) AS managers,
           count(DISTINCT coalesce(i.manager_share_percent::text, '-') || '|' ||
                          coalesce(i.manager_share_percent_source, '-')) AS shares
      FROM transactions i
     WHERE i.payout_request_id IS NOT NULL
       AND i.deleted_at IS NULL
       AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
       AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
     GROUP BY i.payout_request_id
  ),
  bc AS (
    SELECT t.id, t.manager_id AS row_manager_id, b.request_id, b.manager_id,
           b.manager_share_percent, b.manager_share_percent_source,
           b.has_unmanaged, b.managers, b.shares
      FROM transactions t
      JOIN bm b
        ON b.request_id = coalesce(
             t.payout_request_id,
             (SELECT o.payout_request_id FROM pending_obligations o
               WHERE o.source_transaction_id = t.id LIMIT 1))
     WHERE b.all_after_cutoff
       AND t.period_month > ${NEW_PERIOD}
       AND t.deleted_at IS NULL
       AND t.source_income_transaction_id IS NULL
       AND (t.type IN ('PAYOUT', 'PAYOUT_CONFIRMED') OR (t.type IN ${IOU_TYPES} AND ${HAS_OBLIGATION}))
  ),
  br AS (
    SELECT id, manager_id, manager_share_percent, manager_share_percent_source
      FROM bc
     WHERE managers = 1 AND NOT has_unmanaged AND shares = 1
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
    RETURNING t.id, t.manager_share_percent
  )
  ${STAMPED}`

/** 12-07 backfill, verify: every row of both sets holds the snapshot its source gives. */
const CASH_MISMATCHES = sql`
  WITH ${BATCH_ROWS}
  SELECT t.id
    FROM transactions t
    JOIN transactions i ON i.id = t.source_income_transaction_id
   WHERE t.period_month > ${NEW_PERIOD}
     AND t.deleted_at IS NULL
     AND i.deleted_at IS NULL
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

/**
 * SO-1 / SO-2: the batches the run leaves unstamped although their incomes are all after the
 * cutoff, while a cash row of theirs still has no manager. `manager` = the incomes name two
 * managers, or one manager and none; `share` = one manager, two shares. Listed, never aborted.
 */
const BATCH_CONFLICTS = sql`
  WITH ${BATCH_ROWS}
  SELECT DISTINCT request_id AS id,
         CASE WHEN managers > 1 OR has_unmanaged THEN 'manager' ELSE 'share' END AS kind
    FROM bc
   WHERE row_manager_id IS NULL
     AND managers > 0
     AND (managers > 1 OR has_unmanaged OR shares <> 1)
   ORDER BY kind, id`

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

/** Runs a cash stamp; its unknown-cut rows join `unknownCut`. Returns how many rows it stamped. */
async function stampCash(
  tx: DrizzleTx,
  query: ReturnType<typeof sql>,
  unknownCut: string[],
): Promise<number> {
  const [row] = await rowsOf<{ n: number; unknown_cut: string[] }>(tx, query)
  unknownCut.push(...row!.unknown_cut)
  return row!.n
}

/** Step 1: preflight on locked rows, then the user and project updates. */
async function migrateUserAndProjects(
  tx: DrizzleTx,
  args: MigrationArgs,
  counts: MigrationCounts,
): Promise<void> {
  const [target] = await tx.select().from(users).where(eq(users.id, args.userId)).for('update')
  // Locked (SR-L-2): no API edit or archive of a legacy partner lands before the commit. No API
  // path makes a user ADMIN (the ADMIN pool is fixed), so the set cannot grow either.
  const partners = await tx
    .select({ id: users.id, role: users.role, adminUntil: users.adminUntil })
    .from(users)
    .where(sql`${users.role} = 'ADMIN' OR ${users.adminUntil} IS NOT NULL`)
    .orderBy(users.id)
    .for('update')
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
  unknownCut: string[],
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
    if (action === 'APPLY_UNKNOWN_CUT') unknownCut.push(row.id)
    await tx
      .update(transactions)
      .set({ ...resnapshot!.patch, updatedAt: new Date() })
      .where(eq(transactions.id, row.id))
    counts.managerSnapshots++
  }
}

/** Created after step 1, so a cached user is the state the run itself set (CR-L-5). */
function cutLoaders(tx: DrizzleTx): CutLoaders {
  const people = new Map<string, CutPerson | undefined>()
  return {
    person: async (id) => {
      if (id === null) return undefined
      if (!people.has(id)) {
        people.set(
          id,
          await tx.query.users.findFirst({
            where: eq(users.id, id),
            columns: { id: true, role: true, seniorSharePercent: true, dropSharePercent: true },
          }),
        )
      }
      return people.get(id)
    },
    seniorShare: (project, senior) =>
      resolveSeniorShareSnapshot(tx as unknown as Db, project, senior),
  }
}

/** The live per-income IOUs of every given income, in one query (CR-L-5). */
export async function loadIous(
  tx: DrizzleTx,
  incomeIds: readonly string[],
): Promise<Map<string, IouRow[]>> {
  const byIncome = new Map<string, IouRow[]>()
  if (incomeIds.length === 0) return byIncome
  const rows = await tx
    .select({
      incomeId: transactions.sourceIncomeTransactionId,
      type: transactions.type,
      amount: transactions.amount,
      seniorSharePercent: transactions.seniorSharePercent,
      dropSharePercent: transactions.dropSharePercent,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.sourceIncomeTransactionId, [...incomeIds]),
        isNull(transactions.deletedAt),
        inArray(transactions.type, [
          'SENIOR_PENDING_PAYOUT',
          'DROP_PENDING_PAYOUT',
          'SENIOR_INCOME',
          'PAYOUT_DROP',
        ]),
      ),
    )
  for (const r of rows) {
    if (r.incomeId === null) continue
    const senior = r.type === 'SENIOR_PENDING_PAYOUT' || r.type === 'SENIOR_INCOME'
    const list = byIncome.get(r.incomeId) ?? []
    list.push({
      kind: senior ? 'SENIOR' : 'DROP',
      amount: r.amount,
      percent: senior ? r.seniorSharePercent : r.dropSharePercent,
    })
    byIncome.set(r.incomeId, list)
  }
  return byIncome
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
  const iousByIncome = await loadIous(
    tx,
    incomes.map((income) => income.id),
  )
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
    const kind = iouDisagreement(income.amount, { senior, drop }, iousByIncome.get(income.id) ?? [])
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
  await tx.execute(
    sql`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true),
               set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`,
  )
  // Tables first, EXCLUSIVE (SR-M-1): it also conflicts with the ROW SHARE a `SELECT … FOR UPDATE`
  // takes, so a writer that row-locks before the company-account lock holds no row we touch.
  await tx.execute(sql`LOCK TABLE transactions, pending_obligations IN EXCLUSIVE MODE`)
  await lockCompanyAccount(tx)
  const balanceBefore = await computeCompanyAccountBalanceFromLedger(tx)

  await migrateUserAndProjects(tx, args, counts)

  const unknownCut: string[] = []
  await fillManagerSnapshots(tx, counts, unknownCut)
  const refusals: string[] = []
  await fillShareSnapshots(tx, counts, refusals)
  counts.refusedRows = refusals.length
  if (refusals.length > 0) {
    throw new MigrationAborted('REFUSED', `${refusals.length} row(s) refused`, counts, refusals)
  }

  counts.cashViaIncome = await stampCash(tx, CASH_VIA_INCOME, unknownCut)
  counts.cashViaBatch = await stampCash(tx, CASH_VIA_BATCH, unknownCut)
  counts.managerUnknownCut = unknownCut.length
  const mismatched = await rowsOf<{ id: string }>(tx, CASH_MISMATCHES)
  if (mismatched.length > 0) {
    throw new MigrationAborted(
      'CASH_MISMATCH',
      `${mismatched.length} cash row(s) hold a snapshot other than their income or batch gives`,
      counts,
      mismatched.map((r) => `cash-mismatch transaction=${r.id}`),
    )
  }

  const conflicts = await rowsOf<{ id: string; kind: 'manager' | 'share' }>(tx, BATCH_CONFLICTS)
  counts.cashBatchManagerConflicts = conflicts.filter((c) => c.kind === 'manager').length
  counts.cashBatchShareConflicts = conflicts.filter((c) => c.kind === 'share').length

  const mixed = await rowsOf<{ id: string }>(tx, MIXED_PAYOUT_REQUESTS)
  counts.mixedPayoutRequests = mixed.length

  const balanceAfter = await computeCompanyAccountBalanceFromLedger(tx)
  if (balanceAfter !== balanceBefore) {
    throw new MigrationAborted('BALANCE_CHANGED', 'company-account balance changed', counts, [
      'company-account balance changed inside the migration',
    ])
  }
  return [
    ...mixed.map((r) => `mixed-payout-request id=${r.id}`),
    ...conflicts.map((c) => `batch-${c.kind}-conflict ${c.id}`),
    ...unknownCut.map((txId) => `manager-unknown-cut ${txId}`),
  ]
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
