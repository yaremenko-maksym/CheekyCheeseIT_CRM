import { HttpStatus, Injectable } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import {
  managerSharePercentBodySchema,
  type ManagerSharePercentResponse,
  type SessionUser,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { projects, teams, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { AuditLogService } from '../users/audit-log.service'
import { updateUserRow } from '../users/user-write.util'

type Change = { before: number | null; after: number | null }
/** The stored percent; the user level also carries `archivedAt` for the entitlement choke point. */
type Stored = { value: number | null; archivedAt?: Date | null }

/** One level of the manager share hierarchy: how to read, write and audit its stored percent. */
type Level = {
  notFound: 'USER_NOT_FOUND' | 'TEAM_NOT_FOUND' | 'PROJECT_NOT_FOUND'
  read(tx: DrizzleTx, id: string): Promise<Stored | undefined>
  write(tx: DrizzleTx, id: string, value: number | null, stored: Stored): Promise<void>
  audit(tx: DrizzleTx, actorId: string, id: string, change: Change): Promise<void>
}

/**
 * Manager-role plan PR 5a, item 5: the ADMIN-only setters of the three manager share levels
 * (user default, team override, project override). Only ADMIN may set any of them — the route
 * carries `@Roles('ADMIN')` and this service refuses every other role again, so a removed or
 * reordered decorator cannot open it. The write and its audit row commit together. A changed
 * percent never rewrites an existing transaction: the income rows keep the snapshot they were
 * written with (AC 3).
 */
@Injectable()
export class ManagerShareSettingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly userAudit: AuditLogService,
    private readonly teamAudit: TeamAuditLogService,
    private readonly projectAudit: ProjectAuditLogService,
  ) {}

  setUserDefault(actor: SessionUser, id: string, body: unknown) {
    return this.set(actor, id, body, {
      notFound: 'USER_NOT_FOUND',
      read: (tx, userId) =>
        tx.query.users
          .findFirst({
            where: eq(users.id, userId),
            columns: { managerSharePercent: true, archivedAt: true },
          })
          .then((row) => row && { value: row.managerSharePercent, archivedAt: row.archivedAt }),
      // An entitlement column: written through the choke point, so an archived user's share
      // stays frozen (400 ENTITLEMENT_TARGET_ARCHIVED), the same as his senior / drop share.
      write: async (tx, userId, value, stored) => {
        await updateUserRow(
          tx,
          userId,
          { archivedAt: stored.archivedAt ?? null, managerSharePercent: stored.value },
          { managerSharePercent: value, updatedAt: new Date() },
        )
      },
      audit: (tx, actorId, userId, change) =>
        this.userAudit.record(
          {
            actorId,
            targetId: userId,
            action: 'profile_edit',
            changes: { managerSharePercent: change },
          },
          tx,
        ),
    })
  }

  setTeamOverride(actor: SessionUser, id: string, body: unknown) {
    return this.set(actor, id, body, {
      notFound: 'TEAM_NOT_FOUND',
      read: (tx, teamId) =>
        tx.query.teams
          .findFirst({
            where: eq(teams.id, teamId),
            columns: { managerSharePercentOverride: true },
          })
          .then((row) => row && { value: row.managerSharePercentOverride }),
      write: async (tx, teamId, value) => {
        await tx
          .update(teams)
          .set({ managerSharePercentOverride: value, updatedAt: new Date() })
          .where(eq(teams.id, teamId))
      },
      audit: (tx, actorId, teamId, change) =>
        this.teamAudit.record(
          {
            actorId,
            targetId: teamId,
            action: 'team_updated',
            changes: { managerSharePercentOverride: change },
          },
          tx,
        ),
    })
  }

  setProjectOverride(actor: SessionUser, id: string, body: unknown) {
    return this.set(actor, id, body, {
      notFound: 'PROJECT_NOT_FOUND',
      read: (tx, projectId) =>
        tx.query.projects
          .findFirst({
            where: eq(projects.id, projectId),
            columns: { managerSharePercentOverride: true },
          })
          .then((row) => row && { value: row.managerSharePercentOverride }),
      write: async (tx, projectId, value) => {
        await tx
          .update(projects)
          .set({ managerSharePercentOverride: value, updatedAt: new Date() })
          .where(eq(projects.id, projectId))
      },
      audit: (tx, actorId, projectId, change) =>
        this.projectAudit.record(
          {
            actorId,
            targetId: projectId,
            action: 'project_edited',
            changes: { managerSharePercentOverride: change },
          },
          tx,
        ),
    })
  }

  private async set(
    actor: SessionUser,
    id: string,
    body: unknown,
    level: Level,
  ): Promise<ManagerSharePercentResponse> {
    // Refused before the body is read: a non-ADMIN gets 403, never a 400 that probes the schema.
    if (actor.role !== 'ADMIN') throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    const { managerSharePercent } = managerSharePercentBodySchema.parse(body)
    // Under impersonation the audit row names the real operator, not the impersonated user.
    const actorId = actor.impersonatorId ?? actor.id

    return this.db.db.transaction(async (tx) => {
      const current = await level.read(tx, id)
      if (!current) throw apiError(level.notFound, HttpStatus.NOT_FOUND)
      if (current.value !== managerSharePercent) {
        await level.write(tx, id, managerSharePercent, current)
        await level.audit(tx, actorId, id, { before: current.value, after: managerSharePercent })
      }
      return { id, managerSharePercent }
    })
  }
}
