import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { and, eq, inArray, isNull } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { exclusivelyMineIds, getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import { DatabaseService } from '../database/database.service'
import { teamMembers, users, type Interview } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * Roles whose interview boards are a senior set (manager-role plan PR 3b): HR — the seniors of
 * the teams he is an active member of; MANAGER — the seniors among the people he reads (design §5).
 */
export function hasScopedBoards(role: string): boolean {
  return role === 'HR' || role === 'MANAGER'
}

/**
 * S7-3 (PR #1580 round 1, restrictive A1 as in #1579): a by-id write on a card whose senior a
 * MANAGER does not read answers the same 404 as a missing id, so the id does not reveal the card.
 * HR keeps the path's own refusal.
 */
export function outOfBoardError(role: string, hrError: Error): Error {
  return role === 'MANAGER' ? apiError('INTERVIEW_NOT_FOUND', HttpStatus.NOT_FOUND) : hrError
}

/** The open transaction of a write, for a check repeated under its locks. */
type ScopeDb = Pick<DatabaseService, 'db'> | { db: DrizzleTx }

@Injectable()
export class InterviewAccessPolicyService {
  constructor(private readonly db: DatabaseService) {}

  async assertSeniorHasActiveTeam(seniorId: string, db: ScopeDb = this.db): Promise<void> {
    const row = await db.db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.userId, seniorId), isNull(teamMembers.leftAt)))
      .limit(1)
      .then((rows) => rows[0])

    if (!row) {
      throw apiError('INTERVIEW_NO_ACTIVE_TEAM', HttpStatus.FORBIDDEN)
    }
  }

  /** `teamIds`: count only these teams of an HR, the ones a write holds. */
  async getAccessibleSeniorIds(
    currentUser: SessionUser,
    db: ScopeDb = this.db,
    teamIds?: string[],
  ): Promise<Set<string>> {
    if (currentUser.role === 'MANAGER') return this.getManagerSeniorIds(currentUser.id)
    const hrTeamMemberships = await db.db.query.teamMembers.findMany({
      where: and(
        eq(teamMembers.userId, currentUser.id),
        isNull(teamMembers.leftAt),
        teamIds && inArray(teamMembers.teamId, teamIds),
      ),
      with: { team: { with: { members: { with: { user: true } } } } },
    })

    const accessibleSeniorIds = new Set<string>()
    for (const membership of hrTeamMemberships) {
      for (const member of membership.team.members) {
        if (member.user?.role === 'SENIOR' && member.leftAt === null) {
          accessibleSeniorIds.add(member.userId)
        }
      }
    }
    return accessibleSeniorIds
  }

  /** A MANAGER's boards: the SENIOR users among his readable people (`getManagerScope`). */
  private async getManagerSeniorIds(managerId: string): Promise<Set<string>> {
    const { readableUserIds } = await getManagerScope(this.db, managerId)
    if (readableUserIds.size === 0) return new Set()
    const rows = await this.db.db.query.users.findMany({
      where: and(inArray(users.id, [...readableUserIds]), eq(users.role, 'SENIOR')),
      columns: { id: true },
    })
    return new Set(rows.map((r) => r.id))
  }

  /**
   * Writes on a board (create / update / move / remove) by a MANAGER need the senior to be
   * exclusively his (design §5 write rule, the restrictive reading of PR 3b): a senior he only
   * shares with another manager's or the owner's project is read-only to him. No-op for others.
   */
  async assertManagerOwnsBoard(currentUser: SessionUser, seniorId: string): Promise<void> {
    if (!(await this.managerOwnsBoard(currentUser, seniorId))) {
      throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
    }
  }

  /** The predicate behind `assertManagerOwnsBoard`; true for every role but MANAGER. */
  async managerOwnsBoard(currentUser: SessionUser, seniorId: string): Promise<boolean> {
    if (currentUser.role !== 'MANAGER') return true
    return isExclusivelyMine(this.db, currentUser.id, seniorId)
  }

  /** `managerOwnsBoard` over a set of seniors in one batch (the board selector, CR-M-1). */
  async ownedBoards(currentUser: SessionUser, seniorIds: readonly string[]): Promise<Set<string>> {
    if (currentUser.role !== 'MANAGER') return new Set(seniorIds)
    return exclusivelyMineIds(this.db, currentUser.id, seniorIds)
  }

  async assertUpdateAccess(
    interview: Pick<Interview, 'seniorId'>,
    currentUser: SessionUser,
  ): Promise<void> {
    if (currentUser.role === 'ADMIN') return

    if (currentUser.role === 'SENIOR') {
      if (interview.seniorId !== currentUser.id) throw new ForbiddenException()
      await this.assertSeniorHasActiveTeam(currentUser.id)
      return
    }

    if (hasScopedBoards(currentUser.role)) {
      const accessibleSeniorIds = await this.getAccessibleSeniorIds(currentUser)
      if (!accessibleSeniorIds.has(interview.seniorId))
        throw outOfBoardError(currentUser.role, new ForbiddenException())
      await this.assertManagerOwnsBoard(currentUser, interview.seniorId)
      return
    }

    throw new ForbiddenException()
  }
}
