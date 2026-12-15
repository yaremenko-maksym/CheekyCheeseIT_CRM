import { HttpStatus, Inject, Injectable, forwardRef } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { teamMembers, teams, users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { assertManagerOwnsTeam } from '../teams/team-access.util'
import { addTeamMembers } from '../teams/team-members-write.util'
import type { WriteActor } from './manager-user-writes'
import { assertTeamStaffRoles } from './team-staff.util'
import { seniorEditTeamId } from './team-lookup.util'

/**
 * Team-composition reconcile for a SENIOR's team, extracted from UsersService
 * (behavior-preserving move). Writes only `team_members` / `teams` (reads
 * `users` via a JOIN); never writes `users`. Reached through UsersService's
 * lazy `teamReconcile` getter so prototype-built spec factories keep working.
 */
@Injectable()
export class TeamReconcileService {
  constructor(
    @Inject(forwardRef(() => TeamAuditLogService))
    private teamAuditLogService: TeamAuditLogService,
  ) {}

  /**
   * Update `teams.telegram_channel` for the team owned by `seniorId` and write
   * a `team_updated` audit row inside the SAME transaction. No-op if the value
   * hasn't actually changed (avoids spurious audit entries for re-saves).
   */
  async updateSeniorTeamTelegramChannelTx(
    tx: DrizzleTx,
    seniorId: string,
    value: string | null,
    actorId: string | null,
    actor: WriteActor,
  ): Promise<void> {
    // Review rounds 2-3 on PR #1559 (SO-3, SO-R2-5): his regular team first; a drop-team-only
    // senior writes to his drop team, as on main, instead of a silent success.
    const teamId = await seniorEditTeamId(tx, seniorId)
    if (!teamId) return

    // Round 6 (SO-R5-5): read under a row lock, so the owner check holds until the write. The user
    // row is updated earlier in the same transaction, so the order (user, then team) holds.
    const team = await tx
      .select()
      .from(teams)
      .where(eq(teams.id, teamId))
      .for('update')
      .then((rows) => rows[0])
    if (!team) return
    // Round 4 (SR-R4-M-1): a MANAGER writes only the channel of a live team of his. Checked before
    // the no-change return, so the answer never tells him whether he guessed another team's value.
    assertManagerOwnsTeam(team, actor)

    const previous = team.telegramChannel ?? null
    const next = value ?? null
    if (previous === next) return

    await tx
      .update(teams)
      .set({ telegramChannel: next, updatedAt: new Date() })
      .where(eq(teams.id, teamId))

    await this.teamAuditLogService.record(
      {
        actorId,
        targetId: teamId,
        action: 'team_updated',
        changes: { telegramChannel: { before: previous, after: next } },
      },
      tx,
    )
  }

  /**
   * Transactional variant of reconcileSeniorTeam. All membership writes and
   * audit log entries use the supplied `tx` so adminUpdateUser's outer
   * transaction can commit them atomically with the user UPDATE.
   *
   * Active members (`leftAt IS NULL`) are diffed against the target sets:
   *  - new HR -> insert team_member or restore via leftAt=NULL on existing row
   *  - removed HR -> set leftAt=now()
   * Rows of any other role (a legacy accountant row included) are never touched.
   * Each delta is logged into `team_audit_log`.
   */
  async reconcileSeniorTeamTx(
    tx: DrizzleTx,
    seniorId: string,
    data: { hrIds?: string[] | undefined },
    actorId: string | null,
    actor: WriteActor,
  ): Promise<void> {
    // Resolve the senior's team via team_members (teams has no seniorId column). He can also sit on
    // a drop team: the same lookup as the telegram write (review round 3 on PR #1559, SO-R2-3).
    const teamId = await seniorEditTeamId(tx, seniorId)
    if (!teamId) return
    // Round 6 (SO-R5-5) and round 7 (SO-R6-E3): the team row is locked before the membership writes,
    // for every actor (the caller updated the user row first, so the order is user, then team).
    const [team] = await tx
      .select({ managerId: teams.managerId, archivedAt: teams.archivedAt })
      .from(teams)
      .where(eq(teams.id, teamId))
      .for('update')
    // Round 5 (SO-R4-9): the MANAGER team scope of the telegram write, here too. Defence in depth: a
    // MANAGER cannot send `hrIds` today (`MANAGER_EDITABLE_USER_FIELDS`). A team gone is refused.
    if (actor.role === 'MANAGER') {
      if (!team) throw apiError('MANAGER_TEAM_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
      assertManagerOwnsTeam(team, actor)
    }

    const activeMembers: Array<{ userId: string; id: string; role: User['role'] }> = await tx
      .select({
        userId: teamMembers.userId,
        id: teamMembers.id,
        role: users.role,
      })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt)))

    const now = new Date()

    const desiredHrIds = new Set(data.hrIds ?? [])
    const currentHrIds = new Set(activeMembers.filter((m) => m.role === 'HR').map((m) => m.userId))
    // To add: desired but not currently active.
    const hrToAdd = [...desiredHrIds].filter((id) => !currentHrIds.has(id))
    // SR-M-1 follow-up (#999): only NEWLY enrolled members are role-checked (an existing member
    // who was archived since must not block unrelated edits), and BEFORE the first write below
    // so a rejection leaves the team untouched.
    await assertTeamStaffRoles(tx, hrToAdd)

    if (data.hrIds !== undefined) {
      // To remove: currently active HR not in desired set.
      const toRemove = [...currentHrIds].filter((id) => !desiredHrIds.has(id))
      const toAdd = hrToAdd

      for (const userId of toRemove) {
        await tx
          .update(teamMembers)
          .set({ leftAt: now })
          .where(
            and(
              eq(teamMembers.teamId, teamId),
              eq(teamMembers.userId, userId),
              isNull(teamMembers.leftAt),
            ),
          )
        await this.teamAuditLogService.record(
          {
            actorId,
            targetId: teamId,
            action: 'team_member_removed',
            changes: {
              userId: { before: userId, after: null },
              role: { before: 'HR', after: null },
            },
          },
          tx,
        )
      }
      for (const userId of toAdd) {
        await this.upsertTeamMemberTx(tx, teamId, userId)
        await this.teamAuditLogService.record(
          {
            actorId,
            targetId: teamId,
            action: 'team_member_added',
            changes: {
              userId: { before: null, after: userId },
              role: { before: null, after: 'HR' },
            },
          },
          tx,
        )
      }
    }
  }

  /**
   * Insert team_member; if row already exists (left previously) — clear leftAt to restore.
   * Uses the supplied transaction handle so it shares the outer atomicity boundary.
   */
  async upsertTeamMemberTx(tx: DrizzleTx, teamId: string, userId: string): Promise<void> {
    const existing = await tx
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
      .then((rows) => rows[0])
    if (existing) {
      if (existing.leftAt !== null) {
        await tx.update(teamMembers).set({ leftAt: null }).where(eq(teamMembers.id, existing.id))
      }
      return
    }
    await addTeamMembers(tx, [{ teamId, userId }])
  }
}
