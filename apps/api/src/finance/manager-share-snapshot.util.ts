import { and, eq, inArray, isNull } from 'drizzle-orm'
import { projects, teamMembers, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { resolveManagerShare } from './manager-share-resolver'
import type { ResolvedManagerShare } from './manager-share-resolver'

/** The three `transactions` columns of the manager share snapshot, ready to spread into a write. */
export type ManagerShareSnapshot = {
  managerId: string | null
  managerSharePercent: number | null
  managerSharePercentSource: ResolvedManagerShare['source']
}

/** The snapshot of an income with no manager. */
export const NO_MANAGER: ManagerShareSnapshot = {
  managerId: null,
  managerSharePercent: null,
  managerSharePercentSource: null,
}

/**
 * Manager-role plan PR 5a: loads what `resolveManagerShare` needs for one project and returns
 * the snapshot columns every income insert writes. The manager is `projects.managerId` only.
 * TEAM level: the live teams (not archived, membership not left) of the project's senior and
 * drop whose manager is the project's manager, each counted once — the same linkage that seeds
 * `projects.managerId` (`resolveTeamManagerId`).
 *
 * Concurrency design (#1578): `conn` is the insert's own transaction, so the project row, the
 * manager's role / `archivedAt` and every percent are read inside it — at READ COMMITTED, so
 * each statement sees its own snapshot, not one consistent snapshot across the reads. A setter
 * or reassignment committing between them, or before the insert commits, is the accepted
 * best-effort CD-1. The reads run one after another: a transaction client runs one query at a
 * time.
 *
 * Relational query API (`query.*`), like `findActiveTeamsForUser`, so the writers' mocked specs
 * stay valid; a project without a manager runs no further query.
 */
export async function resolveManagerShareSnapshot(
  conn: DrizzleTx,
  projectId: string | null,
): Promise<ManagerShareSnapshot> {
  if (!projectId) return NO_MANAGER
  const project = await conn.query.projects.findFirst({
    where: eq(projects.id, projectId),
    columns: { managerId: true, managerSharePercentOverride: true, seniorId: true, dropId: true },
  })
  const managerId = project?.managerId
  if (!project || !managerId) return NO_MANAGER

  const manager = await conn.query.users.findFirst({
    where: eq(users.id, managerId),
    columns: { managerSharePercent: true, archivedAt: true, role: true },
  })
  const memberIds = [project.seniorId, project.dropId].filter((id): id is string => !!id)
  const memberships = memberIds.length
    ? await conn.query.teamMembers.findMany({
        where: and(inArray(teamMembers.userId, memberIds), isNull(teamMembers.leftAt)),
        with: { team: true },
      })
    : []

  const teams = new Map<string, { managerSharePercentOverride: number | null }>()
  for (const { team } of memberships) {
    if (team.archivedAt === null && team.managerId === managerId) teams.set(team.id, team)
  }

  const resolved = resolveManagerShare({
    project: { managerId, managerSharePercentOverride: project.managerSharePercentOverride },
    manager: manager ?? null,
    teams: [...teams.values()],
  })
  return {
    managerId: resolved.managerId,
    managerSharePercent: resolved.percent,
    managerSharePercentSource: resolved.source,
  }
}
