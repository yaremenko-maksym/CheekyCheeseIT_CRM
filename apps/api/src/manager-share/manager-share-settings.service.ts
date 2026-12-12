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
import { withDeadlockRetry } from '../database/pg-errors'

type Change = { before: number | null; after: number | null }
/**
 * The stored percent; the user level also carries `archivedAt` (for the entitlement choke point)
 * and `role` (only a MANAGER has a manager share default).
 */
type Stored = { value: number | null; archivedAt?: Date | null; role?: string }

/** One level of the manager share hierarchy: how to read, write and audit its stored percent. */
type Level = {
  notFound: 'USER_NOT_FOUND' | 'TEAM_NOT_FOUND' | 'PROJECT_NOT_FOUND'
  /** Reads the target row through `lockAndReread`; undefined when it does not exist. */
  read(tx: DrizzleTx, id: string): Promise<Stored | undefined>
  /** Throws when the stored row may not take a manager share (checked under the lock). */
  refuse?(stored: Stored, value: number | null): void
  write(tx: DrizzleTx, id: string, value: number | null, stored: Stored): Promise<void>
  audit(tx: DrizzleTx, actorId: string, id: string, change: Change): Promise<void>
}

/**
 * Concurrency design (#1578, SR-H-2): the one lock of a manager share setter. The target row
 * (`users` | `teams` | `projects`) is locked `FOR UPDATE` and re-read inside the write
 * transaction (`reread` runs after the lock is held, so it sees the latest committed row), so its
 * `before` value and `archivedAt` hold until the update and its audit row commit. One row only; the income writers take no lock. Relational `query.*` cannot lock, so
 * this is a core select (the `senior-share-change.service.ts` pattern).
 */
export async function lockAndReread<R>(
  tx: DrizzleTx,
  table: typeof users | typeof teams | typeof projects,
  id: string,
  reread: () => Promise<R | undefined>,
): Promise<R | undefined> {
  // The three tables share the `id` primary key; the cast only picks one builder type for it.
  const target = table as typeof users
  const locked = await tx
    .select({ id: target.id })
    .from(target)
    .where(eq(target.id, id))
    .for('update')
    .limit(1)
  return locked.length > 0 ? reread() : undefined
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
        lockAndReread(tx, users, userId, () =>
          tx.query.users
            .findFirst({
              where: eq(users.id, userId),
              columns: { managerSharePercent: true, archivedAt: true, role: true },
            })
            .then(
              (row) =>
                row && {
                  value: row.managerSharePercent,
                  archivedAt: row.archivedAt,
                  role: row.role,
                },
            ),
        ),
      // S5-5: only a MANAGER has a default share; any other role is refused, never stored.
      // S9-1: clearing (null) is allowed on any role, so a demoted manager's stale default can go.
      refuse: (stored, value) => {
        if (value !== null && stored.role !== 'MANAGER') {
          throw apiError('MANAGER_ASSIGN_NOT_A_MANAGER', HttpStatus.BAD_REQUEST)
        }
      },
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
        lockAndReread(tx, teams, teamId, () =>
          tx.query.teams
            .findFirst({
              where: eq(teams.id, teamId),
              columns: { managerSharePercentOverride: true },
            })
            .then((row) => row && { value: row.managerSharePercentOverride }),
        ),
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
        lockAndReread(tx, projects, projectId, () =>
          tx.query.projects
            .findFirst({
              where: eq(projects.id, projectId),
              columns: { managerSharePercentOverride: true },
            })
            .then((row) => row && { value: row.managerSharePercentOverride }),
        ),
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

    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // Locked and re-read here, so `before` and `archivedAt` hold until the audit row commits.
        const current = await level.read(tx, id)
        if (!current) throw apiError(level.notFound, HttpStatus.NOT_FOUND)
        level.refuse?.(current, managerSharePercent)
        if (current.value !== managerSharePercent) {
          await level.write(tx, id, managerSharePercent, current)
          await level.audit(tx, actorId, id, { before: current.value, after: managerSharePercent })
        }
        return { id, managerSharePercent }
      }),
    )
  }
}
