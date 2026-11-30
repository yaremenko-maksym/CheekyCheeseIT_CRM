import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { projectMembers, projects, teamMembers, teams, users } from '../database/schema'

/**
 * A MANAGER's scope (manager-role plan PR 3, design §5), as id sets.
 *
 * - `projectIds`: every project with `projects.managerId = me` (archived and draft included; the
 *   caller's own filters decide what of it to show). Nothing else: not a project of a senior in
 *   my team.
 * - `teamIds`: every team with `teams.managerId = me`. His own `team_members` row grants nothing
 *   (`TEAMMATE_ROLES` excludes MANAGER).
 * - `readableUserIds`: the active members (`leftAt IS NULL`) of my non-archived teams, plus the
 *   senior, the drop and the active members of my non-archived projects. Himself excluded.
 */
export type ManagerScope = {
  projectIds: Set<string>
  teamIds: Set<string>
  readableUserIds: Set<string>
}

export async function getManagerScope(
  db: DatabaseService,
  managerId: string,
): Promise<ManagerScope> {
  const [myProjects, myTeams] = await Promise.all([
    db.db
      .select({
        id: projects.id,
        seniorId: projects.seniorId,
        dropId: projects.dropId,
        archivedAt: projects.archivedAt,
      })
      .from(projects)
      .where(eq(projects.managerId, managerId)),
    db.db
      .select({ id: teams.id, archivedAt: teams.archivedAt })
      .from(teams)
      .where(eq(teams.managerId, managerId)),
  ])
  const liveProjects = myProjects.filter((p) => !p.archivedAt)
  const liveTeamIds = myTeams.filter((t) => !t.archivedAt).map((t) => t.id)
  const liveProjectIds = liveProjects.map((p) => p.id)

  const [teamRows, memberRows] = await Promise.all([
    liveTeamIds.length
      ? db.db
          .select({ userId: teamMembers.userId })
          .from(teamMembers)
          .where(and(inArray(teamMembers.teamId, liveTeamIds), isNull(teamMembers.leftAt)))
      : Promise.resolve([]),
    liveProjectIds.length
      ? db.db
          .select({ userId: projectMembers.userId })
          .from(projectMembers)
          .where(
            and(inArray(projectMembers.projectId, liveProjectIds), isNull(projectMembers.leftAt)),
          )
      : Promise.resolve([]),
  ])

  const readable = new Set<string>()
  for (const r of teamRows) readable.add(r.userId)
  for (const r of memberRows) readable.add(r.userId)
  for (const p of liveProjects) {
    readable.add(p.seniorId)
    if (p.dropId) readable.add(p.dropId)
  }
  readable.delete(managerId)

  return {
    projectIds: new Set(myProjects.map((p) => p.id)),
    teamIds: new Set(myTeams.map((t) => t.id)),
    readableUserIds: readable,
  }
}

/**
 * Design §5 "exclusively mine": the user has at least one active tie (an active membership of a
 * non-archived team; or a non-archived project where he is the senior, the drop or an active
 * member) and every one of them is in my scope; or he has none and I created him. An ADMIN or a
 * MANAGER target is never mine.
 */
export async function isExclusivelyMine(
  db: DatabaseService,
  managerId: string,
  userId: string,
): Promise<boolean> {
  const [target] = await db.db
    .select({ role: users.role, createdById: users.createdById })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  if (!target || target.role === 'ADMIN' || target.role === 'MANAGER') return false

  const [teamTies, ownedProjects, memberProjects] = await Promise.all([
    db.db
      .select({ managerId: teams.managerId })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(
        and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt), isNull(teams.archivedAt)),
      ),
    db.db
      .select({ managerId: projects.managerId })
      .from(projects)
      .where(
        and(
          or(eq(projects.seniorId, userId), eq(projects.dropId, userId)),
          isNull(projects.archivedAt),
        ),
      ),
    db.db
      .select({ managerId: projects.managerId })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          eq(projectMembers.userId, userId),
          isNull(projectMembers.leftAt),
          isNull(projects.archivedAt),
        ),
      ),
  ])
  const ties = [...teamTies, ...ownedProjects, ...memberProjects]
  if (ties.length === 0) return target.createdById === managerId
  return ties.every((t) => t.managerId === managerId)
}

/**
 * Design §5 "Assignment": a new project of a team's senior / drop gets that team's manager. The
 * managers of the non-archived teams the senior and the drop are active members of; exactly one
 * distinct manager is the answer, none or two different ones give NULL (ADMIN assigns).
 */
export async function resolveTeamManagerId(
  conn: DatabaseService['db'] | DrizzleTx,
  userIds: (string | null | undefined)[],
): Promise<string | null> {
  const ids = userIds.filter((id): id is string => !!id)
  if (!ids.length) return null
  const rows = await conn
    .selectDistinct({ managerId: teams.managerId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(
      and(
        inArray(teamMembers.userId, ids),
        isNull(teamMembers.leftAt),
        isNull(teams.archivedAt),
        isNotNull(teams.managerId),
      ),
    )
  return rows.length === 1 ? (rows[0]?.managerId ?? null) : null
}
