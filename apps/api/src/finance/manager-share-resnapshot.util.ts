import { managerSharePercentSourceSchema } from '@crm/shared'
import type { DrizzleTx } from '../database/types'
import { resolveJuniorSalaryAttribution } from './junior-salary-attribution.util'
import {
  NO_MANAGER,
  resolveManagerShareSnapshot,
  type ManagerShareSnapshot,
} from './manager-share-snapshot.util'

/** The transaction types whose writers stamp the manager share snapshot (PR 5a, AC 2). */
const SNAPSHOT_TYPES: ReadonlySet<string> = new Set([
  'SENIOR_INCOME',
  'DROP_INCOME',
  'ADMIN_INCOME',
])

export type ManagerShareResnapshot = {
  /** Spread into the edit's UPDATE. */
  patch: ManagerShareSnapshot
  /** Old and new, for the edit's `transaction_audit_log` row. */
  audit: { before: ManagerShareSnapshot; after: ManagerShareSnapshot }
}

/**
 * Manager-role plan PR 5a, AC 4: an ADMIN edit re-snapshots the manager share only when it moves
 * an income row to another project or moves its `periodMonth` across the cutoff; every other edit
 * keeps the stored snapshot (AC 3: a reassignment or a changed percent never rewrites a row by
 * itself). Returns `null` when nothing is re-snapshotted. The new snapshot is resolved from the
 * project as it is now, on `conn`: the edit's own transaction (CR-L-2 / SR-L-1, #1578).
 *
 * No edit path changes `projectId` today; `projectId` is accepted so the rule has one home when
 * one does. The PR 7a clause (the income's IOU and cash rows) is not handled here.
 *
 * PR 5c: a PROJECT-scope EXPENSE follows the same project rule. A SALARY moved across the cutoff
 * is re-derived from the junior's projects for its (new) salary month. A MANAGER_SETTLEMENT keeps
 * the manager ADMIN set on it; GENERAL and legacy expenses carry none.
 */
export async function resnapshotManagerShare(
  conn: DrizzleTx,
  row: {
    type: string
    projectId: string | null
    managerId: string | null
    managerSharePercent: number | null
    managerSharePercentSource: string | null
    expenseScope?: string | null | undefined
    receiverId?: string | null | undefined
    salaryMonth?: string | null | undefined
  },
  change: {
    projectId?: string | null | undefined
    periodMonthMoved: boolean
    /** The edited salary month; absent = unchanged. */
    salaryMonth?: string | undefined
  },
): Promise<ManagerShareResnapshot | null> {
  let after: ManagerShareSnapshot
  if (row.type === 'SALARY') {
    if (!change.periodMonthMoved) return null
    const salaryMonth = change.salaryMonth ?? row.salaryMonth
    after =
      row.receiverId && salaryMonth
        ? await resolveJuniorSalaryAttribution(conn, row.receiverId, salaryMonth)
        : NO_MANAGER
  } else {
    const isProjectExpense = row.type === 'EXPENSE' && row.expenseScope === 'PROJECT'
    if (!SNAPSHOT_TYPES.has(row.type) && !isProjectExpense) return null
    const projectMoved = change.projectId !== undefined && change.projectId !== row.projectId
    if (!projectMoved && !change.periodMonthMoved) return null
    const projectId = projectMoved ? change.projectId : row.projectId
    after = await resolveManagerShareSnapshot(conn, projectId ?? null)
  }
  // The column is a varchar; a value outside the enum is recorded as unknown, never cast.
  const source = managerSharePercentSourceSchema.safeParse(row.managerSharePercentSource)
  const before: ManagerShareSnapshot = {
    managerId: row.managerId,
    managerSharePercent: row.managerSharePercent,
    managerSharePercentSource: source.success ? source.data : null,
  }
  return { patch: after, audit: { before, after } }
}
