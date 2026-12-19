import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { NOTIFICATION_TITLES } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockUserRowsFirst } from '../common/lock-order'
import type { ScopeDb } from '../common/manager-scope'
import { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { projectMembers, projects, users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { NotificationsService } from '../notifications/notifications.service'
import type { CreateNotificationInput } from '../notifications/notifications.service'
import { ProjectAccessService } from './project-access.service'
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
    if (
      currentUser.role !== 'ADMIN' &&
      currentUser.role !== 'HR' &&
      currentUser.role !== 'MANAGER'
    ) {
      throw new ForbiddenException()
    }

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

    // task-notification-types-producers (позиция 6): «вас добавили в проект» —
    // только самому добавленному. Остальным участникам проекта об этом не
    // сообщаем: у проекта, в отличие от команды, такого типа в составе десяти
    // нет, а придумывать одиннадцатый задание запрещает.
    //
    // Членство и уведомление — одна транзакция: откатилось членство, откатилась
    // и запись.
    const addAndNotify = async (tx: DrizzleTx): Promise<void> => {
      await this.lockAndRecheck(tx, projectId, userId, currentUser)
      await tx.insert(projectMembers).values({ projectId, userId })
      // SR-H-2 (security-review круг 2): путь производителя целиком — во
      // ВЛОЖЕННОЙ транзакции (SAVEPOINT). Событие уже состоялось; уронить его
      // из-за того, что уведомление о нём не собралось, — ровно то вето,
      // которое круг 2 запретил. Откат события по-прежнему уносит и запись:
      // savepoint вложен в транзакцию события, а не заменяет её.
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
                  // ORCH-3 (fix-round 7): companyName, не projects.name.
                  data: { projectName: project.companyName },
                },
              ]
        await this.notifications.createManyInTx(sp, notify)
      })
    }
    await withDeadlockRetry(() => this.db.db.transaction(addAndNotify))
  }

  /**
   * The checks of `addMember` again, on locked rows: until here they were plain reads, and no unique
   * index covers the active rows of `project_members`. User first, then project (the global order).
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
  ): Promise<void> {
    const db = { db: tx }
    const [user] = await lockUserRowsFirst(tx, [
      [userId, currentUser.role === 'MANAGER' ? 'update' : 'no key update'],
    ])
    const members = await this.lockProjectMembers(tx, projectId, currentUser)
    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.assertMayJoin(db, { id: projectId, members }, user, currentUser)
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
      })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for('no key update')
    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.assertProjectOpen({ db: tx }, project, currentUser)
    return tx.query.projectMembers.findMany({
      where: and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt)),
      with: { user: { columns: { role: true } } },
    })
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
    // task-archived-user-completeness (AC1). A membership row is an ACCRUAL
    // SUBSCRIPTION, not a label: `createMonthlySalaries` walks
    // `project_members WHERE left_at IS NULL` and mints a fresh PENDING salary
    // for the junior on it every month. This INSERT is what re-opens that
    // subscription — `UsersService.archive` closes a junior's memberships by
    // stamping `leftAt`, and nothing here consulted `archivedAt`, so a
    // dismissed junior could simply be added back and start accruing again.
    // `leftAt` tracks PROJECT membership; `archivedAt` tracks EMPLOYMENT, and
    // the accrual question belongs to the second one.
    //
    // Refused for every role, not just JUNIOR: HR memberships do
    // not drive the cron (their salary is role-based and that query already
    // filters `archivedAt`), but putting a dismissed person back on a live
    // project is not something this endpoint should be able to express at all.
    //
    // This is the FIRST of two layers, deliberately the cheaper one. The
    // second — `user.archivedAt` in the cron's JUNIOR loop (PR #549) — is what
    // actually stands between an archived junior and money, and it re-reads
    // the flag at accrual time, so a race here cannot mint a salary.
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
    if (
      currentUser.role !== 'ADMIN' &&
      currentUser.role !== 'HR' &&
      currentUser.role !== 'MANAGER'
    ) {
      throw new ForbiddenException()
    }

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
    const [user] = await lockUserRowsFirst(tx, [[userId, 'no key update']])
    const members = await this.lockProjectMembers(tx, projectId, currentUser)
    const member = members.find((m) => m.userId === user?.id)
    if (!member) throw apiError('ACTIVE_MEMBER_NOT_FOUND', HttpStatus.NOT_FOUND)
    assertCanRemoveMember(user, members)
    await tx
      .update(projectMembers)
      .set({ leftAt: new Date() })
      .where(eq(projectMembers.id, member.id))
  }
}
