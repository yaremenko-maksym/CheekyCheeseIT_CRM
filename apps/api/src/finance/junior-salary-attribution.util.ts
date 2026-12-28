import { and, eq, inArray } from 'drizzle-orm'
import { projectAuditLog, projectMembers, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { NO_MANAGER } from './manager-share-snapshot.util'
import type { ManagerShareSnapshot } from './manager-share-snapshot.util'
import { resolveManagerShare } from './manager-share-resolver'
import { kyivPeriodMonth, LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
import { archivedAtBeforeRestore } from './salary-month.util'

/**
 * Manager-role plan PR 5c, AC 1: the one manager a junior's salary belongs to — the manager of
 * every ACTIVE project the junior is on. Two different managers, or a project with none next to
 * a managed one, is "mixed": no manager (owner-only until ADMIN sets it on the row).
 */
export function juniorSalaryManagerId(
  projects: readonly { status: string; managerId: string | null }[],
): string | null {
  const managerIds = new Set(projects.flatMap((p) => (p.status === 'ACTIVE' ? [p.managerId] : [])))
  const [only] = managerIds
  return managerIds.size === 1 ? (only ?? null) : null
}

/**
 * SPEC-M-3 / CR-L-2 (PR #1598): a membership counts for a salary month it overlaps, in Kyiv
 * months: it started in or before the month and is open or ended in or after it. A junior who
 * left a project during the month still counts it for that month.
 */
export function membershipCoversMonth(
  membership: { joinedAt: Date; leftAt: Date | null },
  salaryMonth: string,
): boolean {
  if (kyivPeriodMonth(membership.joinedAt) > salaryMonth) return false
  return membership.leftAt === null || kyivPeriodMonth(membership.leftAt) >= salaryMonth
}

/**
 * The projects that were archived for the whole of `salaryMonth` and have been restored since. A
 * restore clears `projects.archivedAt`, so the archive time comes from its log row. A month the
 * project was archived or restored in still counts, as `membershipCoversMonth` counts both ends.
 */
export async function projectsArchivedThroughMonth(
  conn: Pick<DrizzleTx, 'query'>,
  projectIds: readonly string[],
  salaryMonth: string,
): Promise<Set<string>> {
  if (projectIds.length === 0) return new Set()
  const restores = await conn.query.projectAuditLog.findMany({
    where: and(
      eq(projectAuditLog.action, 'project_unarchived'),
      inArray(projectAuditLog.targetId, [...projectIds]),
    ),
    columns: { targetId: true, changes: true, createdAt: true },
  })
  return new Set(
    restores.flatMap((restore) => {
      const archivedAt = archivedAtBeforeRestore(restore.changes)
      return archivedAt &&
        kyivPeriodMonth(archivedAt) < salaryMonth &&
        kyivPeriodMonth(restore.createdAt) > salaryMonth
        ? [restore.targetId]
        : []
    }),
  )
}

/**
 * AC 1: the manager share snapshot of a SALARY row, read on the insert's own transaction (the
 * #1578 concurrency design: READ COMMITTED, per-statement snapshots, best-effort CD-1).
 * Only a JUNIOR of a month after the legacy model gets one; HR and every other role, and every
 * legacy month, get the empty snapshot (no backfill). The percent is the manager's user default.
 */
export async function resolveJuniorSalaryAttribution(
  // Reads only: the insert's own transaction, or the pool for the MANAGER pre-check (SR-M-2).
  conn: Pick<DrizzleTx, 'query'>,
  receiverId: string,
  salaryMonth: string,
): Promise<ManagerShareSnapshot> {
  if (salaryMonth <= LEGACY_LAST_PERIOD_MONTH) return NO_MANAGER
  const receiver = await conn.query.users.findFirst({
    where: eq(users.id, receiverId),
    columns: { role: true },
  })
  if (receiver?.role !== 'JUNIOR') return NO_MANAGER

  // Every membership, filtered to the salary month (SPEC-M-3). The project's status and manager
  // carry no history, so they are read as they are now (backlog: membership/manager history).
  const memberships = await conn.query.projectMembers.findMany({
    where: eq(projectMembers.userId, receiverId),
    columns: { joinedAt: true, leftAt: true },
    with: { project: { columns: { id: true, status: true, managerId: true, archivedAt: true } } },
  })
  // An archived project ends its memberships too: the archive of a SENIOR leaves them open, and
  // a later archive of the junior closes them with its own, later time.
  const covering = memberships.flatMap(({ joinedAt, leftAt, project }) =>
    project &&
    [leftAt, project.archivedAt].every((end) =>
      membershipCoversMonth({ joinedAt, leftAt: end }, salaryMonth),
    )
      ? [project]
      : [],
  )
  const archivedThen = await projectsArchivedThroughMonth(
    conn,
    covering.map((p) => p.id),
    salaryMonth,
  )
  const managerId = juniorSalaryManagerId(covering.filter((p) => !archivedThen.has(p.id)))
  if (!managerId) return NO_MANAGER

  const manager = await conn.query.users.findFirst({
    where: eq(users.id, managerId),
    columns: { managerSharePercent: true, archivedAt: true, role: true },
  })
  const resolved = resolveManagerShare({
    project: { managerId, managerSharePercentOverride: null },
    manager: manager ?? null,
    // Stryker disable next-line ArrayDeclaration: equivalent — resolveManagerShare reads only `managerSharePercentOverride` of a team, absent on any injected element.
    teams: [],
  })
  return {
    managerId: resolved.managerId,
    managerSharePercent: resolved.percent,
    managerSharePercentSource: resolved.source,
  }
}
