import {
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  forwardRef,
} from '@nestjs/common'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { ArchiveImpact, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockUserRowFirst } from '../common/lock-order'
import { DatabaseService } from '../database/database.service'
import { projectMembers, projects, teamMembers, teams, users } from '../database/schema'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { assertUnarchiveCascadeInScope } from '../users/manager-user-writes'
import { UsersService } from '../users/users.service'
import { isManagersProject } from './project-access.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { ProjectReadService } from './project-read.service'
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
  ) {}

  /**
   * Soft-archive a project. Independent — does NOT touch senior or team.
   * Sets project_members.leftAt for active JUNIORs.
   */
  async archive(id: string, currentUser: SessionUser) {
    assertArchiveRole(currentUser)
    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // PR #1623 fix round 3 (SR-M-4): the audit actor can be this project's senior (an ADMIN
        // senior), and project unarchive locks the senior before the project. Global lock order:
        // the actor's users row first.
        await lockUserRowFirst(tx, currentUser.impersonatorId ?? currentUser.id)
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

        return this.read.findOne(id, currentUser)
      }),
    )
  }

  /**
   * Unarchive a project.
   *  - If senior or team is also archived → 409 with { requiresCascade: true, entities }.
   *    Client retries with `cascade=true` to pair-unarchive.
   *  - On success: projects.archivedAt = NULL; project_members.leftAt NOT restored
   *    (admin re-adds juniors via Projects page).
   */
  async unarchive(id: string, currentUser: SessionUser, cascade = false) {
    assertArchiveRole(currentUser)
    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // PR #1623 fix round 2 (CD-2): users rows before project rows, the order of
        // `UserArchiveService.archive` (senior, then his projects), so the two never deadlock (40P01).
        // An unlocked pre-read names the senior to lock; a foreign MANAGER is refused before any lock.
        const seen = await tx
          .select()
          .from(projects)
          .where(eq(projects.id, id))
          .then((rows) => rows[0])
        if (!seen) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
        assertManagerArchiveScope(seen, currentUser)

        // #1615 g3 (SR-H-2): the senior row locked before its archived state and memberships are
        // read, so the cascade check below holds; then the project row, re-read under the lock.
        const senior = await tx
          .select()
          .from(users)
          .where(eq(users.id, seen.seniorId))
          .for('update')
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
        // Senior's team via team_members lookup.
        let team: typeof teams.$inferSelect | undefined
        if (senior) {
          const seniorMembership = await tx
            .select()
            .from(teamMembers)
            .where(eq(teamMembers.userId, senior.id))
            .then((rows) => rows[0])
          if (seniorMembership) {
            team = await tx
              .select()
              .from(teams)
              .where(eq(teams.id, seniorMembership.teamId))
              .then((rows) => rows[0])
          }
        }

        const entitiesToCascade: { type: 'user' | 'team'; id: string; name: string }[] = []
        if (senior?.archivedAt)
          entitiesToCascade.push({ type: 'user', id: senior.id, name: senior.displayName })
        if (team?.archivedAt) entitiesToCascade.push({ type: 'team', id: team.id, name: team.name })

        // #1615 g3: a MANAGER learns of a cascade only when it stays in his scope — the senior's
        // teams and the team named in the 409 are all his — so the 409 names nothing of another's.
        if (currentUser.role === 'MANAGER' && entitiesToCascade.length > 0 && senior) {
          if (team && team.managerId !== currentUser.id) {
            throw apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
          }
          await assertUnarchiveCascadeInScope({ db: tx }, currentUser.id, senior.id)
        }

        if (entitiesToCascade.length > 0 && !cascade) {
          throw new ConflictException({
            requiresCascade: true,
            entities: entitiesToCascade,
          })
        }

        const now = new Date()
        const previousArchivedAt = project.archivedAt

        if (cascade && senior?.archivedAt) {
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
        if (cascade && senior?.archivedAt) {
          await markSeniorDirty(tx, senior.id, 'senior.unarchive')
        }

        // project_members.leftAt intentionally NOT restored.
        return this.read.findOne(id, currentUser)
      }),
    )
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
function assertArchiveRole(user: SessionUser): void {
  if (user.role !== 'ADMIN' && user.role !== 'MANAGER') throw new ForbiddenException()
}

/**
 * A MANAGER archives, unarchives and previews only a project with `managerId = me`, checked right
 * after the 404 and before any state answer (an already-archived 400 would tell him it exists). The
 * archive cascade ends the juniors of this project only, so it stays in his scope by construction.
 */
function assertManagerArchiveScope(project: { managerId: string | null }, user: SessionUser): void {
  if (user.role === 'MANAGER' && !isManagersProject(project, user)) {
    throw apiError('MANAGER_PROJECT_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
}
