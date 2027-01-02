import { HttpStatus, Injectable, Logger } from '@nestjs/common'
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import type { EffectiveTeam, PendingSeniorShare, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { hrScopeCoversProject } from '../common/hr-access.service'
import { getManagerScope } from '../common/manager-scope'
import { ApprovalsService } from '../approvals/approvals.service'
import { DatabaseService } from '../database/database.service'
import { projects, teamMembers, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import {
  PROJECT_APPROVAL_SUBJECT_TYPE,
  PROJECT_SENIOR_SHARE_SUBJECT_TYPE,
  isManagersProject,
  ProjectAccessService,
} from './project-access.service'
import { mapProjectToDto, type ProjectWithRelations } from './project-map.util'
import { buildPendingSeniorShareDto } from './project-share.util'
import { buildEffectiveTeam, type EffectiveTeamRow } from './project-team.util'
import { canSeePendingSeniorShare } from './project-visibility.util'

type TeamOverridesBySeniorId = Map<
  string,
  { id: string; seniorSharePercentOverride: number | null }[]
>

type DbHandle = DatabaseService['db'] | DrizzleTx

type TeamMembershipRow = {
  userId: string
  team: { id: string; seniorSharePercentOverride: number | null; archivedAt: Date | null }
}

/**
 * The project-DTO read path: loads a project with its relations and assembles
 * the viewer-masked response DTO. Collaborator of `ProjectsService` (and of the
 * draft / share / archive clusters), so none of them needs a `ProjectsService`
 * back-reference just to answer with a project.
 */
@Injectable()
export class ProjectReadService {
  private readonly logger = new Logger(ProjectReadService.name)

  constructor(
    private readonly db: DatabaseService,
    private readonly access: ProjectAccessService,
    private readonly approvals: ApprovalsService,
  ) {}

  /**
   * Pre-computes the active senior-team overrides for every senior referenced
   * by the supplied projects, in one DB hit. The result feeds `mapProjectToDto`
   * so each row carries `effectiveSeniorSharePercent` +
   * `effectiveSeniorShareSource` without an N+1 round-trip per project. Keyed
   * by `senior.id`.
   *
   * `null` = the query FAILED (backlog 187). `mapProjectToDto` then reports the
   * effective senior share as `null` instead of resolving it without the team
   * step (a silently wrong percent). The failure is logged without query
   * parameters.
   */
  async loadTeamOverridesBySenior(
    projects: ProjectWithRelations[],
    db: DbHandle = this.db.db,
  ): Promise<TeamOverridesBySeniorId | null> {
    const seniorIds = Array.from(
      new Set(
        projects
          .map((p) => p.seniorId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    )
    const map: TeamOverridesBySeniorId = new Map()
    if (seniorIds.length === 0) return map

    // Use the relational query API instead of a raw `db.select(...).from(...)`
    // join chain so existing service-spec mocks (which only stub the
    // `db.query.<entity>.find*` surface) keep working without a wholesale
    // mock rewrite.
    let rows: TeamMembershipRow[]
    try {
      rows = (await db.query.teamMembers.findMany({
        where: and(inArray(teamMembers.userId, seniorIds), isNull(teamMembers.leftAt)),
        with: { team: true },
      })) as unknown as TeamMembershipRow[]
    } catch (err) {
      // Error name only: a Drizzle query error message embeds the SQL and its params.
      this.logger.error({
        event: 'team_overrides_load_failed',
        seniorCount: seniorIds.length,
        errorName: err instanceof Error ? err.name : typeof err,
      })
      // A failed statement has already aborted the caller's transaction: its COMMIT would roll back
      // without an error, and the caller would answer with a decision that was not kept.
      if (db !== this.db.db) throw err
      return null
    }

    for (const row of rows) {
      if (!row.team || row.team.archivedAt !== null) continue
      const list = map.get(row.userId) ?? []
      list.push({
        id: row.team.id,
        seniorSharePercentOverride: row.team.seniorSharePercentOverride ?? null,
      })
      map.set(row.userId, list)
    }
    return map
  }

  /**
   * Resolves the `pendingSeniorShare` DTO field for a single project — the
   * async counterpart to the (synchronous) masking `mapProjectToDto` applies.
   * `null` whenever there is no live PENDING proposal, determined by
   * `ApprovalsService.getStatus` — NEVER by `pendingSeniorSharePercentOverride`'s
   * own null-ness (that column can legitimately hold `null` WHILE pending — see
   * the column's own schema comment).
   */
  async loadPendingSeniorShare(
    project: Pick<
      ProjectWithRelations,
      'id' | 'seniorId' | 'managerId' | 'pendingSeniorSharePercentOverride' | 'senior'
    >,
    // NOT optional — every call site already computes this via
    // `loadTeamOverridesBySenior` before calling in, so an optional-chaining
    // `?.` here had no live path where it could ever short-circuit. `.get(
    // senior.id)` returning `undefined` (this senior has no team override) is
    // the real, exercised case the `?? []` downstream still covers.
    teamOverridesBySeniorId: TeamOverridesBySeniorId | null,
    db: DbHandle = this.db.db,
  ): Promise<PendingSeniorShare | null> {
    const { senior } = project
    if (!senior) return null
    const status = await this.approvals.getStatus(PROJECT_SENIOR_SHARE_SUBJECT_TYPE, project.id, db)
    if (status !== 'PENDING') return null
    const open = await this.approvals.findOpenShare(
      PROJECT_SENIOR_SHARE_SUBJECT_TYPE,
      project.id,
      db,
    )
    if (!open) return null
    // shortcut: on a failed overrides load (null) `effectivePercentAfterApproval` still resolves
    // without the team step — the schema field is non-nullable and hiding the proposal would block
    // the approver; widen `pendingSeniorShareSchema` (with UI copy) to fix it properly.
    const proposed = { ...project, pendingSeniorSharePercentOverride: open.percent }
    return {
      ...buildPendingSeniorShareDto(proposed, senior, teamOverridesBySeniorId ?? new Map()),
      approvalId: open.approvalId,
    }
  }

  async findAll(currentUser: SessionUser, filter: { archived?: boolean | 'all' } = {}) {
    // round 7 (ut-44): tri-state filter — `'all'` returns both active and
    // archived projects (used by the «Все» tab); boolean keeps legacy behavior.
    const archivedWhere =
      filter.archived === 'all'
        ? undefined
        : filter.archived === true
          ? isNotNull(projects.archivedAt)
          : isNull(projects.archivedAt)
    const allProjects = await this.db.db.query.projects.findMany({
      ...(archivedWhere ? { where: archivedWhere } : {}),
      with: { senior: true, drop: true, members: { with: { user: true } }, legend: true },
    })

    let filtered = allProjects as ProjectWithRelations[]

    // task-project-draft-status, item 4 ("a narrow path to the draft") + decision
    // D1: a DRAFT/REJECTED project is dropped from the list UNLESS the viewer
    // is ADMIN or was invited to approve it (senior/drop, current OR any past
    // generation — see `ApprovalsService.isApprover`'s own doc for why "ever
    // asked" is correct here). Runs BEFORE the per-role filters below.
    // Owner Q2: a MANAGER skips it; his own filter below keeps his DRAFT / REJECTED projects.
    if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
      const invitedProjectIds = await this.approvals.listSubjectIdsForApprover(
        PROJECT_APPROVAL_SUBJECT_TYPE,
        currentUser.id,
      )
      filtered = filtered.filter((p) => p.status === 'ACTIVE' || invitedProjectIds.has(p.id))
    }

    if (currentUser.role === 'SENIOR') {
      // SENIOR sees their own senior-projects (legacy) AND drop-projects of
      // their current drop-team (Phase 1 visibility — full drop-project
      // distribution lands in Phase 2). The base senior-project filter is
      // unchanged.
      const ownerProjects = filtered.filter((p) => p.seniorId === currentUser.id)
      // Drop role - phase 1: senior in drop-team sees the team's drop-projects.
      const dropTeam = await this.db.db.query.teamMembers.findFirst({
        where: and(eq(teamMembers.userId, currentUser.id), isNull(teamMembers.leftAt)),
        with: { team: true },
      })
      let dropProjects: ProjectWithRelations[] = []
      if (dropTeam?.team?.type === 'DROP') {
        // Find this drop-team's DROP user, then projects with dropId === that user.
        const dropMember = await this.db.db
          .select({ userId: teamMembers.userId })
          .from(teamMembers)
          .innerJoin(users, eq(users.id, teamMembers.userId))
          .where(
            and(
              eq(teamMembers.teamId, dropTeam.teamId),
              eq(users.role, 'DROP'),
              isNull(teamMembers.leftAt),
            ),
          )
          .then((rows) => rows[0])
        if (dropMember) {
          dropProjects = filtered.filter((p) => p.dropId === dropMember.userId)
        }
      }
      // Dedupe by id (senior+drop overlap is unlikely but possible).
      const merged = new Map<string, ProjectWithRelations>()
      for (const p of [...ownerProjects, ...dropProjects]) merged.set(p.id, p)
      filtered = Array.from(merged.values())
    } else if (currentUser.role === 'HR') {
      // HR scope: the project's senior OR its drop is in one of the HR's active teams.
      const scope = await this.access.getHrScope(currentUser.id)
      filtered = filtered.filter((p) => hrScopeCoversProject(scope, p))
    } else if (currentUser.role === 'JUNIOR') {
      filtered = filtered.filter((p) =>
        p.members.some((m) => m.userId === currentUser.id && m.leftAt === null),
      )
    } else if (currentUser.role === 'DROP') {
      // Drop role - phase 1: DROP sees only drop-projects they own.
      filtered = filtered.filter((p) => p.dropId === currentUser.id && p.archivedAt === null)
    } else if (currentUser.role === 'MANAGER') {
      // Manager-role plan PR 3 (design §5): `managerId = me`. #1615 g3 (owner 2026-12-10): his
      // archived ones too — the SQL `archived` filter above already decides which archive state shows.
      filtered = filtered.filter((p) => isManagersProject(p, currentUser))
    } else if (currentUser.role !== 'ADMIN') {
      // Allowlist: ADMIN sees all; a role outside the five above (a retired one included) sees none.
      filtered = []
    }

    // task-team-senior-share-override. Batch-load team overrides for every
    // senior referenced by the filtered set so `mapProject` resolves the
    // effective share + source without N+1 queries.
    const teamOverridesBySeniorId = await this.loadTeamOverridesBySenior(filtered)
    // task-project-status-filter-ui. Batch-load rejection reasons for every
    // REJECTED project in the filtered set — one round trip for the whole
    // list, not one per row. The `.length` guard here (not just inside
    // `getRejectionReasons`) is deliberate: it keeps `this.approvals` free
    // of a call at all — not just a cheap one — for the common case where
    // nothing in the list was ever rejected, same reasoning as the
    // `listSubjectIdsForApprover` ADMIN-skip a few lines up.
    const rejectedIds = filtered.filter((p) => p.status === 'REJECTED').map((p) => p.id)
    const rejectionReasonByProjectId =
      rejectedIds.length > 0
        ? await this.approvals.getRejectionReasons(PROJECT_APPROVAL_SUBJECT_TYPE, rejectedIds)
        : new Map<string, string>()
    // SPEC-M-2 (PR #646 fix-round 1). Same batched-lookup, same zero-cost
    // guard, for the DRAFT side (see mapProject's own doc for why this
    // exists — the caption needs "who's STILL pending", not "does the
    // project have a drop at all").
    const draftIds = filtered.filter((p) => p.status === 'DRAFT').map((p) => p.id)
    const pendingApproverIdsByProjectId =
      draftIds.length > 0
        ? await this.approvals.getPendingApproverIds(PROJECT_APPROVAL_SUBJECT_TYPE, draftIds)
        : new Map<string, Set<string>>()
    return filtered.map((p) =>
      mapProjectToDto(
        p,
        teamOverridesBySeniorId,
        currentUser.role,
        rejectionReasonByProjectId,
        pendingApproverIdsByProjectId,
      ),
    )
  }

  async findOne(id: string, currentUser: SessionUser) {
    // SPEC-L-4: a MANAGER's scope refusal runs before the project is loaded with its people.
    await this.access.assertManagerMayOpen(id, currentUser)
    const project = (await this.db.db.query.projects.findFirst({
      where: eq(projects.id, id),
      with: { senior: true, drop: true, members: { with: { user: true } }, legend: true },
    })) as ProjectWithRelations | undefined

    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.access.assertAccess(project, currentUser)

    const teamOverridesBySeniorId = await this.loadTeamOverridesBySenior([project])
    // Same batched lookup as `findAll`, narrowed to this one project — the call
    // is skipped outright (not just internally short-circuited) for every
    // project that isn't REJECTED.
    const rejectionReasonByProjectId =
      project.status === 'REJECTED'
        ? await this.approvals.getRejectionReasons(PROJECT_APPROVAL_SUBJECT_TYPE, [project.id])
        : new Map<string, string>()
    // Same guarded shape as the REJECTED lookup just above, for the DRAFT side.
    const pendingApproverIdsByProjectId =
      project.status === 'DRAFT'
        ? await this.approvals.getPendingApproverIds(PROJECT_APPROVAL_SUBJECT_TYPE, [project.id])
        : new Map<string, Set<string>>()
    // JUNIOR must not see effectiveTeam — it contains senior/HR
    // identity. We skip the computation entirely (saves DB round-trip) and
    // return undefined so the field is absent from the JUNIOR DTO.
    const effectiveTeam =
      currentUser.role === 'JUNIOR'
        ? undefined
        : await this.computeEffectiveTeam(project, currentUser)
    // SR-M-2: the senior's team need not be his; a MANAGER reads only the HRs in his people scope.
    if (currentUser.role === 'MANAGER' && effectiveTeam) {
      const readable = (await getManagerScope(this.db, currentUser.id)).readableUserIds
      effectiveTeam.hrs = effectiveTeam.hrs.filter((hr) => readable.has(hr.userId))
    }
    // Skip the lookup for anyone who is not ADMIN or the affected SENIOR —
    // `mapProjectToDto` masks the field for every other role, same "don't pay
    // for a value nobody sees" reasoning as effectiveTeam immediately above.
    const pendingSeniorShare = canSeePendingSeniorShare(currentUser.role)
      ? await this.loadPendingSeniorShare(project, teamOverridesBySeniorId)
      : null
    return {
      ...mapProjectToDto(
        project,
        teamOverridesBySeniorId,
        currentUser.role,
        rejectionReasonByProjectId,
        pendingApproverIdsByProjectId,
        pendingSeniorShare,
      ),
      effectiveTeam,
    }
  }

  /**
   * Effective team is a computed view (NOT a snapshot at archive time).
   * - senior: project.seniorId resolved to a user row (typed for SENIOR — but we widen to allow ADMIN-owned projects).
   * - hrs: active team_members (leftAt IS NULL) of senior's team.
   * - juniors: active project_members of THIS project (leftAt IS NULL).
   *
   * After unarchive, this naturally reflects the current senior's team — if HR changed
   * while archived, the new HR appears here without restoring leftAt rows.
   */
  async computeEffectiveTeam(
    project: ProjectWithRelations,
    viewer: Pick<SessionUser, 'id' | 'role'>,
  ): Promise<EffectiveTeam> {
    // Resolve senior's team via team_members where userId = senior.id.
    // The query stays here; the pure assembly + masking is `buildEffectiveTeam`.
    const teamRows: EffectiveTeamRow[] = project.senior
      ? await this.loadSeniorTeamRows(project.senior.id)
      : // Stryker disable next-line ArrayDeclaration: equivalent mutant — a stray element is never a row with role 'HR', so buildEffectiveTeam's role filter discards it and hrs stays empty either way.
        []
    return buildEffectiveTeam(project, viewer, teamRows)
  }

  async loadSeniorTeamRows(seniorId: string): Promise<EffectiveTeamRow[]> {
    const seniorMembership = await this.db.db.query.teamMembers.findFirst({
      where: and(eq(teamMembers.userId, seniorId), isNull(teamMembers.leftAt)),
    })
    if (!seniorMembership) return []
    const teamId = seniorMembership.teamId
    return this.db.db
      .select({
        id: teamMembers.id,
        userId: teamMembers.userId,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        avatarDocumentId: users.avatarDocumentId,
        role: users.role,
      })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt)))
  }

  /**
   * Re-fetches + maps a project for the approve/reject/cancel response.
   *
   * `rejectionReasonByProjectId` — the caller builds this directly instead of
   * this method deriving it, because the callers need it built two different
   * ways: `rejectDraft` already has the reason it just wrote in scope (passes a
   * single-entry map); `approveDraft` omits it — its result is never REJECTED,
   * so `mapProjectToDto`'s default empty map is exactly right, and deliberately
   * NOT the same "batch-query `getRejectionReasons`" path `findAll`/`findOne`
   * use (would be a DB round trip for a value that can never matter here).
   *
   * No access check here: the caller's own write proves it. So approve / reject of a DRAFT pass their
   * transaction as `db` and read under the project lock (SR-H-1 of #1712): after the commit the drop
   * may be replaced, and the old one must not read the new one's name and share.
   */
  async loadForResponse(
    id: string,
    currentUser: SessionUser,
    rejectionReasonByProjectId?: Map<string, string>,
    db: DbHandle = this.db.db,
  ) {
    const project = (await db.query.projects.findFirst({
      where: eq(projects.id, id),
      with: { senior: true, drop: true, members: { with: { user: true } }, legend: true },
    })) as ProjectWithRelations | undefined
    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    const teamOverridesBySeniorId = await this.loadTeamOverridesBySenior([project], db)
    // Computed HERE (not by the caller, unlike rejectionReasonByProjectId
    // above) because it needs the SAME guard for BOTH callers: `rejectDraft`'s
    // result is always REJECTED (never needs it — the mapper's own status check
    // already yields `[]`), but `approveDraft`'s result can legitimately still
    // be DRAFT (partial agreement — the other invited approver hasn't decided
    // yet), and in that case the response SHOULD carry the remaining pending
    // approver, not an empty array from a caller that never asked.
    const pendingApproverIdsByProjectId =
      project.status === 'DRAFT'
        ? await this.approvals.getPendingApproverIds(
            PROJECT_APPROVAL_SUBJECT_TYPE,
            [project.id],
            db,
          )
        : new Map<string, Set<string>>()
    // This response path is shared by approveDraft / rejectDraft /
    // approveSeniorShareChange / rejectSeniorShareChange /
    // cancelSeniorShareChange — the caller may just have resolved a share
    // proposal (or a draft proposal while a share proposal ALSO happens to be
    // live), so it resolves this rather than trusting which action got it here.
    //
    // But only for a viewer who may SEE it: the mapper masks the field for every
    // role except ADMIN and the affected SENIOR, so resolving it for any
    // other viewer would be a round-trip whose result is thrown away one line later. `findOne`
    // applies this exact gate; the two response paths must agree about who may
    // even ask.
    const pendingSeniorShare = canSeePendingSeniorShare(currentUser.role)
      ? await this.loadPendingSeniorShare(project, teamOverridesBySeniorId, db)
      : null
    return mapProjectToDto(
      project,
      teamOverridesBySeniorId,
      currentUser.role,
      rejectionReasonByProjectId,
      pendingApproverIdsByProjectId,
      pendingSeniorShare,
    )
  }
}
