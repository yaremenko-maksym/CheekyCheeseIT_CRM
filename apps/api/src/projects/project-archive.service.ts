import {
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  forwardRef,
} from '@nestjs/common'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { ArchiveImpact, Role, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockSessionActor } from '../common/lock-session-actor'
import { DatabaseService } from '../database/database.service'
import { projectMembers, projects, users } from '../database/schema'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { assertUnarchiveCascadeInScope } from '../users/manager-user-writes'
import { pairRestoreTeam } from '../users/team-lookup.util'
import { UsersService } from '../users/users.service'
import { isManagersProject } from './project-access.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { ProjectReadService } from './project-read.service'
import { ProjectShareChangeService } from './project-share-change.service'
import { withDeadlockRetry } from '../database/pg-errors'

/**
 * Project soft-archive / unarchive (with the optional senior + team pair
 * cascade) and the archive-impact preview. Extracted verbatim from
 * ProjectsService; the findOne read-back goes through ProjectReadService.
 */
@Injectable()
export class ProjectArchiveService {
  constructor(
    private readonly db: DatabaseService,
    private readonly projectAuditLogService: ProjectAuditLogService,
    @Inject(forwardRef(() => UsersService))
    private readonly usersService: UsersService,
    private readonly read: ProjectReadService,
    private readonly shareChange: ProjectShareChangeService,
  ) {}

