import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { Role, SessionUser } from '@crm/shared'
import { ApprovalsService } from '../approvals/approvals.service'
import { apiError } from '../common/api-error'
import { getHrScope, hrScopeCoversProject, type HrScope } from '../common/hr-access.service'
import { isExclusivelyMine, type ScopeDb } from '../common/manager-scope'
import { DatabaseService } from '../database/database.service'
import { projects } from '../database/schema'
import { isManagerOwnedProject } from '../finance/income-share-snapshot.util'
import type { ProjectWithRelations } from './project-map.util'

/** `subjectType` the projects module registers its approvals under. */
export const PROJECT_APPROVAL_SUBJECT_TYPE = 'PROJECT'

/** Who creates a project and changes its members: asked of the session, then of the locked caller. */
export const PROJECT_WRITE_ROLES: readonly Role[] = ['ADMIN', 'HR', 'MANAGER']

/**
 * `subjectType` for a PROJECT-level senior-share-override change — distinct from
 * the draft-confirmation subject above: the same project id can carry a live
 * draft-confirmation proposal AND a live share-change proposal at once
 * (`uq_approvals_live_subject_approver` is keyed on subjectType, subjectId,
 * approverUserId).
 */
export const PROJECT_SENIOR_SHARE_SUBJECT_TYPE = 'PROJECT_SENIOR_SHARE'

/**
 * Manager-role plan PR 3: a MANAGER's project scope is `managerId = me` and not archived (owner Q1),
 * whatever the status — his own DRAFT / REJECTED project included (owner Q2).
 */
export function isManagersLiveProject(
  project: { managerId: string | null; archivedAt: Date | null },
  user: Pick<SessionUser, 'id' | 'role'>,
): boolean {
  return isManagersProject(project, user) && project.archivedAt === null
}

/**
 * #1615 g3 (owner 2026-12-10): his project in any archive state. The scope of his READS (an
 * archived project of his opens read-only) and of archive / unarchive / archive-impact. Every
 * other write keeps `isManagersLiveProject` or its own archived refusal.
 */
export function isManagersProject(
  project: { managerId: string | null },
  user: Pick<SessionUser, 'id' | 'role'>,
): boolean {
  return user.role === 'MANAGER' && project.managerId === user.id
}

/**
 * 403 unless `projectId` is a live project of the manager (`isManagersLiveProject`). An unknown
 * project gets the same 403 as a foreign one: no existence oracle.
 */
