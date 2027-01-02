import { ForbiddenException, HttpStatus } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockSessionActor } from '../common/lock-session-actor'
import { isExclusivelyMine } from '../common/manager-scope'
import { withDeadlockRetry } from '../database/pg-errors'
import { teams } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { lockTiesOf } from '../users/archive-scope-lock.util'
import { TEAM_RESPONSE_COLUMNS, type TeamResponse } from './team-mapping.util'
import { addTeamMembers, lockJoiningUsers } from './team-members-write.util'
import { assertUserRole, type TeamsDb } from './team-membership-read.util'
import { assertSeniorOnNoActiveTeam } from './team-membership.util'

/** `TeamsService.create`: a regular team of an existing SENIOR and HRs. */
export async function createTeam(
  db: TeamsDb,
  name: string,
  seniorId: string,
  hrIds: string[],
  currentUser: SessionUser,
): Promise<TeamResponse> {
  // HIGH-2 (security-review #328): POST /api/teams is for an ADMIN and a MANAGER, not an HR, who
  // creates a senior with his team through POST /api/users (HrCreateSeniorDialog).
  // Manager-role plan PR 3 (design §5): a MANAGER builds a team only from people exclusively
  // his (the same BOLA class as SEC-02 below), and the team is his (`teams.managerId = me`).
  if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
    throw new ForbiddenException()
  }
  const managerId = currentUser.role === 'MANAGER' ? currentUser.id : null
  const people = [...new Set([seniorId, ...hrIds])]
  const assertExclusivelyMine = async (handle: TeamsDb | DrizzleTx, me: string): Promise<void> => {
    for (const id of people) {
      if (!(await isExclusivelyMine({ db: handle }, me, id))) {
        throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
      }
    }
  }
  if (managerId) await assertExclusivelyMine(db, managerId)

  // SEC-02 (HIGH): validate roles of all supplied member IDs before any INSERT.
  // Without this check a caller could supply a victim SENIOR's id in hrIds
  // (or a non-SENIOR in seniorId) and gain getHrScope-based access to
  // that SENIOR's projects/documents (BOLA). Pattern follows createDropTeam.
  await assertUserRole(db, seniorId, 'SENIOR')
  for (const hrId of hrIds) {
    await assertUserRole(db, hrId, 'HR')
  }

  // Dual-active-senior guard: a SENIOR may only belong to ONE active team at a time.
  await assertSeniorOnNoActiveTeam(db, seniorId)

  // Wrap team + members INSERT in a transaction so a partial failure (team
  // inserted but members not) cannot leave an orphaned team row.
  const insertTeam = async (tx: DrizzleTx): Promise<TeamResponse> => {
    // The checks above again, on locked rows: the session user, the people, then their ties.
    // A MANAGER's exclusivity check needs `update`, as in the add and the rotation: a project insert
    // that names one of the people takes only its foreign key's KEY SHARE, which waits for no other.
    const lockOf = (id: string) =>
      managerId ? 'update' : id === seniorId ? 'no key update' : 'share'
    await lockSessionActor(
      tx,
      currentUser,
      people.map((id) => [id, lockOf(id)] as const),
      ['ADMIN', 'MANAGER'],
    )
    await lockJoiningUsers(tx, { SENIOR: [seniorId], HR: hrIds })
    if (managerId) {
      await lockTiesOf(tx, people)
      await assertExclusivelyMine(tx, managerId)
    }
    await assertSeniorOnNoActiveTeam(tx, seniorId) // SR-H-2: binding, under the senior's row lock
    const [inserted] = await tx
      .insert(teams)
      .values({ name, managerId })
      .returning(TEAM_RESPONSE_COLUMNS)
    if (!inserted) throw new Error('Failed to create team')

    await addTeamMembers(
      tx,
      [seniorId, ...hrIds].map((userId) => ({ teamId: inserted.id, userId })),
    )
    await markSeniorDirty(tx, seniorId, 'senior.team')

    return inserted
  }
  return withDeadlockRetry(() => db.transaction(insertTeam))
}