  /**
   * Soft-archive a project. Independent — does NOT touch senior or team.
   * Sets project_members.leftAt for active JUNIORs.
   */
  async archive(id: string, currentUser: SessionUser) {
    assertArchiveRole(currentUser)
    await withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // PR #1623 fix round 3 (SR-M-4): the audit actor can be this project's senior (an ADMIN
        // senior), and project unarchive locks the senior before the project. Global lock order:
        // the actor's users row first. A refusal of the locked caller comes before any answer about
        // the project.
        await lockSessionActor(tx, currentUser, [], ARCHIVE_ROLES)
        // Unlocked: a MANAGER of another project is refused before any approval or project lock.
        const [seen] = await tx.select().from(projects).where(eq(projects.id, id))
        if (!seen) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
        assertManagerArchiveScope(seen, currentUser)
        const operatorId = currentUser.impersonatorId ?? currentUser.id
        // Before the project row: approvals come first. A refusal below rolls it back.
        await this.shareChange.cancelPendingOfProjectsInTx(tx, [id], operatorId)
        // #1626 lock order: project row before its project_members rows. JUNIOR user archive
        // (`UserArchiveService.archive`) takes KEY SHARE on the projects first, so it waits here.
        const project = await tx
          .select()
          .from(projects)
          .where(eq(projects.id, id))
          .for('update')
          .then((rows) => rows[0])
        if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
        assertManagerArchiveScope(project, currentUser)
        if (project.archivedAt) throw apiError('PROJECT_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)

        const now = new Date()
        await tx
          .update(projects)
          .set({ archivedAt: now, updatedAt: now })
          .where(eq(projects.id, id))

        // Remove active juniors via leftAt.
        const activeJuniors = await tx
          .select({ id: projectMembers.id, userId: projectMembers.userId, role: users.role })
          .from(projectMembers)
          .innerJoin(users, eq(users.id, projectMembers.userId))
          .where(
            and(
              eq(projectMembers.projectId, id),
              isNull(projectMembers.leftAt),
              eq(users.role, 'JUNIOR'),
            ),
          )
        if (activeJuniors.length > 0) {
          const ids = activeJuniors.map((j) => j.id)
          await tx
            .update(projectMembers)
            .set({ leftAt: now })
            .where(inArray(projectMembers.id, ids))
          // security-review round 2 (authz-hardening): attribute to the real
          // operator under impersonation — see sessionUserSchema.impersonatorId's doc.
          for (const j of activeJuniors) {
            await this.projectAuditLogService.record(
              {
                actorId: currentUser.impersonatorId ?? currentUser.id,
                targetId: id,
                action: 'project_member_removed',
                changes: { userId: { before: j.userId, after: null } },
              },
              tx,
            )
          }
        }

        await this.projectAuditLogService.record(
          {
            actorId: currentUser.impersonatorId ?? currentUser.id,
            targetId: id,
            action: 'project_archived',
            changes: { archivedAt: { before: null, after: now.toISOString() } },
          },
          tx,
        )
      }),
    )
    // After the commit: the read is on the pool, inside the transaction it answered the old row.
    return this.read.findOne(id, currentUser)
  }

  /**
   * Unarchive a project.
   *  - If the senior is archived too → 409 with { requiresCascade: true, entities }: him, and the
   *    team that comes back with him. Client retries with `cascade=true` to pair-unarchive.
   *  - On success: projects.archivedAt = NULL; project_members.leftAt NOT restored
   *    (admin re-adds juniors via Projects page).
   */
  async unarchive(id: string, currentUser: SessionUser, cascade = false) {
    assertArchiveRole(currentUser)
    await withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // PR #1623 fix round 2 (CD-2): users rows before project rows, the order of
        // `UserArchiveService.archive` (senior, then his projects), so the two never deadlock (40P01).
        // The unlocked pre-read names the senior to lock. No project in the caller's scope: only the
        // caller is locked, and a refusal of the locked caller still comes before the answer about it.
        const [seen] = await tx.select().from(projects).where(eq(projects.id, id))
        const inScope = seen !== undefined && isInArchiveScope(seen, currentUser)
        // #1615 g3 (SR-H-2): the senior row locked before its archived state and memberships are
        // read, so the cascade check below holds; then the project row, re-read under the lock.
        await lockSessionActor(
          tx,
          currentUser,
          inScope ? [[seen.seniorId, 'update']] : [],
          ARCHIVE_ROLES,
        )
        if (!seen) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
        assertManagerArchiveScope(seen, currentUser)
        const senior = await tx
          .select()
          .from(users)
          .where(eq(users.id, seen.seniorId))
          .then((rows) => rows[0])
        const project = await tx
          .select()
          .from(projects)
          .where(eq(projects.id, id))
          .for('update')
          .then((rows) => rows[0])
        if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
        // The senior locked above is no longer the project's: a concurrent change, nothing written.
        if (project.seniorId !== seen.seniorId) {
          throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
        }
        assertManagerArchiveScope(project, currentUser)
        if (!project.archivedAt) throw apiError('PROJECT_NOT_ARCHIVED', HttpStatus.BAD_REQUEST)
        // SO7-4: only an archived senior is restored with the project, and his team only with him: the
        // team `unarchivePairTx` brings back, by the same lookup. An archived team of an active senior
        // is not restored here, so it is not named either.
        const team = senior?.archivedAt ? await pairRestoreTeam(tx, senior) : undefined

        if (senior?.archivedAt) {
          // #1615 g3: a MANAGER learns of a cascade only when it stays in his scope. Every active
          // membership of the senior is on a team of his, `team` among them, so the 409 names nothing
          // of another's.
          if (currentUser.role === 'MANAGER') {
            await assertUnarchiveCascadeInScope({ db: tx }, currentUser.id, senior.id)
          }
          if (!cascade) {
            const entities: { type: 'user' | 'team'; id: string; name: string }[] = [
              { type: 'user', id: senior.id, name: senior.displayName },
            ]
            if (team?.archivedAt) entities.push({ type: 'team', id: team.id, name: team.name })
            throw new ConflictException({ requiresCascade: true, entities })
          }
        }

        const now = new Date()
        const previousArchivedAt = project.archivedAt

        if (senior?.archivedAt) {
          // Pair-unarchive senior + team via the SAME outer transaction (`tx`).
          // We deliberately DO NOT call `this.usersService.unarchive(...)` because
          // that opens its own `db.transaction()` — making it impossible to roll
          // back together with the project mutations below if anything throws.
          // security-review round 2 (authz-hardening): attribute to the real
          // operator under impersonation — see sessionUserSchema.impersonatorId's doc.
          await this.usersService.unarchivePairTx(
            tx,
            senior.id,
            currentUser.impersonatorId ?? currentUser.id,
            currentUser,
            team?.id ?? null,
          )
        }

        await tx
          .update(projects)
          .set({ archivedAt: null, updatedAt: now })
          .where(eq(projects.id, id))

        await this.projectAuditLogService.record(
          {
            actorId: currentUser.impersonatorId ?? currentUser.id,
            targetId: id,
            action: 'project_unarchived',
            changes: { archivedAt: { before: previousArchivedAt.toISOString(), after: null } },
          },
          tx,
        )

        // R9-M-1: the senior's dirty mark (advisory lock) after the project row and audit writes above.
        if (senior?.archivedAt) {
          await markSeniorDirty(tx, senior.id, 'senior.unarchive')
        }

        // project_members.leftAt intentionally NOT restored.
      }),
    )
    // After the commit: the read is on the pool, inside the transaction it answered the old row.
    return this.read.findOne(id, currentUser)
  }

  async getArchiveImpact(id: string, currentUser: SessionUser): Promise<ArchiveImpact> {
    assertArchiveRole(currentUser)
    const project = await this.db.db.query.projects.findFirst({
      where: eq(projects.id, id),
    })
    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    assertManagerArchiveScope(project, currentUser)

    const activeJuniors = await this.db.db
      .select({ id: projectMembers.id })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(
        and(
          eq(projectMembers.projectId, id),
          isNull(projectMembers.leftAt),
          eq(users.role, 'JUNIOR'),
        ),
      )

    return { type: 'project', activeMembersCount: activeJuniors.length }
  }
}

/** #1615 g3 (owner 2026-12-10): the ADMIN, and a MANAGER on his own project; nobody else. */
const ARCHIVE_ROLES: readonly Role[] = ['ADMIN', 'MANAGER']

function assertArchiveRole(user: SessionUser): void {
  if (!ARCHIVE_ROLES.includes(user.role)) throw new ForbiddenException()
}

function isInArchiveScope(project: { managerId: string | null }, user: SessionUser): boolean {
  return user.role !== 'MANAGER' || isManagersProject(project, user)
}

/**
 * A MANAGER archives, unarchives and previews only a project with `managerId = me`, checked right
 * after the 404 and before any state answer (an already-archived 400 would tell him it exists). The
 * archive cascade ends the juniors of this project only, so it stays in his scope by construction.
 */
function assertManagerArchiveScope(project: { managerId: string | null }, user: SessionUser): void {
  if (!isInArchiveScope(project, user)) {
    throw apiError('MANAGER_PROJECT_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
}
