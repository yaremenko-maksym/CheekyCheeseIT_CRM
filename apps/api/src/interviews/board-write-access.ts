import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm'
import type { Role, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockSessionActor } from '../common/lock-session-actor'
import { lockExclusiveForManager } from '../common/manager-write-lock'
import { projectMembers, teamMembers, teams, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { lockTeamsOf } from '../users/archive-scope-lock.util'
import type { InterviewAccessPolicyService } from './interview-access-policy.service'
import { lockSeniorBoard, type LockedBoardCard } from './senior-board-lock'

const notInYourTeams = () => apiError('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS', HttpStatus.FORBIDDEN)
export const interviewNotFound = () => apiError('INTERVIEW_NOT_FOUND', HttpStatus.NOT_FOUND)

export interface BoardWrite {
  /** The roles of this write; the caller's is read again from his locked row. */
  readonly allowed: readonly Role[]
  /** S18-2: a MANAGER's senior who is not a SENIOR any more. */
  readonly refusal: () => Error
  /** An HR whose teams do not have the senior any more. */
  readonly hrRefusal: () => Error
}

const BOARD_ROLES = ['ADMIN', 'HR', 'MANAGER', 'SENIOR'] as const
const DELETE_ROLES = ['ADMIN', 'HR'] as const
export const CREATE_CARD: BoardWrite = {
  allowed: BOARD_ROLES,
  refusal: notInYourTeams,
  hrRefusal: notInYourTeams,
}
export const CHANGE_CARD: BoardWrite = {
  allowed: BOARD_ROLES,
  refusal: interviewNotFound,
  hrRefusal: () => new ForbiddenException(),
}
export const DELETE_CARD: BoardWrite = {
  allowed: DELETE_ROLES,
  refusal: interviewNotFound,
  hrRefusal: notInYourTeams,
}

/** The HR of the senior's teams: `createFromInterview` seats them on the project of a hire. */
async function seatedHrIds(tx: DrizzleTx, seniorId: string): Promise<string[]> {
  const seniorTeams = tx
    .select({ id: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, seniorId), isNull(teamMembers.leftAt)))
  const rows = await tx
    .select({ id: users.id })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(
        inArray(teamMembers.teamId, seniorTeams),
        isNull(teamMembers.leftAt),
        eq(users.role, 'HR'),
      ),
    )
  return rows.map((row) => row.id)
}

/**
 * After a hire seated the HR of the senior's teams: takes out whoever is not an active HR any more.
 * One who joined a team after `seatedHrIds` was read is not locked until his membership is inserted,
 * which waits for his archive but does not read it again.
 */
export async function unseatFormerHr(tx: DrizzleTx, projectId: string): Promise<void> {
  const activeHr = tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'HR'), isNull(users.archivedAt)))
  await tx
    .delete(projectMembers)
    .where(
      and(eq(projectMembers.projectId, projectId), notInArray(projectMembers.userId, activeHr)),
    )
}

/**
 * Every `users` row of a board write is locked first, in one ascending pass: the caller and the
 * ADMIN behind an impersonation `FOR SHARE`, the senior as strongly as the locks below take him, and
 * for a hire the HR it seats, so that an archive under way is seen before they are read. The caller's
 * role and his team scope are then decided on the locked rows.
 *
 * The teams the caller's scope rests on are locked next, `FOR SHARE`: a SENIOR's own, and for an HR
 * those that hold both the HR and the senior. Whoever takes one of the two off a team holds its row,
 * but the `users` row of a removed HR only `FOR SHARE`, and no `users` row of a senior whom a rotation
 * or the archive of a drop team detaches. The archive of an HR closes the memberships without a team
 * lock; the locked row of the HR holds that off.
 * The scope is then read on the locked teams only. Every join of a senior waits for the senior's
 * `users` row, but an HR can join another team of the senior meanwhile, and nothing holds that one.
 *
 * PR #1580 round 3 (SR-M-R3-1): the one lock order of every board writer is the senior's `users`
 * row first, then the board, then the rows written. For a MANAGER the row is taken `FOR UPDATE`
 * with the exclusivity re-check (`lockExclusiveForManager`); `lockSeniorBoard` then takes it
 * `FOR NO KEY UPDATE` (backlog 476; already covered for a MANAGER) and the cards. Every other
 * writer (HR / SENIOR / ADMIN here, the sourcing queue's `lockSeniorRow` before
 * `assertSeniorEligible`) also holds the row before the board, so no two board writers wait on
 * each other in opposite orders.
 * S18-2: the locked senior must still be a SENIOR, as `getManagerSeniorIds` admitted him; otherwise
 * the caller's own pre-check refusal.
 * SR-L-1 (#1746), owner decision 2026-12-27: a move that creates a project from the hire dialog
 * (`createsProject`) refuses an archived senior to every role, as `lockProjectStaff` does for
 * `POST /projects`; read once the senior's row is locked, so it holds until the commit.
 */
export async function lockBoardForWrite(
  tx: DrizzleTx,
  accessPolicy: InterviewAccessPolicyService,
  actor: SessionUser,
  seniorId: string,
  write: BoardWrite,
  createsProject = false,
): Promise<LockedBoardCard[]> {
  const hrIds = createsProject ? await seatedHrIds(tx, seniorId) : []
  await lockSessionActor(
    tx,
    actor,
    [
      [seniorId, actor.role === 'MANAGER' ? 'update' : 'no key update'],
      ...hrIds.map((id) => [id, 'share'] as const),
    ],
    write.allowed,
  )
  if (actor.role === 'SENIOR') {
    await lockTeamsOf(tx, actor.id, 'share')
    await accessPolicy.assertSeniorHasActiveTeam(actor.id, { db: tx })
  }
  if (actor.role === 'HR') {
    const memberships = await tx
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .where(and(eq(teamMembers.userId, actor.id), isNull(teamMembers.leftAt)))
    const teamIds = memberships.map((m) => m.teamId)
    await lockTeamsOf(tx, seniorId, 'share', inArray(teams.id, teamIds))
    const seniorIds = await accessPolicy.getAccessibleSeniorIds(actor, { db: tx }, teamIds)
    if (!seniorIds.has(seniorId)) throw write.hrRefusal()
  }
  const senior = await lockExclusiveForManager(tx, actor, seniorId)
  if (senior !== undefined && senior.role !== 'SENIOR') throw write.refusal()
  const cards = await lockSeniorBoard(tx, seniorId)
  if (createsProject) {
    const [row] = await tx
      .select({ archivedAt: users.archivedAt })
      .from(users)
      .where(eq(users.id, seniorId))
    if (row?.archivedAt) {
      throw apiError('ARCHIVED_USER_CANNOT_JOIN_PROJECT', HttpStatus.BAD_REQUEST)
    }
  }
  return cards
}
