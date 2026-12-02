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
  if (!managerId) {
    return { managerId: null, managerSharePercent: null, managerSharePercentSource: null }
  }

  const manager = await conn.query.users.findFirst({
    // Stryker disable next-line ObjectLiteral,ArrayDeclaration: the `where` / `columns` shape is unobservable from a mocked unit double (a `vi.fn()` returns its canned row whatever the filter); the real filter is exercised by manager-share-setters.integration.spec.ts against Postgres.
    where: eq(users.id, managerId),
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: same — column projection, integration-only.
    columns: { managerSharePercent: true },
  })

  const memberIds = [project.seniorId, project.dropId].filter((id): id is string => !!id)
  const memberships = memberIds.length
    ? await conn.query.teamMembers.findMany({
        // Stryker disable next-line ObjectLiteral,ArrayDeclaration: membership filter shape, integration-only (see above).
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
