import { eq } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { projects } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import {
  resolveManagerShareSnapshot,
  type ManagerShareSnapshot,
} from './manager-share-snapshot.util'

/** The transaction types whose writers stamp the manager share snapshot (PR 5a, AC 2). */
const SNAPSHOT_TYPES: ReadonlySet<string> = new Set([
  'SENIOR_INCOME',
  'DROP_INCOME',
  'ADMIN_INCOME',
])

const NO_MANAGER: ManagerShareSnapshot = {
  managerId: null,
  managerSharePercent: null,
  managerSharePercentSource: null,
}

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
 * project as it is now.
 *
 * No edit path changes `projectId` today; `projectId` is accepted so the rule has one home when
 * one does. The PR 7a clause (the income's IOU and cash rows) is not handled here.
 */
export async function resnapshotManagerShare(
  conn: DatabaseService['db'] | DrizzleTx,
  row: {
    type: string
    projectId: string | null
    managerId: string | null
    managerSharePercent: number | null
    managerSharePercentSource: string | null
  },
  change: { projectId?: string | null | undefined; periodMonthMoved: boolean },
): Promise<ManagerShareResnapshot | null> {
  if (!SNAPSHOT_TYPES.has(row.type)) return null
  const projectMoved = change.projectId !== undefined && change.projectId !== row.projectId
  if (!projectMoved && !change.periodMonthMoved) return null

  const projectId = projectMoved ? change.projectId : row.projectId
  const project = projectId
    ? await conn.query.projects.findFirst({
        // Stryker disable next-line ObjectLiteral: the `where` shape is unobservable from a mocked unit double (a `vi.fn()` returns its canned row whatever the filter); the real filter is exercised by the admin-edit integration spec against Postgres.
        where: eq(projects.id, projectId),
      })
    : undefined
  const after = project ? await resolveManagerShareSnapshot(conn, project) : NO_MANAGER
  const before: ManagerShareSnapshot = {
    managerId: row.managerId,
    managerSharePercent: row.managerSharePercent,
    managerSharePercentSource:
      row.managerSharePercentSource as ManagerShareSnapshot['managerSharePercentSource'],
  }
  return { patch: after, audit: { before, after } }
}
