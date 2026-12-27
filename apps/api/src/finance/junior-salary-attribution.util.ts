import { eq } from 'drizzle-orm'
import { projectMembers, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { NO_MANAGER } from './manager-share-snapshot.util'
import type { ManagerShareSnapshot } from './manager-share-snapshot.util'
import { resolveManagerShare } from './manager-share-resolver'
import { kyivPeriodMonth, LEGACY_LAST_PERIOD_MONTH } from './period-month.util'

/**
 * Manager-role plan PR 5c, AC 1: the one manager a junior's salary belongs to — the manager of
 * every ACTIVE project the junior is on. Two different managers, or a project with none next to
 * a managed one, is "mixed": no manager (owner-only until ADMIN sets it on the row).
 */
export function juniorSalaryManagerId(
  // A membership whose project is gone (null) counts as no project.
  projects: readonly ({ status: string; managerId: string | null } | null)[],
): string | null {
  const managerIds = new Set(projects.flatMap((p) => (p?.status === 'ACTIVE' ? [p.managerId] : [])))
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
 * AC 2: `monthlySalary`, unless every counted project carries the same `juniorSalaryOverride`
 * (compared as numbers: `800` and `800.00` agree). An override on one project and none, or
 * another, on the next differs: the row takes `monthlySalary` and is flagged for ADMIN.
 */
export function resolveJuniorSalaryAmount(
  monthlySalary: string | null,
  overrides: readonly (string | null)[],
): { amount: string | null; conflict: boolean } {
  const distinct = new Set(overrides.map((o) => (o === null ? null : Number(o))))
  const [first] = overrides
  if (distinct.size === 1 && first != null) return { amount: first, conflict: false }
  return { amount: monthlySalary, conflict: distinct.size > 1 }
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
    with: { project: { columns: { status: true, managerId: true, archivedAt: true } } },
  })
  // An archived project ends its memberships too: the archive of a SENIOR leaves them open, and
  // a later archive of the junior closes them with its own, later time.
  const managerId = juniorSalaryManagerId(
    memberships
      .filter(({ joinedAt, leftAt, project }) =>
        [leftAt, project?.archivedAt ?? null].every((end) =>
          membershipCoversMonth({ joinedAt, leftAt: end }, salaryMonth),
        ),
      )
      .map((m) => m.project),
  )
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
