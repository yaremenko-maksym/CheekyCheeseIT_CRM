import { and, asc, eq, isNull, ne, or, sql, type SQL } from 'drizzle-orm'
import { projectMembers, projects, teamMembers, teams, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { dropTeamIdOf } from './team-lookup.util'

/**
 * Locks the teams the person is an active member of, by ascending id, so none changes its manager or
 * is archived between a MANAGER scope check and the commit. The caller holds the person's `users`
 * row, so no membership is added meanwhile.
 */
export async function lockTeamsOf(
  tx: DrizzleTx,
  userId: string,
  strength: 'share' | 'no key update',
  only?: SQL,
): Promise<void> {
  await tx
    .select({ id: teams.id })
    .from(teams)
    .where(
      and(
        sql`${teams.id} in (select ${teamMembers.teamId} from ${teamMembers} where ${teamMembers.userId} = ${userId} and ${teamMembers.leftAt} is null)`,
        only,
      ),
    )
    .orderBy(asc(teams.id))
    .for(strength)
}

/**
 * Everything `assertArchiveCascadeInScope` reads: the teams, then the projects, each `FOR SHARE` by
 * ascending id. Left out are the rows the archive locks itself after the approvals, and checks again
 * then: the regular team and the own projects of a SENIOR, the drop team of a DROP and its projects,
 * the projects of a JUNIOR.
 */
export async function lockArchiveScope(
  tx: DrizzleTx,
  userId: string,
  role: User['role'],
): Promise<void> {
  const teamType = { SENIOR: eq(teams.type, 'DROP'), DROP: ne(teams.type, 'DROP') }
  await lockTeamsOf(
    tx,
    userId,
    'share',
    role === 'SENIOR' || role === 'DROP' ? teamType[role] : undefined,
  )
  if (role === 'JUNIOR') return
  const hasDropTeam = role === 'DROP' && (await dropTeamIdOf(tx, userId)) !== null
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        isNull(projects.archivedAt),
        or(
          role === 'SENIOR' ? undefined : eq(projects.seniorId, userId),
          hasDropTeam ? undefined : eq(projects.dropId, userId),
          sql`${projects.id} in (select ${projectMembers.projectId} from ${projectMembers} where ${projectMembers.userId} = ${userId} and ${projectMembers.leftAt} is null)`,
        ),
      ),
    )
    .orderBy(asc(projects.id))
    .for('share')
}