export async function assertManagersLiveProject(
  db: ScopeDb,
  managerId: string,
  projectId: string,
): Promise<void> {
  const [project] = await db.db
    .select({ managerId: projects.managerId, archivedAt: projects.archivedAt })
    .from(projects)
    .where(eq(projects.id, projectId))
  if (!project || !isManagersLiveProject(project, { id: managerId, role: 'MANAGER' })) {
    throw apiError('MANAGER_PROJECT_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
}

/**
 * Owner OQ-4: a MANAGER who is the project's senior never proposes, approves, rejects or withdraws a
 * senior-share change on it: the proposal is for himself. An ADMIN handles it.
 */
export function assertNotOwnSeniorShare(
  project: { seniorId: string },
  user: Pick<SessionUser, 'id' | 'role'>,
): void {
  if (user.role === 'MANAGER' && project.seniorId === user.id) {
    throw apiError('MANAGER_OWN_SENIOR_SHARE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }
}

/**
 * Owner decision 2026-12-03 (manager-role plan PR 5b): on a manager-owned project senior% is always
 * 0, so nobody — ADMIN or MANAGER — sets, proposes or approves a senior share there. Checked before
 * OQ-4 so the MANAGER sees the reason, not the generic own-share refusal.
 */
export function assertSeniorShareSettable(
  project: { seniorId: string; managerId: string | null },
  user: Pick<SessionUser, 'id' | 'role'>,
): void {
  if (isManagerOwnedProject(project)) {
    throw apiError('PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN', HttpStatus.BAD_REQUEST)
  }
  assertNotOwnSeniorShare(project, user)
}

/**
 * RBAC read-access guards for projects: draft/rejected visibility (404, not
 * 403), HR cross-team scoping. Extracted verbatim from ProjectsService.
 */
@Injectable()
export class ProjectAccessService {
  constructor(
    private readonly db: DatabaseService,
    private readonly approvals: ApprovalsService,
  ) {}

  /**
   * Enforces HR cross-team scoping on write paths.
   *
   * HR can only manage projects whose senior or drop belongs to one of HR's own teams.
   * ADMIN are unrestricted (no-op for them).
   * This helper is the single enforcement point for this class of RBAC check
   * (OWASP A01: Broken Access Control — cross-team IDOR).
   *
   * @param project - the target project's `seniorId` and `dropId` (either may be null)
   * @param user     - the acting user (SessionUser from JWT)
   * @param db       - the caller's transaction, for a check repeated under its locks
   */
  async assertHrCanManageProject(
    project: { seniorId: string | null; dropId: string | null; managerId?: string | null },
    user: SessionUser,
    db: ScopeDb = this.db,
  ): Promise<void> {
    // Manager-role plan PR 3 (design §5): a MANAGER manages only a project with
    // `managerId = me`. A caller that passes no `managerId` refuses him.
    if (user.role === 'MANAGER') {
      if (project.managerId !== user.id) {
        throw apiError('MANAGER_PROJECT_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
      }
      return
    }
    if (user.role !== 'HR') return
    if (!(await this.hrCoversProject(user.id, project, db))) {
      throw apiError('PROJECT_NOT_IN_YOUR_TEAMS', HttpStatus.FORBIDDEN)
    }
  }

  /**
   * Design §5 "Set a project's senior / drop, add project members": a MANAGER may place only a
   * user he created or who is already exclusively his. No-op for every other role.
   */
  async assertManagerMayStaff(
    userIds: (string | null | undefined)[],
    user: SessionUser,
    db: ScopeDb = this.db,
  ): Promise<void> {
    if (user.role !== 'MANAGER') return
    for (const id of userIds) {
      if (id && !(await isExclusivelyMine(db, user.id, id))) {
        throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
      }
    }
  }

  /**
   * A MANAGER's write on his own archived project is 400 `PROJECT_ALREADY_ARCHIVED` (owner Q1, the
   * same refusal as the member writes). Runs before `assertAccess`, which would answer 403; a
   * foreign project is left to `assertAccess` (403, or 404 for a draft) so nothing new leaks.
   */
  assertManagerProjectNotArchived(
    project: { managerId: string | null; archivedAt: Date | null },
    user: SessionUser,
  ): void {
    if (user.role === 'MANAGER' && project.managerId === user.id && project.archivedAt) {
      throw apiError('PROJECT_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
    }
  }

  /** The HR project scope (see `hrScopeCoversProject`). */
  async hrCoversProject(
    hrId: string,
    project: { seniorId: string | null; dropId: string | null },
    db: ScopeDb = this.db,
  ): Promise<boolean> {
    return hrScopeCoversProject(await this.getHrScope(hrId, db), project)
  }

  /** SENIOR and DROP user IDs that are active members of the HR's active teams. */
  getHrScope(hrId: string, db: ScopeDb = this.db): Promise<HrScope> {
    return getHrScope(db, hrId)
  }

  /**
   * SPEC-L-4: refuse a MANAGER on a foreign or archived ACTIVE project from a lightweight row,
   * before the caller loads the project with its people. Same outcome as `assertAccess`:
   * a missing project is 404; a non-ACTIVE one is left to `assertAccess` (404 unless an invited
   * approver); an ACTIVE one not `managerId = me` is 403 — his archived one opens (#1615 g3,
   * owner 2026-12-10). Other roles: no-op.
   */
  async assertManagerMayOpen(projectId: string, currentUser: SessionUser): Promise<void> {
    if (currentUser.role !== 'MANAGER') return
    const [row] = await this.db.db
      .select({ status: projects.status, managerId: projects.managerId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)
    if (!row) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (row.status !== 'ACTIVE') return
    if (!isManagersProject(row, currentUser)) throw new ForbiddenException()
  }

  async assertAccess(project: ProjectWithRelations, currentUser: SessionUser) {
    // task-project-draft-status, item 4 ("the narrow path to the draft") + decision
    // D1: a DRAFT or REJECTED project exists, for access purposes, ONLY for
    // ADMIN and the invited approvers (senior + drop, per the `approvals`
    // rows this.approvals.propose created in the SAME transaction as the
    // insert — see `create()`). A drop replaced while the project was a DRAFT was asked once and is
    // no longer a party (QA-M-1 of #1693), so being asked is not enough. Every other role
    // gets 404, not 403: a 403 would let a caller distinguish "not mine" from
    // "doesn't exist" from "not yet confirmed" by probing a known id
    // (existence-oracle, same reasoning `transaction-visibility.util.ts`'s
    // `assertTransactionVisible` documents for the identical choice).
    // MUST run BEFORE the ADMIN early-return below, since that
    // return is unconditional.
    if (project.status !== 'ACTIVE') {
      if (currentUser.role === 'ADMIN') return
      // Owner Q2: a MANAGER reads his own DRAFT / REJECTED project; a foreign one stays 404.
      // #1615 g3 (owner 2026-12-10): archived included, read-only.
      if (isManagersProject(project, currentUser)) return
      const isParty = project.seniorId === currentUser.id || project.dropId === currentUser.id
      const invited =
        isParty &&
        (await this.approvals.isApprover(PROJECT_APPROVAL_SUBJECT_TYPE, project.id, currentUser.id))
      if (invited) return
      throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    }
    if (currentUser.role === 'ADMIN') return
    if (currentUser.role === 'SENIOR' && project.seniorId === currentUser.id) return
    if (currentUser.role === 'HR' && (await this.hrCoversProject(currentUser.id, project))) return
    // Manager-role plan PR 3: projects scope = `managerId = me`, nothing else.
    // #1615 g3 (owner 2026-12-10, supersedes QA-MED-1): his archived project opens too, read-only —
    // the only callers are the detail read and `update`, which refuses an archived one first.
    if (isManagersProject(project, currentUser)) return
    if (
      currentUser.role === 'JUNIOR' &&
      project.members.some((m) => m.userId === currentUser.id && m.leftAt === null)
    ) {
      return
    }
    // Drop role - phase 1: DROP can see their own drop-projects.
    if (currentUser.role === 'DROP' && project.dropId === currentUser.id) return
    throw new ForbiddenException()
  }
}
