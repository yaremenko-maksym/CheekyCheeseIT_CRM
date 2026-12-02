import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { teamMembers, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { resolveManagerShare } from './manager-share-resolver'
import type { ResolvedManagerShare } from './manager-share-resolver'

/** The three `transactions` columns of the manager share snapshot, ready to spread into a write. */
export type ManagerShareSnapshot = {
  managerId: string | null
  managerSharePercent: number | null
  managerSharePercentSource: ResolvedManagerShare['source']
}

export type ManagerShareSnapshotProject = {
  managerId: string | null | undefined
  managerSharePercentOverride: number | null | undefined
  seniorId: string | null
  dropId: string | null | undefined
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
 * Relational query API (`query.*`), like `findActiveTeamsForUser`, so the writers' mocked specs
 * stay valid; a project without a manager runs no query at all.
 */
export async function resolveManagerShareSnapshot(
  conn: DatabaseService['db'] | DrizzleTx,
  project: ManagerShareSnapshotProject,
): Promise<ManagerShareSnapshot> {
  const managerId = project.managerId
  if (!managerId) return NO_MANAGER

  const memberIds = [project.seniorId, project.dropId].filter((id): id is string => !!id)
  const [manager, memberships] = await Promise.all([
    conn.query.users.findFirst({
      where: eq(users.id, managerId),
      columns: { managerSharePercent: true },
    }),
    memberIds.length
      ? conn.query.teamMembers.findMany({
          where: and(inArray(teamMembers.userId, memberIds), isNull(teamMembers.leftAt)),
          with: { team: true },
        })
      : [],
  ])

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
