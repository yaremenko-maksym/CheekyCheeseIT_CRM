import { ForbiddenException, HttpStatus, Inject, Injectable, forwardRef } from '@nestjs/common'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { ArchiveImpact, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import { NotificationsService } from '../notifications/notifications.service'
import { projects, teamMembers, teams, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { UsersService } from '../users/users.service'
import { assertArchiveCascadeInScope, type WriteActor } from '../users/manager-user-writes'
import { TeamAuditLogService } from './team-audit-log.service'
import { assertAccess, assertManagerOwnsTeam, isHrOfTeam, isManagersTeam } from './team-access.util'
import { resolveManagerAssignment } from '../common/manager-assign'
import { isExclusivelyMine } from '../common/manager-scope'
import { archiveTeam, getTeamArchiveImpact, unarchiveTeam } from './team-archive.util'
import type { TeamArchiveDeps } from './team-archive.util'
import { indexTeamProjects, mapTeam } from './team-mapping.util'
import { addTeamMembers, lockJoinedTeam, lockJoiningUsers } from './team-members-write.util'
import {
  assertUserRole as assertUserRoleRead,
  fetchAllProjects as fetchAllProjectsRead,
  isActiveMemberOfTeam as isActiveMemberOfTeamRead,
  wasFormerMemberOfTeam as wasFormerMemberOfTeamRead,
} from './team-membership-read.util'
import { markSeniorDirty, markSeniorsDirty } from '../job-sourcing/dirty-producers'
import {
  addTeamMember,
  assertManagerStillMayAdd,
  assertSeniorOnNoActiveTeam,
  removeTeamMember,
} from './team-membership.util'
import type { TeamMembershipDeps } from './team-membership.util'
import type { ProjectWithMembers } from './team-mapping.util'

/**
 * The `teams` columns a write hands back to its caller: an explicit allow-list, so a new column
 * never leaks by default. `managerSharePercentOverride` is ADMIN-only and is deliberately absent
 * (#1578 SR-H-1): `create`, `update`, `createDropTeam` and `rotateSenior` are reachable by
 * non-ADMIN roles.
 */
export const TEAM_RESPONSE_COLUMNS = {
  id: teams.id,
  name: teams.name,
  type: teams.type,
  telegram: teams.telegram,
  managerId: teams.managerId,
  telegramChannel: teams.telegramChannel,
  notes: teams.notes,
  seniorSharePercentOverride: teams.seniorSharePercentOverride,
  archivedAt: teams.archivedAt,
  createdAt: teams.createdAt,
  updatedAt: teams.updatedAt,
}

/** A team row as `TEAM_RESPONSE_COLUMNS` returns it. */
export type TeamResponse = Omit<typeof teams.$inferSelect, 'managerSharePercentOverride'>

@Injectable()
export class TeamsService {
  constructor(
    private db: DatabaseService,
    @Inject(forwardRef(() => UsersService))
    private usersService: UsersService,
    private teamAuditLogService: TeamAuditLogService,
    // task-notification-types-producers (позиция 6). Производитель двух типов:
    // «вас добавили в команду» и «в команде новый участник».
    private readonly notifications: NotificationsService,
  ) {}

  /** Delegate: see `team-membership-read.util` (kept on the facade for UsersService). */
  async isActiveMemberOfTeam(teamId: string, userId: string): Promise<boolean> {
    return isActiveMemberOfTeamRead(this.db.db, teamId, userId)
  }

  /** Delegate: see `team-membership-read.util` (docblock carries the MED-1 rejoin-scope rationale). */
  async wasFormerMemberOfTeam(teamId: string, userId: string): Promise<boolean> {
    return wasFormerMemberOfTeamRead(this.db.db, teamId, userId)
  }

  private async fetchAllProjects(): Promise<ProjectWithMembers[]> {
    return fetchAllProjectsRead(this.db.db)
  }

  async create(name: string, seniorId: string, hrIds: string[], currentUser: SessionUser) {
    // HIGH-2 (security-review #328): POST /api/teams is ADMIN-only.
    // HR creates senior+team via POST /api/users (HrCreateSeniorDialog) — that is
    // the established HR workflow and is NOT this endpoint. Restricting to ADMIN
    // eliminates the HR-BOLA vector without breaking any existing HR UX.
    // Manager-role plan PR 3 (design §5): a MANAGER may build a team, only from people exclusively
    // his (the same BOLA class as SEC-02 below), and the team is his (`teams.managerId = me`).
    if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
      throw new ForbiddenException()
    }
    const managerId = currentUser.role === 'MANAGER' ? currentUser.id : null
    if (managerId) {
      for (const id of new Set([seniorId, ...hrIds])) {
        if (!(await isExclusivelyMine(this.db, managerId, id))) {
          throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
        }
      }
    }

    // SEC-02 (HIGH): validate roles of all supplied member IDs before any INSERT.
    // Without this check a caller could supply a victim SENIOR's id in hrIds
    // (or a non-SENIOR in seniorId) and gain getHrScope-based access to
    // that SENIOR's projects/documents (BOLA). Pattern follows createDropTeam.
    await this.assertUserRole(seniorId, 'SENIOR')
    for (const hrId of hrIds) {
      await this.assertUserRole(hrId, 'HR')
    }

    // Dual-active-senior guard: a SENIOR may only belong to ONE active team at a time.
    await assertSeniorOnNoActiveTeam(this.db.db, seniorId)

    // Wrap team + members INSERT in a transaction so a partial failure (team
    // inserted but members not) cannot leave an orphaned team row.
    const team = await this.db.db.transaction(async (tx) => {
      await lockJoiningUsers(tx, [seniorId, ...hrIds])
      const [inserted] = await tx
        .insert(teams)
        .values({ name, managerId })
        .returning(TEAM_RESPONSE_COLUMNS)
      if (!inserted) throw new Error('Failed to create team')

      const memberIds = [seniorId, ...hrIds]
      await addTeamMembers(
        tx,
        memberIds.map((userId) => ({ teamId: inserted.id, userId })),
      )
      await markSeniorDirty(tx, seniorId, 'senior.team')

      return inserted
    })

    return team
  }

  async findAll(currentUser: SessionUser, filter: { archived?: boolean | 'all' } = {}) {
    // round 7 (ut-44): tri-state filter — `'all'` returns both active and
    // archived teams (used by the «Все» tab); boolean keeps the legacy behavior.
    const archivedWhere =
      filter.archived === 'all'
        ? undefined
        : filter.archived === true
          ? isNotNull(teams.archivedAt)
          : isNull(teams.archivedAt)
    const [allTeams, allProjects] = await Promise.all([
      this.db.db.query.teams.findMany({
        ...(archivedWhere ? { where: archivedWhere } : {}),
        with: { members: { with: { user: true } } },
      }),
      this.fetchAllProjects(),
    ])

    // Backlog 370: projects grouped by senior once, not scanned per team.
    const index = indexTeamProjects(allProjects, currentUser)
    let filtered = allTeams
    if (currentUser.role === 'HR') {
      // HR sees every team they are an active HR member of, DROP-type included
      // (owner decision 2026-11-19 reverses task-hr-team-exclude-drop: the HR of a
      // drop-team works it, and `findOne` already let them open it by id).
      filtered = allTeams.filter((t) => isHrOfTeam(t, currentUser.id))
    } else if (currentUser.role === 'DROP') {
      // Drop role - phase 1 (task-drop-1-backend AC1). EXPLICIT branch: a DROP
      // sees ONLY teams where they are a current static member (their own
      // drop-team — created by `createDropTeam` with drop + HR).
      // The JUNIOR project-derivation below MUST NOT apply to DROP (a drop is
      // never derived into another senior's team via a project), so this
      // branch is kept separate and deliberately narrow. Contract pinned by
      // teams.drop.spec.ts: own team visible / foreign team hidden / never
      // "all teams". Membership is ACTIVE-only (`leftAt === null`) per the
      // task spec (`team_members.user_id = drop.id AND left_at IS NULL`) — a
      // drop removed from a team must not keep seeing it.
      filtered = allTeams.filter((t) =>
        t.members.some((m) => m.userId === currentUser.id && m.leftAt === null),
      )
    } else if (currentUser.role === 'SENIOR' || currentUser.role === 'JUNIOR') {
      // SENIOR/JUNIOR: show teams where they are a static member
      // For JUNIORs derived from projects, also include teams where their senior is
      // HIGH-1: `leftAt === null` — a soft-deleted (removed) static membership
      // must not keep the team visible. Mirrors the DROP branch above.
      filtered = allTeams.filter((t) => {
        if (t.members.some((m) => m.userId === currentUser.id && m.leftAt === null)) return true
        if (currentUser.role === 'JUNIOR') {
          // Check if this team's senior has an active project with this junior
          // MED-2 (security-review round 2): `leftAt === null` — a rotated-out
          // senior's team_members row must not seed this lookup (mirrors the
          // same fix in mapTeam). Without it, a detached senior could keep
          // granting their old juniors visibility into a team they left, or a
          // stale row could shadow the CURRENT senior and wrongly deny access.
          const senior = t.members.find((m) => m.user?.role === 'SENIOR' && m.leftAt === null)
          if (senior) {
            const seniorProjects = index.bySenior.get(senior.userId) ?? []
            return seniorProjects.some((p) =>
              p.members.some((m) => m.userId === currentUser.id && m.leftAt === null),
            )
          }
        }
        return false
      })
    } else if (currentUser.role === 'MANAGER') {
      // Manager-role plan PR 3 (design §5): teams scope = `teams.managerId = me`; his own membership
      // row grants nothing. #1615 g3 (owner 2026-12-10): his archived teams too — the SQL `archived`
      // filter above already decides which archive state shows.
      filtered = allTeams.filter((t) => isManagersTeam(t, currentUser))
    } else if (currentUser.role !== 'ADMIN') {
      // manager-role plan PR 2 (AC 3): deny tail. A role no branch above names sees no team.
      filtered = []
    }

    return filtered.map((t) => mapTeam(t, allProjects, currentUser, index))
  }

  async findOne(id: string, currentUser: SessionUser) {
    const [team, allProjects] = await Promise.all([
      this.db.db.query.teams.findFirst({
        where: eq(teams.id, id),
        with: { members: { with: { user: true } } },
      }),
      this.fetchAllProjects(),
    ])
    if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
    assertAccess(team, currentUser, allProjects)
    return mapTeam(team, allProjects, currentUser)
  }

  async update(
    id: string,
    name: string,
    telegram: string | null | undefined,
    notes: string | null | undefined,
    currentUser: SessionUser,
    telegramChannel?: string | null | undefined,
    extra?: {
      // task-team-senior-share-override. Optional team-level override for
      // the SENIOR's share percent. Integer 0-100 or null (clear). Defined
      // when the PATCH body explicitly carries the field (a JSON `null` is
      // distinct from "absent" because zod's `.optional().nullable()`
      // surfaces both). Validation (range / integer) lives in the shared
      // updateTeamSchema; this method only enforces RBAC.
      seniorSharePercentOverride?: number | null | undefined
      managerId?: string | null | undefined
    },
  ) {
    // SPEC-M-1 (AC 4): `managerId` is ADMIN only, refused before any other check.
    const managerId = await resolveManagerAssignment(this.db, extra?.managerId, currentUser)
    // General mutations require ADMIN or HR; manager-role plan PR 3, part 2 adds a MANAGER on his
    // own live team (checked below).
    if (
      currentUser.role !== 'ADMIN' &&
      currentUser.role !== 'HR' &&
      currentUser.role !== 'MANAGER'
    ) {
      throw new ForbiddenException()
    }

    const team = await this.db.db.query.teams.findFirst({
      where: eq(teams.id, id),
      with: { members: { with: { user: true } } },
    })
    if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)

    // HR scope check: HR may only update teams they are a member of.
    if (currentUser.role === 'HR' && !isHrOfTeam(team, currentUser.id)) {
      throw new ForbiddenException()
    }
    assertManagerOwnsTeam(team, currentUser)

    // HIGH-1 (security-review #328): gate on REAL VALUE CHANGE, not key presence.
    // The controller always calls updateTeamSchema.parse() which produces an
    // object that carries `seniorSharePercentOverride` as a key even when the
    // client body omitted it (zod .optional() yields `undefined`, not absent).
    // Object.prototype.hasOwnProperty therefore always returns true, causing HR
    // to receive 403 when editing only name/notes.  Fix: compare incoming value
    // against the stored value and only block when it actually changes.
    const incomingOverride =
      extra !== undefined &&
      Object.prototype.hasOwnProperty.call(extra, 'seniorSharePercentOverride')
        ? (extra.seniorSharePercentOverride ?? null)
        : undefined // key absent → no override intent

    const storedOverride = team.seniorSharePercentOverride ?? null
    const overrideChanged = incomingOverride !== undefined && incomingOverride !== storedOverride

    // SEC-04 (MED): seniorSharePercentOverride gates separately from general
    // team-update RBAC. The override is snapshotted into
    // transactions.senior_share_percent at income-creation time, so it has
    // direct financial impact. Mirrors the project-level override guard in
    // ProjectsService (~:610-618). HR may update name/notes/telegram but
    // CANNOT change the financial override.
    if (overrideChanged && currentUser.role !== 'ADMIN') {
      throw apiError('TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN', HttpStatus.FORBIDDEN)
    }

    const [updated] = await this.db.db
      .update(teams)
      .set({
        name,
        ...(telegram !== undefined ? { telegram } : {}),
        ...(telegramChannel !== undefined ? { telegramChannel } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(incomingOverride !== undefined ? { seniorSharePercentOverride: incomingOverride } : {}),
        ...(managerId !== undefined ? { managerId } : {}),
        updatedAt: new Date(),
      })
      .where(eq(teams.id, id))
      .returning(TEAM_RESPONSE_COLUMNS)

    // SEC-04 audit: record when seniorSharePercentOverride changes so there is
    // a traceable history of financial-impact edits. Written after UPDATE so
    // the audit row is only created when the DB write succeeded.
    if (overrideChanged) {
      // security-review round 2 (authz-hardening): attribute to the real
      // operator under impersonation — see sessionUserSchema.impersonatorId's
      // doc for the full rationale.
      await this.teamAuditLogService.record({
        actorId: currentUser.impersonatorId ?? currentUser.id,
        targetId: id,
        action: 'team_updated',
        changes: {
          seniorSharePercentOverride: { before: storedOverride, after: incomingOverride },
        },
      })
    }
    if (managerId !== undefined && managerId !== team.managerId) {
      await this.teamAuditLogService.record({
        actorId: currentUser.impersonatorId ?? currentUser.id,
        targetId: id,
        action: 'team_updated',
        changes: { managerId: { before: team.managerId, after: managerId } },
      })
    }

    return updated
  }

  /** Delegate: see `team-archive.util` (pair-cascade via UsersService.archive). */
  async archive(teamId: string, currentUser: SessionUser) {
    return archiveTeam(this.archiveDeps(), teamId, currentUser)
  }

  /** Delegate: see `team-archive.util`. */
  async unarchive(teamId: string, currentUser: SessionUser) {
    return unarchiveTeam(this.archiveDeps(), teamId, currentUser)
  }

  /** Delegate: see `team-archive.util`. */
  async getArchiveImpact(teamId: string, currentUser: SessionUser): Promise<ArchiveImpact> {
    return getTeamArchiveImpact(this.archiveDeps(), teamId, currentUser)
  }

  /** Late-bound closures: `archiveDropTeam`/`findOne` resolve on `this` at call time. */
  private archiveDeps(): TeamArchiveDeps {
    return {
      db: this.db.db,
      usersService: this.usersService,
      archiveDropTeam: (teamId, tx, expectedDropId, actor) =>
        this.archiveDropTeam(teamId, tx, expectedDropId, actor),
      findOne: (teamId, currentUser) => this.findOne(teamId, currentUser),
    }
  }

  /** Delegate: see `team-membership.util` (RBAC + soft-delete/re-add + member-added notifications). */
  async addMember(teamId: string, userId: string, currentUser: SessionUser) {
    return addTeamMember(this.membershipDeps(), teamId, userId, currentUser)
  }

  /** Delegate: see `team-membership.util`. */
  async removeMember(teamId: string, userId: string, currentUser: SessionUser) {
    return removeTeamMember(this.membershipDeps(), teamId, userId, currentUser)
  }

  private membershipDeps(): TeamMembershipDeps {
    return {
      db: this.db.db,
      teamAuditLogService: this.teamAuditLogService,
      notifications: this.notifications,
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Drop role - phase 1: drop-team primitives
  //
  // Strictly additive. The legacy senior-team methods above (`create`,
  // `archive`, `addMember`, `removeMember`, `mapTeam` SENIOR branch) are
  // UNCHANGED. All drop-team behavior lives in the methods below.
  // ──────────────────────────────────────────────────────────────────────────

  private async assertUserRole(
    userId: string,
    expectedRole: 'DROP' | 'SENIOR' | 'HR',
    tx?: DrizzleTx,
    genericMessage = false,
  ): Promise<void> {
    return assertUserRoleRead(this.db.db, userId, expectedRole, tx, genericMessage)
  }

  /**
   * Create a drop-team for an existing DROP user. Used by
   * `UsersService.createDrop` inside a single transaction so the DROP user
   * insert + team creation either commit together or roll back together.
   *
   * Validations:
   *  - `dropId.role === 'DROP'`
   *  - `hrIds.length >= 1` and every hrId has `role === 'HR'`
   *
   * Telegram channel is stored on `teams.telegram_channel` (column already
   * exists from 0007). No standalone `telegram` field on the drop-team —
   * spec keeps that for senior-team comms only. `managerId` is the creating
   * MANAGER (manager-role plan PR 3), null for an ADMIN.
   */
  async createDropTeam(
    dropId: string,
    hrIds: string[],
    telegramChannel: string | null,
    tx?: DrizzleTx,
    managerId: string | null = null,
  ): Promise<TeamResponse> {
    if (hrIds.length < 1) {
      throw apiError('HR_REQUIRED_MINIMUM_ONE', HttpStatus.BAD_REQUEST)
    }
    const handle = tx ?? this.db.db
    await this.assertUserRole(dropId, 'DROP', tx)
    for (const hrId of hrIds) await this.assertUserRole(hrId, 'HR', tx)

    const dropUser = await handle
      .select()
      .from(users)
      .where(eq(users.id, dropId))
      .then((rows) => rows[0])
    if (!dropUser) throw apiError('DROP_NOT_FOUND', HttpStatus.BAD_REQUEST)
    await lockJoiningUsers(handle, [dropId, ...hrIds])

    const inserted = await handle
      .insert(teams)
      .values({
        name: `Команда ${dropUser.displayName}`,
        type: 'DROP',
        telegramChannel: telegramChannel ?? null,
        managerId,
      })
      .returning(TEAM_RESPONSE_COLUMNS)
    const team = inserted[0]
    if (!team) throw new Error('Failed to create drop team')

    const memberIds = [dropId, ...hrIds]
    await addTeamMembers(
      handle,
      memberIds.map((userId) => ({ teamId: team.id, userId })),
    )
    return team
  }

  /**
   * Archive a drop-team. Caller is `UsersService.archiveDrop` (drop-user
   * archive cascade) or `TeamsService.archive` (explicit team-archive entry
   * point, itself now wrapped in a transaction — see AC10 note on the
   * caller).
   *
   * Cascades (per spec §7, revised by task-archive-pending-modal AC9):
   *  - Drop-projects of this team's drop → `archivedAt=now()`.
   *  - Active SENIOR in this team → `team_members.leftAt=now()`. SENIOR is
   *    NOT archived (their user row stays active; they become teamless).
   *    Pre-existing rotation mechanic, unrelated to AC9 — a senior is never a
   *    project_member/team_member the salary cron reads for THIS person's own
   *    pay (their income comes via `projects.seniorId`, not team membership).
   *  - HR in this team, and JUNIOR on the drop-projects, are
   *    LEFT ALONE (owner decision 2026-08-19, AC9): archiving the drop's
   *    team/projects is not archiving them — their own `archivedAt` is what
   *    the salary cron reads, and the cascade never touches it. An earlier
   *    revision of this method DID detach both; that was removed here.
   *  - `teams.archivedAt=now()`.
   *
   * Returns `{ archivedProjects, detachedSeniorId }` so the UI can render
   * a confirmation toast.
   */
  async archiveDropTeam(
    teamId: string,
    tx?: DrizzleTx,
    expectedDropId?: string,
    actor?: WriteActor,
  ): Promise<{ archivedProjects: number; detachedSeniorId: string | null }> {
    const handle = tx ?? this.db.db
    // security-review PR #584 round 2 (MED-4): same row-lock rationale as
    // UsersService.archive/archiveDrop — this is the SECOND layer, reached
    // from all three entry points (TeamsService.archive DROP branch,
    // UsersService.archiveDrop, UsersService.archive DROP branch), so it
    // closes the race even for a caller that forgot its own lock. `.for()`
    // is a no-op outside an open transaction (no caller does that today —
    // all three pass `tx`), so this stays harmless if `handle` is ever the
    // bare pool.
    // Round 5 on PR #1559 (SO-R4-3 / SR-R5-L-1): the drop's user row first, then the team row, the
    // order `archiveDrop` and the drop guard of `addTeamMember` take, so neither deadlocks with
    // this path, and a project create for the drop (it locks the same user row) waits for the
    // archive. One statement finds and locks the active drop member(s) of the team.
    const lockedDrops = await handle
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.role, 'DROP'),
          sql`${users.id} in (select ${teamMembers.userId} from ${teamMembers} where ${teamMembers.teamId} = ${teamId} and ${teamMembers.leftAt} is null)`,
        ),
      )
      .for('update')
    const team = await handle
      .select()
      .from(teams)
      .where(eq(teams.id, teamId))
      .for('update')
      .then((rows) => rows[0])
    if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (team.type !== 'DROP') {
      throw apiError('TEAM_DROP_TEAMS_ONLY', HttpStatus.BAD_REQUEST)
    }
    if (team.archivedAt) throw apiError('TEAM_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)

    const now = new Date()
    // Resolve the drop owner (DROP member of this team).
    const dropRows = await handle
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(eq(teamMembers.teamId, teamId), eq(users.role, 'DROP'), isNull(teamMembers.leftAt)),
      )
    // Round 6 on PR #1559 (SO-R5-4): legacy data with two active drops has no "the" drop to act on.
    if (dropRows.length > 1) throw apiError('TEAM_ALREADY_HAS_DROP', HttpStatus.BAD_REQUEST)
    const dropId = dropRows[0]?.userId ?? null
    // SO-R5-3/4: the drop acted on is the one locked above, and the one the caller archives.
    const lockedDrop = dropId === null || lockedDrops.some((d) => d.id === dropId)
    // R10-L-3: the route/archive id may be an uppercase uuid; the stored id is lowercase.
    const expectedLower = expectedDropId?.toLowerCase()
    if (!lockedDrop || (expectedLower !== undefined && dropId !== expectedLower)) {
      throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
    }
    // #1615 g3 (CR-H-2 / SR-H-1): a MANAGER's drop cascade is checked here, under the drop + team
    // locks and before any write, so no drop project added or reassigned since a pre-check escapes it.
    if (actor?.role === 'MANAGER' && dropId) {
      await assertArchiveCascadeInScope({ db: handle }, actor.id, dropId)
    }

    // Detach the active SENIOR (if any) — leftAt=now, user row untouched.
    const seniorMember = await handle
      .select({ id: teamMembers.id, userId: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(eq(teamMembers.teamId, teamId), eq(users.role, 'SENIOR'), isNull(teamMembers.leftAt)),
      )
      .then((rows) => rows[0])
    const detachedSeniorId = seniorMember?.userId ?? null
    if (seniorMember) {
      await handle
        .update(teamMembers)
        .set({ leftAt: now })
        .where(eq(teamMembers.id, seniorMember.id))
      // MED-1 (security-review round 4, follow-up to #436): record the
      // detach with role='SENIOR' — this is now the POSITIVE evidence
      // `TeamsService.wasFormerMemberOfTeam` requires (see its docblock).
      // `archiveDropTeam` has no caller-supplied SessionUser in scope
      // (called from a transactional cascade in UsersService.archiveDrop /
      // TeamsService.archive as well as this controller path), so
      // `actorId: null` — acceptable per review: this is an audit-trail
      // entry proving WHAT happened (a senior was detached from THIS team),
      // not an accountability record of WHO clicked the button (the parent
      // `team_archived`/`user_archived` audit rows already carry the real
      // actor for that).
      await this.teamAuditLogService.record(
        {
          actorId: null,
          targetId: teamId,
          action: 'team_member_removed',
          changes: {
            userId: { before: seniorMember.userId, after: null },
            role: { before: 'SENIOR', after: null },
          },
        },
        tx,
      )
    }

    // Archive drop-projects (projects.dropId === this team's drop user).
    // AC9: project_members (JUNIOR) are NOT detached — see the docblock above.
    let archivedProjects = 0
    if (dropId) {
      const dropProjects = await handle
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.dropId, dropId), isNull(projects.archivedAt)))
      for (const p of dropProjects) {
        await handle
          .update(projects)
          .set({ archivedAt: now, updatedAt: now })
          .where(eq(projects.id, p.id))
        archivedProjects += 1
      }
    }

    // AC9: HR team_members are NOT detached any more — see the
    // docblock above. (SENIOR was already detached above — pre-existing,
    // unrelated rotation mechanic.)

    // Drop-archive round 2 (B1): archive the DROP user itself — the team
    // and the drop are a paired entity, mirrored from the SENIOR-team pair
    // semantics. Senior is intentionally NOT archived (just detached). The
    // ArchiveConfirmDialog copy in B3 reflects this: "будут архивированы:
    // профиль дропа, команда…, drop-проекты". Without this update the
    // dialog promised something the backend wouldn't deliver.
    if (dropId) {
      await handle
        .update(users)
        .set({ archivedAt: now, updatedAt: now })
        .where(eq(users.id, dropId))
    }

    await handle.update(teams).set({ archivedAt: now, updatedAt: now }).where(eq(teams.id, teamId))

    // R9-M-1: the senior's dirty mark (advisory lock) goes after every row write above, so the
    // lock is never held while a row lock is still wanted (lock order: rows, then advisory).
    if (seniorMember) await markSeniorDirty(handle, seniorMember.userId, 'senior.team')

    return { archivedProjects, detachedSeniorId }
  }

  /**
   * Rotate the active SENIOR of a drop-team. Caller is ADMIN, an HR of
   * this team, or the MANAGER of this live team (RBAC check below). The new senior cannot already be in
   * another active team — caller must archive/detach first. The current
   * active senior (if any) gets `leftAt=now()`; the new senior is added
   * as a member. DROP stays.
   */
  async rotateSenior(
    teamId: string,
    newSeniorId: string,
    currentUser: SessionUser,
  ): Promise<TeamResponse> {
    const seniorRow = { role: users.role, archivedAt: users.archivedAt }
    const teamRow = { type: teams.type, archivedAt: teams.archivedAt, managerId: teams.managerId }
    const notActiveSenior = ([u]: { role: string; archivedAt: Date | null }[]): boolean =>
      u?.role !== 'SENIOR' || u.archivedAt !== null
    const wrongRole = () => apiError('TEAM_USER_NOT_FOUND_OR_WRONG_ROLE', HttpStatus.BAD_REQUEST)
    // The team and RBAC checks: ADMIN, HR of this team, or (issue #1615 group 4) a MANAGER on a live
    // DROP team he manages, to a senior exclusively his.
    const assertMayRotate = async (
      tx: DrizzleTx,
      [team]: { type: string; archivedAt: Date | null; managerId: string | null }[],
    ): Promise<void> => {
      if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
      if (team.type !== 'DROP') throw apiError('TEAM_DROP_TEAMS_ONLY', HttpStatus.BAD_REQUEST)
      if (team.archivedAt) throw apiError('TEAM_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
      if (currentUser.role === 'MANAGER') {
        await assertManagerStillMayAdd(tx, team, newSeniorId, currentUser)
      } else if (currentUser.role !== 'ADMIN') {
        if (currentUser.role !== 'HR') throw new ForbiddenException()
        const isHrHere = await tx
          .select()
          .from(teamMembers)
          .where(
            and(
              eq(teamMembers.teamId, teamId),
              eq(teamMembers.userId, currentUser.id),
              isNull(teamMembers.leftAt),
            ),
          )
          .then((rows) => rows[0])
        if (!isHrHere) throw new ForbiddenException()
      }
    }
    const rotation = this.db.db.transaction(async (tx) => {
      // SR-M-3 (PR #1620): no lock until the request is known good. A user row locked FOR UPDATE
      // blocks the FK KEY SHARE of the audit insert, so locking an acting HR / MANAGER here
      // (`newSeniorId` = another rotation's actor) closed a cycle. The team and RBAC checks run
      // first, so an out-of-scope caller learns nothing about `newSeniorId`; then the senior
      // read refuses a non-SENIOR (the actor is never one) before this request holds anything.
      await assertMayRotate(tx, await tx.select(teamRow).from(teams).where(eq(teams.id, teamId)))
      const unlocked = await tx.select(seniorRow).from(users).where(eq(users.id, newSeniorId))
      if (notActiveSenior(unlocked)) throw wrongRole()
      // SR-L-4: a senior already on a team (this team's own one included) is refused before the
      // lock too. Otherwise a rotation naming T's senior holds `users(S)` while a concurrent add to T
      // holds the team row and waits on S for its notification's FK KEY SHARE: 40P01.
      await assertSeniorOnNoActiveTeam(tx, newSeniorId)
      // Every role takes the same locks, in the order of PR #1559 (the new senior's user row, then
      // the team row), and every check is repeated on the locked rows: two rotations of one team
      // serialise on the team row, so neither deadlocks (40P01) nor leaves two active seniors
      // (SR-L-1). A change during the wait answers as it would have before it.
      const locked = await tx
        .select(seniorRow)
        .from(users)
        .where(eq(users.id, newSeniorId))
        .for('update')
      if (notActiveSenior(locked)) throw wrongRole()
      // NO KEY UPDATE, not UPDATE: it still conflicts with itself, `archiveDropTeam`'s FOR UPDATE
      // and a `managerId` / `archivedAt` write, but lets the FK KEY SHARE of audit and membership
      // inserts through, so archiving the acting HR / MANAGER mid-rotate cannot close a cycle
      // (CR-M-5).
      await assertMayRotate(
        tx,
        await tx.select(teamRow).from(teams).where(eq(teams.id, teamId)).for('no key update'),
      )

      // The senior's role was proven on the locked row above.
      // Reject if new senior already has an active team membership (repeated under the locks).
      await assertSeniorOnNoActiveTeam(tx, newSeniorId)

      const now = new Date()
      // Detach current senior if present.
      const currentSenior = await tx
        .select({ id: teamMembers.id, userId: teamMembers.userId })
        .from(teamMembers)
        .innerJoin(users, eq(users.id, teamMembers.userId))
        .where(
          and(eq(teamMembers.teamId, teamId), eq(users.role, 'SENIOR'), isNull(teamMembers.leftAt)),
        )
        .then((rows) => rows[0])
      if (currentSenior) {
        await tx
          .update(teamMembers)
          .set({ leftAt: now })
          .where(eq(teamMembers.id, currentSenior.id))
        // MED-1 (security-review round 4, follow-up to #436): record the
        // detach with role='SENIOR' — the POSITIVE evidence
        // `TeamsService.wasFormerMemberOfTeam` now requires (see its
        // docblock). `currentUser` is on hand here (unlike
        // `archiveDropTeam`), so attribute to the real actor.
        await this.teamAuditLogService.record(
          {
            actorId: currentUser.impersonatorId ?? currentUser.id,
            targetId: teamId,
            action: 'team_member_removed',
            changes: {
              userId: { before: currentSenior.userId, after: null },
              role: { before: 'SENIOR', after: null },
            },
          },
          tx,
        )
      }

      await addTeamMembers(tx, [{ teamId, userId: newSeniorId }])
      const updated = await tx
        .update(teams)
        .set({ updatedAt: now })
        .where(eq(teams.id, teamId))
        .returning(TEAM_RESPONSE_COLUMNS)
      // Both seniors, locked in sorted id order (SR-L-2), after the team row (SR-R7-L-1).
      const swapped = currentSenior ? [currentSenior.userId, newSeniorId] : [newSeniorId]
      await markSeniorsDirty(tx, swapped, 'senior.team')
      return updated[0]!
    })
    // Safety net only: the lock order above closes every known cycle (PR #1620 fix round 3), and
    // the specs pass without this. A deadlock that still gets through is a 409, never a 500.
    return rotation.catch((err: unknown) => {
      if (isDeadlock(err)) {
        throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
      }
      throw err
    })
  }

  /**
   * Attach an existing SENIOR (with no active team) to a drop-team that has
   * no active senior. Used by:
   *  - the create-senior flow with `teamMode='JOIN_DROP_TEAM'`
   *  - the rejoin-team endpoint for an orphaned senior
   *  - a future standalone "assign senior" action on the drop-team page
   *
   * Validations:
   *  - team exists, `type='DROP'`, not archived
   *  - team has no active senior
   *  - senior exists, `role='SENIOR'`, has no other active team membership
   *
   * RBAC is delegated to callers (createUser, rejoin-team controller, etc.)
   * because this primitive is reused from several entry points. The `tx`
   * arg is supplied when callers want atomicity with their outer flow.
   */
  async addSeniorToDropTeam(teamId: string, seniorId: string, tx?: DrizzleTx): Promise<void> {
    // The membership and its dirty row (r5 4.6 S5) commit together even for a tx-less caller.
    if (!tx) return this.db.db.transaction((t) => this.addSeniorToDropTeam(teamId, seniorId, t))
    const handle = tx
    const team = await handle
      .select()
      .from(teams)
      .where(eq(teams.id, teamId))
      .then((rows) => rows[0])
    if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (team.type !== 'DROP') {
      throw apiError('TEAM_DROP_TEAMS_ONLY', HttpStatus.BAD_REQUEST)
    }
    if (team.archivedAt) throw apiError('TEAM_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)

    await this.assertUserRole(seniorId, 'SENIOR', tx, true)
    await lockJoiningUsers(handle, [seniorId])
    await lockJoinedTeam(handle, teamId)

    const existingSenior = await handle
      .select()
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(eq(teamMembers.teamId, teamId), eq(users.role, 'SENIOR'), isNull(teamMembers.leftAt)),
      )
      .then((rows) => rows[0])
    if (existingSenior) {
      throw apiError('TEAM_ALREADY_HAS_SENIOR', HttpStatus.BAD_REQUEST)
    }

    await assertSeniorOnNoActiveTeam(handle, seniorId)

    await addTeamMembers(handle, [{ teamId, userId: seniorId }])
    await markSeniorDirty(handle, seniorId, 'senior.team')
  }
}
