import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { NOTIFICATION_TITLES } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockSessionActor } from '../common/lock-session-actor'
import type { ScopeDb } from '../common/manager-scope'
import { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { projectMembers, projects, users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { NotificationsService } from '../notifications/notifications.service'
import type { CreateNotificationInput } from '../notifications/notifications.service'
import { PROJECT_WRITE_ROLES, ProjectAccessService } from './project-access.service'
import type { ProjectWithRelations } from './project-map.util'
import {
  assertCanAddMember,
  assertCanRemoveMember,
  assertNoActiveJunior,
  type MemberRowSlice,
} from './project-members.util'

/**
 * Who may join / leave a project: ADMIN/HR gate, HR cross-team scoping,
 * member validation and the "added to project" notification. Extracted
 * verbatim from ProjectsService.
 */
@Injectable()
export class ProjectMembersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: ProjectAccessService,
    private readonly notifications: NotificationsService,
  ) {}

  async addMember(projectId: string, userId: string, currentUser: SessionUser) {
    if (!PROJECT_WRITE_ROLES.includes(currentUser.role)) throw new ForbiddenException()

    const project = (await this.db.db.query.projects.findFirst({
      where: eq(projects.id, projectId),
      with: { senior: true, drop: true, members: { with: { user: true } } },
    })) as ProjectWithRelations | undefined

    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.assertProjectOpen(this.db, project, currentUser)

    const user = await this.db.db.query.users.findFirst({
      where: eq(users.id, userId),
    })
    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.assertMayJoin(this.db, project, user, currentUser)

    // task-notification-types-producers (item 6): only the added user is told. The other members
    // are not: unlike a team, a project has no notification type for that.
    //
    // The membership and its notification are one transaction, so they roll back together.
    const addAndNotify = async (tx: DrizzleTx): Promise<void> => {
      const { companyName } = await this.lockAndRecheck(tx, projectId, userId, currentUser)
      await tx.insert(projectMembers).values({ projectId, userId })
      // SR-H-2 (security-review round 2): the whole producer runs in a nested transaction
      // (SAVEPOINT), so a notification that fails to build does not undo the membership.
      await this.notifications.emitInTx(tx, async (sp) => {
        const notify: CreateNotificationInput[] =
          userId === (currentUser.impersonatorId ?? currentUser.id)
            ? []
            : [
                {
                  userId,
                  type: 'PROJECT_MEMBER_ADDED',
                  title: NOTIFICATION_TITLES.PROJECT_MEMBER_ADDED,
                  subjectType: 'PROJECT',
                  subjectId: projectId,
                  // ORCH-3 (fix-round 7): companyName, not projects.name.
                  data: { projectName: companyName },
                },
              ]
        await this.notifications.createManyInTx(sp, notify)
      })
    }
    await withDeadlockRetry(() => this.db.db.transaction(addAndNotify))
  }

  /**
   * The checks of `addMember` again, on locked rows: until here they were plain reads, and no unique
   * index covers the active rows of `project_members`. Users first, then project (the global order).
   * - The lock on the caller holds the role this write decides on (`lockSessionActor`).
   * - The user lock conflicts with itself, so two adds of one JUNIOR to two projects serialise; with
   *   user archive and a role change; and with the lock a team add takes on him. A MANAGER takes
   *   `FOR UPDATE`, which also stops the foreign keys: nobody else can tie the user to himself.
   * - The project lock conflicts with itself, so two adds to one project serialise, and with an edit
   *   or an archive of the project.
   */
  private async lockAndRecheck(
    tx: DrizzleTx,
    projectId: string,
    userId: string,
    currentUser: SessionUser,
  ): Promise<{ companyName: string }> {
    const db = { db: tx }
    const strength = currentUser.role === 'MANAGER' ? 'update' : 'no key update'
    const locked = await lockSessionActor(
      tx,
      currentUser,
      [[userId, strength]],
      PROJECT_WRITE_ROLES,
    )
    const user = locked.find((u) => u.id === userId.toLowerCase())
    const project = await this.lockProjectMembers(tx, projectId, currentUser)
    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.assertMayJoin(db, project, user, currentUser)
    return project
  }

  /**
   * Locks the project, repeats the actor's scope on the locked row and reads the active members under
   * the lock: every add and removal of a project takes it, so the list holds until COMMIT.
   */
  private async lockProjectMembers(tx: DrizzleTx, projectId: string, currentUser: SessionUser) {
    const [project] = await tx
      .select({
        seniorId: projects.seniorId,
        dropId: projects.dropId,
        managerId: projects.managerId,
        archivedAt: projects.archivedAt,
        companyName: projects.companyName,
      })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for('no key update')
    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.assertProjectOpen({ db: tx }, project, currentUser)
    const members = await tx.query.projectMembers.findMany({
      where: and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt)),
      with: { user: { columns: { role: true } } },
    })
    return { id: projectId, companyName: project.companyName, members }
  }

  /** The actor's scope over the project. Asked before the user is read, so nothing leaks of him. */
  private async assertProjectOpen(
    db: ScopeDb,
    project: Pick<typeof projects.$inferSelect, 'seniorId' | 'dropId' | 'managerId' | 'archivedAt'>,
    currentUser: SessionUser,
  ): Promise<void> {
    // HR cross-team scoping: HR may only add or remove members of projects in their own teams.
    await this.access.assertHrCanManageProject(project, currentUser, db)
    // SR-M-1: a membership on an archived project would mint PENDING salaries on a dead project.
    // Refused on the MANAGER path (the grant this PR opens); ADMIN/HR keep today's behaviour.
    if (currentUser.role === 'MANAGER' && project.archivedAt) {
      throw apiError('PROJECT_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
    }
  }

  /** Who may join the project: the MANAGER's staffing scope and the membership rules. */
  private async assertMayJoin(
    db: ScopeDb,
    project: { id: string; members: readonly MemberRowSlice[] },
    user: Pick<User, 'id' | 'role' | 'archivedAt'>,
    currentUser: SessionUser,
  ): Promise<void> {
    // Manager-role plan PR 3 (design §5): a MANAGER adds only a user exclusively his.
    await this.access.assertManagerMayStaff([user.id], currentUser, db)
    // task-archived-user-completeness (AC1). `leftAt` tracks PROJECT membership;
    // `archivedAt` tracks EMPLOYMENT. `UsersService.archive` closes a junior's
    // memberships by stamping `leftAt`, so without this check a dismissed person
    // of any role could be put back on a live project.
    //
    // No salary depends on it: the cron pays every junior who is not archived, on a
    // project or not, and reads `users.archivedAt` again when it writes the row.
    assertCanAddMember(user)

    // Prevent duplicate active membership on same project
    const existingActive = await db.db.query.projectMembers.findFirst({
      where: and(
        eq(projectMembers.projectId, project.id),
        eq(projectMembers.userId, user.id),
        isNull(projectMembers.leftAt),
      ),
    })
    if (existingActive) throw apiError('ALREADY_ACTIVE_PROJECT_MEMBER', HttpStatus.BAD_REQUEST)

    // JUNIOR: max 1 per project
    if (user.role === 'JUNIOR') {
      assertNoActiveJunior(project.members)

      // JUNIOR: cannot be active on another project simultaneously
      const otherProjectMembership = await db.db.query.projectMembers.findFirst({
        where: and(eq(projectMembers.userId, user.id), isNull(projectMembers.leftAt)),
      })
      if (otherProjectMembership) {
        throw apiError('JUNIOR_ALREADY_ON_ANOTHER_PROJECT', HttpStatus.BAD_REQUEST)
      }
    }
  }

  async removeMember(projectId: string, userId: string, currentUser: SessionUser) {
    if (!PROJECT_WRITE_ROLES.includes(currentUser.role)) throw new ForbiddenException()

    // HR cross-team scoping: load project early to check seniorId.
    const projectForScope = (await this.db.db.query.projects.findFirst({
      where: eq(projects.id, projectId),
      with: { senior: true, drop: true, members: { with: { user: true } } },
    })) as ProjectWithRelations | undefined
    if (!projectForScope) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)

    // QA-MED-1 / owner Q1: his archived project is out of his scope, the same refusal as addMember.
    await this.assertProjectOpen(this.db, projectForScope, currentUser)

    const activeMember = await this.db.db.query.projectMembers.findFirst({
      where: and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        isNull(projectMembers.leftAt),
      ),
    })
    if (!activeMember) throw apiError('ACTIVE_MEMBER_NOT_FOUND', HttpStatus.NOT_FOUND)

    // Prevent removing the last HR from the project
    const userToRemove = await this.db.db.query.users.findFirst({ where: eq(users.id, userId) })
    assertCanRemoveMember(userToRemove, projectForScope.members)

    await withDeadlockRetry(() =>
      this.db.db.transaction((tx) => this.lockAndRemove(tx, projectId, userId, currentUser)),
    )
  }

  /**
   * The checks of `removeMember` again, on locked rows, then the write: two removals at once would
   * each count the other's HR and leave the project without one. Same locks and order as an add
   * (`lockAndRecheck`); the user lock holds the role the last-HR rule reads.
   */
  private async lockAndRemove(
    tx: DrizzleTx,
    projectId: string,
    userId: string,
    currentUser: SessionUser,
  ): Promise<void> {
    const target = [userId, 'no key update'] as const
    const locked = await lockSessionActor(tx, currentUser, [target], PROJECT_WRITE_ROLES)
    const user = locked.find((u) => u.id === userId.toLowerCase())
    const { members } = await this.lockProjectMembers(tx, projectId, currentUser)
    const member = members.find((m) => m.userId === user?.id)
    if (!member) throw apiError('ACTIVE_MEMBER_NOT_FOUND', HttpStatus.NOT_FOUND)
    assertCanRemoveMember(user, members)
    await tx
      .update(projectMembers)
      .set({ leftAt: new Date() })
      .where(eq(projectMembers.id, member.id))
  }
}
