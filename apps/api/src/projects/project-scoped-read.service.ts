import { HttpStatus, Injectable } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import type { DropProjectDto, SessionUser } from '@crm/shared'
import { ApprovalsService } from '../approvals/approvals.service'
import { apiError } from '../common/api-error'
import { HrAccessService } from '../common/hr-access.service'
import { DatabaseService } from '../database/database.service'
import {
  nonDeletedTransactions,
  projects,
  teamMembers,
  users,
  type Project,
} from '../database/schema'
import { PROJECT_APPROVAL_SUBJECT_TYPE } from './project-access.service'
import type { ProjectWithRelations } from './project-map.util'

/**
 * Self-scoped project reads that are not the project-DTO path: the DROP's own
 * project feed and the HR-contact lookup. Collaborator of `ProjectsService`.
 */
@Injectable()
export class ProjectScopedReadService {
  constructor(
    private readonly db: DatabaseService,
    private readonly hrAccess: HrAccessService,
    private readonly approvals: ApprovalsService,
  ) {}

  /** See `ProjectsService.findDropOwnProjects` for the full contract. */
  async findDropOwnProjects(currentUser: SessionUser): Promise<DropProjectDto[]> {
    if (currentUser.role !== 'DROP') {
      throw apiError('DROP_PROJECT_ACCESS_DENIED', HttpStatus.FORBIDDEN)
    }

    const dropProjects = (await this.db.db.query.projects.findMany({
      // No archivedAt filter: drop sees both active and closed own projects
      // (decision D1 — the drop is an invited approver, so a still-DRAFT or REJECTED
      // project they were asked about belongs on their own list too). status is derived from
      // archivedAt + projects.status in the mapping below.
      where: eq(projects.dropId, currentUser.id),
      with: { senior: { columns: { displayName: true } } },
    })) as Array<Project & { senior: { displayName: string } | null }>
    // SR-L-1 of #1712: the rule of `findAll` and of the detail. A drop set on a REJECTED project was
    // never asked, so the project is not on his list either.
    const invitedProjectIds = await this.approvals.listSubjectIdsForApprover(
      PROJECT_APPROVAL_SUBJECT_TYPE,
      currentUser.id,
    )
    const ownProjects = dropProjects.filter(
      (p) => p.status === 'ACTIVE' || invitedProjectIds.has(p.id),
    )

    // Batch-count this drop's DROP_INCOME rows per project in one read (self-
    // scoped: receiverId = self). Avoids a per-project query.
    // security-review PR #456 round 2: sourced from the `nonDeletedTransactions`
    // VIEW — a deleted income cannot inflate this badge no matter what (see
    // schema.ts's doc on the view). `projects/` is outside `finance/`, so this
    // is exactly the cross-module case the round-1 scanner failed to hold.
    const dropIncomes = await this.db.db
      .select({ projectId: nonDeletedTransactions.projectId })
      .from(nonDeletedTransactions)
      .where(
        and(
          eq(nonDeletedTransactions.type, 'DROP_INCOME'),
          eq(nonDeletedTransactions.receiverId, currentUser.id),
        ),
      )
    const incomesByProject = new Map<string | null, number>()
    for (const tx of dropIncomes) {
      incomesByProject.set(tx.projectId, (incomesByProject.get(tx.projectId) ?? 0) + 1)
    }

    return ownProjects.map((p) => ({
      id: p.id,
      companyName: p.companyName,
      seniorDisplayName: p.senior?.displayName ?? '',
      incomesCount: incomesByProject.get(p.id) ?? 0,
      // SR-M-2 (task-project-draft-status, security-review round 3): this DTO
      // only ever had a 2-value status (active/closed) — before this fix it
      // derived it from `archivedAt` ALONE, so a DRAFT or REJECTED project
      // (never archived) showed as 'active', indistinguishable from a
      // confirmed one, on the drop's own finance-facing list. A DRAFT/
      // REJECTED project cannot yet accept transactions (decision D2) — it belongs on
      // the SAME "not yet usable" side of this boolean-shaped enum as an
      // archived one, not on the 'active' side.
      status:
        p.archivedAt === null && p.status === 'ACTIVE' ? ('active' as const) : ('closed' as const),
    }))
  }

  /** See `ProjectsService.getHrContact` for the full contract. */
  async getHrContact(
    projectId: string,
    currentUser: SessionUser,
  ): Promise<{
    displayName: string | null
    telegram: string | null
    phone: string | null
    avatarUrl: string | null
  }> {
    const project = (await this.db.db.query.projects.findFirst({
      where: eq(projects.id, projectId),
      with: { senior: true, drop: true, members: { with: { user: true } }, legend: true },
    })) as ProjectWithRelations | undefined

    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)

    // RBAC: ADMIN, active JUNIOR member, HR of project's team
    const isAdmin = currentUser.role === 'ADMIN'
    const isActiveJunior =
      currentUser.role === 'JUNIOR' &&
      project.members.some((m) => m.userId === currentUser.id && m.leftAt === null)
    const isTeamHr =
      currentUser.role === 'HR' && (await this.hrAccess.hrCoversProject(currentUser.id, project))

    if (!isAdmin && !isActiveJunior && !isTeamHr) {
      throw apiError('NO_HR_CONTACT_ACCESS', HttpStatus.FORBIDDEN)
    }

    // Anchor on the senior's active team, or the drop's for a drop-project whose
    // senior was rotated out of every team.
    const anchorIds = [project.seniorId, project.dropId].filter((id): id is string => id !== null)

    // Senior's team first, then the drop's: the first anchor team that has an
    // active HR gives the contact.
    let hrRow: {
      displayName: string | null
      telegram: string | null
      phone: string | null
      avatarUrl: string | null
    } | null = null
    for (const anchorId of anchorIds) {
      const membership = await this.db.db.query.teamMembers.findFirst({
        where: and(eq(teamMembers.userId, anchorId), isNull(teamMembers.leftAt)),
      })
      if (!membership) continue
      hrRow = await this.db.db
        .select({
          displayName: users.displayName,
          telegram: users.telegram,
          phone: users.phone,
          avatarUrl: users.avatarUrl,
        })
        .from(teamMembers)
        .innerJoin(users, eq(users.id, teamMembers.userId))
        .where(
          and(
            eq(teamMembers.teamId, membership.teamId),
            eq(users.role, 'HR'),
            isNull(teamMembers.leftAt),
          ),
        )
        .limit(1)
        .then((rows) => rows[0] ?? null)
      if (hrRow) break
    }

    return {
      displayName: hrRow?.displayName ?? null,
      telegram: hrRow?.telegram ?? null,
      phone: hrRow?.phone ?? null,
      avatarUrl: hrRow?.avatarUrl ?? null,
    }
  }
}
