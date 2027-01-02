import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { ArchiveImpact, ArchivePendingTransaction } from '@crm/shared'
import type { ScopeDb } from '../common/manager-scope'
import { projectMembers, projects, teamMembers, teams, users, type User } from '../database/schema'
import { dropTeamIdOf, seniorRegularTeamId } from './team-lookup.util'

type Db = ScopeDb['db']

/** The active HRs of a team: the archive previews name this number as HR, so nobody else counts. */
async function activeHrCount(db: Db, teamId: string): Promise<number> {
  const hrs = await db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), eq(users.role, 'HR')))
  return hrs.length
}

/**
 * What the archive of `user` would change, by role. It checks no access:
 * `UserArchiveService.getArchiveImpact` does, before it reads the money in `pendingTransactions`.
 */
export async function buildArchiveImpact(
  db: Db,
  user: Pick<User, 'id' | 'role'>,
  pendingTransactions: ArchivePendingTransaction[],
): Promise<ArchiveImpact> {
  const { id } = user
  if (user.role === 'SENIOR') {
    // Find senior's team via team_members.
    // Review round 3 on PR #1559 (SO-R2-3): the same team the archive cascade archives.
    const seniorTeamId = await seniorRegularTeamId(db, id, false)
    let teamName: string | null = null
    let hrAccountantsOnTeam = 0
    if (seniorTeamId) {
      const team = await db.query.teams.findFirst({
        where: eq(teams.id, seniorTeamId),
      })
      teamName = team?.name ?? null
      hrAccountantsOnTeam = await activeHrCount(db, seniorTeamId)
    }
    const seniorProjects = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.seniorId, id), isNull(projects.archivedAt)))
    const projectIds = seniorProjects.map((p) => p.id)
    let juniorsAffected = 0
    if (projectIds.length > 0) {
      const activeJuniors = await db
        .select({ userId: projectMembers.userId })
        .from(projectMembers)
        .where(and(inArray(projectMembers.projectId, projectIds), isNull(projectMembers.leftAt)))
      juniorsAffected = activeJuniors.length
    }
    return {
      type: 'user',
      role: 'SENIOR',
      isPaired: true,
      teamName,
      projectsCount: seniorProjects.length,
      projectNames: seniorProjects.map((p) => p.name),
      juniorsAffected,
      hrAccountantsOnTeam,
      pendingTransactions,
    }
  }

  // A MANAGER's active team rows end on archive (same as HR), so the preview counts them.
  if (user.role === 'HR' || user.role === 'MANAGER') {
    const memberships = await db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .where(and(eq(teamMembers.userId, id), isNull(teamMembers.leftAt)))
    return { type: 'user', role: user.role, teamsCount: memberships.length, pendingTransactions }
  }

  if (user.role === 'JUNIOR') {
    const memberships = await db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(and(eq(projectMembers.userId, id), isNull(projectMembers.leftAt)))
    return {
      type: 'user',
      role: 'JUNIOR',
      projectsCount: memberships.length,
      pendingTransactions,
    }
  }

  if (user.role === 'DROP') {
    // Drop role - phase 1: archive impact mirrors SENIOR pair behavior.
    // teamName + projectsCount come from the drop's team + drop-projects.
    // Review round 3 on PR #1559 (SO-R2-6): the same drop-team lookup as the archive cascade.
    const dropTeamId = await dropTeamIdOf(db, id)
    let teamName: string | null = null
    let hrAccountantsOnTeam = 0
    let detachedSeniorName: string | null = null
    if (dropTeamId) {
      const team = await db.query.teams.findFirst({
        where: eq(teams.id, dropTeamId),
      })
      teamName = team?.name ?? null
      hrAccountantsOnTeam = await activeHrCount(db, dropTeamId)
      // PR #1798, CR-L-2: the senior the cascade detaches, as the team-side preview names them.
      // All of them: an HR of the team made a SENIOR by a role change is a second one.
      const seniorRows = await db
        .select({ displayName: users.displayName })
        .from(teamMembers)
        .innerJoin(users, eq(users.id, teamMembers.userId))
        .where(
          and(
            eq(teamMembers.teamId, dropTeamId),
            eq(users.role, 'SENIOR'),
            isNull(teamMembers.leftAt),
          ),
        )
      detachedSeniorName = seniorRows.map((row) => row.displayName).join(', ') || null
    }
    const dropProjects = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.dropId, id), isNull(projects.archivedAt)))
    const dropProjectIds = dropProjects.map((p) => p.id)
    let juniorsAffected = 0
    if (dropProjectIds.length > 0) {
      const activeJuniors = await db
        .select({ userId: projectMembers.userId })
        .from(projectMembers)
        .where(
          and(inArray(projectMembers.projectId, dropProjectIds), isNull(projectMembers.leftAt)),
        )
      juniorsAffected = activeJuniors.length
    }
    return {
      type: 'user',
      role: 'DROP',
      isPaired: true,
      teamName,
      projectsCount: dropProjects.length,
      projectNames: dropProjects.map((p) => p.name),
      juniorsAffected,
      hrAccountantsOnTeam,
      detachedSeniorName,
      pendingTransactions,
    }
  }

  // ADMIN
  return { type: 'user', role: 'ADMIN', noDependencies: true, pendingTransactions }
}
