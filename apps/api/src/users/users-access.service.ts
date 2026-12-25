import { Injectable } from '@nestjs/common'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import type { ActionKey, Role, TabKey, ViewPermissions } from '@crm/shared'
import { getHrScope } from '../common/hr-access.service'
import { exclusivelyMineIds, getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import { DatabaseService } from '../database/database.service'
import { projectMembers, teamMembers, visibleProjects, type User } from '../database/schema'
import { canAccessResume, type ManagerResumeScope } from '../resumes/resume-access'
import { assertArchiveCascadeInScope, assertManagerMayWriteUser } from './manager-user-writes'

/**
 * task-resume-base §4 — who gets the resume TAB on a senior's card. Delegates
 * to the same `canAccessResume` predicate the endpoints enforce, so the tab can
 * never be shown to someone the API would 403 (or hidden from someone it
 * allows). `canAccessResume` takes a `SessionUser`-shaped viewer; a `User` row
 * carries the same `id`/`role`, which is all the predicate reads.
 */
function canSeeResumeTab(viewer: User, target: User, managerScope?: ManagerResumeScope): boolean {
  return canAccessResume({ id: viewer.id, role: viewer.role }, target.id, 'read', managerScope)
}

/**
 * Manager-role plan PR 3 (design §5 "See users"): the roles of the people a MANAGER reads. An ADMIN
 * or another MANAGER sharing his team or project stays closed to him.
 */
export const MANAGER_READABLE_TARGET_ROLES: ReadonlySet<string> = new Set<Role>([
  'SENIOR',
  'JUNIOR',
  'HR',
  'DROP',
])

@Injectable()
export class UsersAccessService {
  constructor(private db: DatabaseService) {}

  /** Manager-role plan PR 3 (design §5): the people a MANAGER reads. */
  async managerReadableUserIds(managerId: string): Promise<Set<string>> {
    return (await getManagerScope(this.db, managerId)).readableUserIds
  }

  /**
   * Owner 2026-12-05: the people a MANAGER writes for — his read scope narrowed to the users
   * exclusively his, the same predicate as his user and document write gates (`isExclusivelyMine`).
   */
  async managerWritableUserIds(managerId: string): Promise<Set<string>> {
    return exclusivelyMineIds(this.db, managerId, [
      ...(await this.managerReadableUserIds(managerId)),
    ])
  }

  /** Manager-role plan PR 3, part 2a: a MANAGER's user write gate (`manager-user-writes.ts`). */
  async assertManagerMayWriteUser(managerId: string, userId: string): Promise<void> {
    await assertManagerMayWriteUser(this.db, managerId, userId)
  }

  /** Manager-role plan PR 3, part 2a (AC 5): a MANAGER's archive gate (`manager-user-writes.ts`). */
  async assertArchiveCascadeInScope(managerId: string, userId: string): Promise<void> {
    await assertArchiveCascadeInScope(this.db, managerId, userId)
  }

  async getViewPermissions(viewer: User, target: User): Promise<ViewPermissions> {
    const isSelf = viewer.id === target.id
    const isAdmin = viewer.role === 'ADMIN'
    const isHr = viewer.role === 'HR'
    const isSenior = viewer.role === 'SENIOR'
    const isJunior = viewer.role === 'JUNIOR'
    const isDrop = viewer.role === 'DROP'
    const isManager = viewer.role === 'MANAGER'
    const targetIsSenior = target.role === 'SENIOR'
    const targetIsDrop = target.role === 'DROP'
    // Legend subjects: SENIOR or DROP. Subject themselves cannot view/edit own legend.
    const targetIsLegendSubject = targetIsSenior || targetIsDrop

    const tabs: TabKey[] = []
    const actions: ActionKey[] = []
    const fields: Record<string, boolean> = {}
    // A MANAGER's standing towards the target, set by his branch for the resume-tab line below.
    let managerResumeScope: ManagerResumeScope | undefined

    const targetIsSalaryRole = target.role === 'JUNIOR' || target.role === 'HR'
    // Drop role - phase 1: DROP also has a share (drop_share_percent default 5).
    const targetIsShareRole =
      target.role === 'SENIOR' || target.role === 'ADMIN' || target.role === 'DROP'
    // HR has soft-skill tech stacks ("Рекрутинг", "Account Support", "1С") —
    // visible like dev stacks.
    const targetHasTechStack = true

    if (isAdmin) {
      // 'interviews' is no longer a profile tab — replaced by a header link
      // (showInterviewsLink) rendered in UserProfileShell for any SENIOR target.
      tabs.push('overview', 'finance', 'projects', 'team', 'requisites', 'documents')
      // 'contract' tab: ADMIN viewing a non-ADMIN employee (not self — admins have no contracts).
      if (!isSelf && target.role !== 'ADMIN') tabs.push('contract')
      if (!isSelf) {
        actions.push(
          'edit-profile',
          'change-role',
          'change-salary',
          'change-requisites',
          'set-note',
          'archive',
          // task-user-emails-invite: gated further on the frontend by
          // whether a PERSONAL row actually exists and is not yet
          // accepted (see the actionKeySchema comment) — always offered
          // to ADMIN here, same posture as every other action in this
          // list (edit-profile/archive/etc. are also always offered and
          // rely on the UI + the service's own state checks, not on
          // narrowing THIS list per-target).
          'resend-personal-invite',
          // security-review PR #623 round 4, owner decision: unlike the
          // action above, NOT further gated on canLogin state — must stay
          // usable both before and after an invite is accepted.
          'change-personal-email',
        )
      }
      // ADMIN viewing self: hide own salary/share/payment-method/registration-date KPIs (own
      // share is 50/50 with partner — not surfaced as user data). Otherwise full visibility.
      fields.salary = !isSelf && targetIsSalaryRole
      fields.share = !isSelf && targetIsShareRole
      // task-648-fix-round-1 (QA-HIGH-1/QA-MED-2). A PENDING (unconfirmed)
      // share change is a narrower surface than the ACTIVE share itself —
      // task file: "ожидающее значение — только ADMIN и сам синьор". ADMIN
      // proposed it (or is about to act on it), so ADMIN sees it for any
      // non-self target; HR see the ACTIVE `share` value (payroll
      // need-to-know) but must NOT learn a change is even proposed — see
      // `fields.sharePending` staying unset (false) in their own branches
      // below, and `buildProfileView`'s use of this flag instead of `share`.
      fields.sharePending = !isSelf && targetIsShareRole
      // task-manager-share-slider AC 3: a MANAGER's share of net profit, ADMIN only (#1578 SR-H-1).
      fields.managerShare = target.role === 'MANAGER'
      fields.paymentMethodKpi = !isSelf
      fields.registrationDate = !isSelf
      fields.techStack = targetHasTechStack
      fields.requisites = true
      // legalFullName (passport PII) — ADMIN always sees it (including self)
      fields.legalName = true
      // adminNote — ADMIN only, never self (internal staff note, not surfaced to subject)
      fields.adminNote = !isSelf
      // FOP PII (registrationAddress) — ADMIN + self
      fields.fopPii = true
      // Real contacts (email, phone, telegram) — visible to ADMIN always
      fields.realContacts = true
      // security-review PR #623 (SR-M-4): personalEmail is NOT covered by
      // realContacts — that flag is also true for HR viewing a teammate
      // (see the isHr branch below), and HR is deliberately barred from
      // EVER setting personalEmail (UsersController.createUser forces it
      // null for an HR actor) — a field too sensitive for HR to enter but
      // visible to HR to read is the same boundary enforced in only one of
      // its two places. ADMIN + self are the only viewers who may ever see
      // it; every other branch below leaves this at its `false` default.
      fields.personalContact = true
      // ADMIN can view/edit any SENIOR's or DROP's legend (subject excluded by isSelf check)
      fields.legend = targetIsLegendSubject && !isSelf
      // task-junior-ut-round2 §6: ADMIN sees + edits a JUNIOR's project credentials
      // section in that junior's profile. Never for self / non-JUNIOR targets.
      fields.projectCredentials = target.role === 'JUNIOR' && !isSelf
      fields.editCredentials = target.role === 'JUNIOR' && !isSelf
    } else if (isSelf) {
      // task-junior-ut-round2 §3 (security, data-leak): JUNIOR self-view is an
      // EXPLICIT allow-list — overview/requisites/documents only. JUNIOR must NOT
      // get projects/team/finance tabs: those surface the senior/drop identity and
      // project/team internals (same class as mapProject allow-list + RBAC audit
      // 2026-06-10). The junior hub (/crm/project) is their project surface.
      if (isJunior) {
        // task-junior-ut-round3 §6a: 'documents' removed from JUNIOR self-view
        // (data-privacy: /crm/project hub is the junior's primary project surface).
        tabs.push('overview', 'requisites')
      } else if (isDrop) {
        // task-drop-profile-rbac-r2 (Finding A): DROP self-view is trimmed to an
        // EXPLICIT allow-list — overview + requisites ONLY (UT decision: «карточка»).
        // Removed from the profile tab surface:
        //   - 'finance'  → DROP финансы видит на /crm/routing (роутинг-хаб), не во вкладке.
        //   - 'team'     → reachable via /crm/team/$teamId, not as a profile tab.
        //   - 'contract' → DROP смотрит контракт через /crm/documents (page-not-tab model),
        //                  не во вкладке профиля (раньше включался в UT finding 3a — теперь
        //                  перенесён на documents-страницу).
        //   - 'documents'→ already a dedicated /crm/documents page (like JUNIOR page-not-tab).
        //   - 'projects' → routing hub (/crm/routing) is the canonical surface.
        tabs.push('overview', 'requisites')
      } else if (isSenior || isHr) {
        tabs.push('overview', 'projects', 'team', 'requisites', 'documents')
        tabs.push('finance')
      } else if (isManager) {
        // manager-role plan PR 2 (AC 2): a MANAGER's own `/profile` is a self endpoint —
        // overview + requisites, like JUNIOR/DROP. QA-LOW-3 (#1593): plus his own contract, read
        // only (`assertMayReadUserContract` passes self; `contractWrite` stays unset).
        tabs.push('overview', 'requisites', 'contract')
      }
      // Any other self-viewing role gets no
      // self-view tab: an allowlist, not a fall-through to the SENIOR/HR surface.
      // SENIOR: interviews moved to header link; no separate tab here
      fields.salary = targetIsSalaryRole
      fields.share = targetIsShareRole
      // task-648-fix-round-1 (QA-HIGH-1): the affected SENIOR always sees
      // their OWN pending proposal (they are the one who must confirm it) —
      // see the ADMIN branch above for the general reasoning.
      fields.sharePending = targetIsShareRole
      fields.paymentMethodKpi = true
      fields.registrationDate = true
      fields.techStack = targetHasTechStack
      fields.requisites = true
      // legalFullName (passport PII) — owner always sees own legal name
      fields.legalName = true
      // adminNote — self does NOT see their own admin note (internal staff memo)
      fields.adminNote = false
      // FOP PII — owner always sees own registrationAddress
      fields.fopPii = true
      // Real contacts — owner sees own contacts
      fields.realContacts = true
      // SR-M-4 — see the ADMIN branch above for the full reasoning. Owner
      // always sees their own personal address.
      fields.personalContact = true
      // Subject cannot view/edit their own legend (new model: self-access removed)
      fields.legend = false
    } else if (isHr) {
      if (await this.isHrInTargetTeam(viewer.id, target)) {
        // task-hr-rbac-teammate-access §2: differentiate the HR tab surface by
        // target role. HR teammates are NOT senior/project subjects,
        // so they only expose overview + team (a lightweight teammate card) — never
        // 'projects' or 'interviews' (those are senior/project surfaces). SENIOR /
        // JUNIOR behaviour is unchanged (overview/projects/team [+interviews for
        // SENIOR]).
        const targetIsHrPeer = target.role === 'HR'
        if (targetIsHrPeer) {
          tabs.push('overview', 'team')
        } else {
          tabs.push('overview', 'projects', 'team')
          if (targetIsSenior) tabs.push('interviews')
        }
        fields.techStack = targetHasTechStack
        fields.registrationDate = true
        // adminNote — HR does not see admin notes
        fields.adminNote = false
        // FOP PII — HR does not see registrationAddress
        fields.fopPii = false
        // Real contacts — HR sees contacts (email/phone/telegram), including for an
        // HR teammate.
        fields.realContacts = true
        // HR can view/edit their SENIOR's or DROP's legend. HR targets
        // are not legend subjects, so this stays false for them (targetIsLegendSubject).
        fields.legend = targetIsLegendSubject
        // task-junior-ut-round2 §6: HR (sharing the target junior's team) sees +
        // edits that junior's project credentials in their profile. JUNIOR only —
        // false for HR / SENIOR targets.
        fields.projectCredentials = target.role === 'JUNIOR'
        fields.editCredentials = target.role === 'JUNIOR'
        // Financial / requisites / PII flags (salary, share, requisites, fopPii,
        // legalName) are intentionally left at their `false` default for HR — an
        // HR teammate's salary, payment requisites and FOP-PII stay
        // masked (null in buildProfileView), same as the existing SENIOR/JUNIOR
        // path. No new financial surface is opened by this teammate access.
      }
    } else if (isSenior) {
      // SENIOR cannot view JUNIOR profiles (identity hidden per RBAC rule #1).
      // SENIOR can view profiles of other non-JUNIOR members of their own projects —
      // but only when the target is also a project_member (HR in that project).
      // task-junior-ux-1-backend §6: SENIOR must NOT see other SENIOR/DROP profiles —
      // only JUNIOR members of their own projects are accessible (and those are blocked
      // above). In practice this means SENIOR→non-JUNIOR always gets zero tabs.
      // The isSeniorViewingOwnProjectMember helper is now restricted to JUNIOR-role
      // targets only, so SENIOR→SENIOR and SENIOR→DROP are blocked at the role check.
      if (target.role !== 'JUNIOR') {
        // SENIOR cannot view another SENIOR, DROP, HR or ADMIN profile
        // via the project-member path. Zero tabs — 403 at route level.
        // (Future: a separate "team-mate" path for HR could be added,
        //  but is explicitly out of scope per task-junior-ux-1-backend §2 side-fix.)
      }
      // target.role === 'JUNIOR': intentionally fall through with no tabs (403 at route level).
    } else if (isManager) {
      // manager-role plan PR 3 (design §5 "See users": people in scope, read). The overview card;
      // owner 2026-12-01 (review round 1 on PR #1559, SR-M-1 + the shared note): plus the
      // registration address, the legal name and the admin note of every user in his read scope.
      // The read scope is wider than the write scope: he writes only users who are exclusively his
      // (`assertManagerMayWriteUser`). The projects / team / requisites tabs and the
      // personal address stay closed.
      // PR 3b part 4: the contract tab (read = `assertMayReadUserContract`, the same scope and
      // roles as this branch); `contractWrite` mirrors `assertMayWriteUserContract` (a user
      // exclusively his). The resume tab follows the line below with `readable` (#1580: read = a
      // senior he reads; writes come from the resume response's own `canEdit`).
      if (
        MANAGER_READABLE_TARGET_ROLES.has(target.role) &&
        (await this.managerReadableUserIds(viewer.id)).has(target.id)
      ) {
        // Owner 2026-12-05: the documents tab, read only — the list scopes his reads
        // (`managerVisibilityClauses`); delete stays owner-or-ADMIN in the service.
        // Owner A2 2026-12-06: the finance tab — `GET /users/:id/transactions` answers the user's
        // rows of his snapshot only (`managerSnapshotScope`), stripped of counterparties.
        tabs.push('overview', 'finance', 'documents', 'contract')
        managerResumeScope = {
          readable: true,
          // Stryker disable next-line BooleanLiteral: equivalent — this scope only feeds the resume
          // tab's 'read' check, and `canAccessResume` reads `exclusive` only for 'write'.
          exclusive: false,
        }
        fields.contractWrite = await isExclusivelyMine(this.db, viewer.id, target.id)
        // #1615 g3 (owner 2026-12-10): archive (impact preview + archive) on a user exclusively his,
        // as `DELETE /users/:id` admits; the cascade is re-checked there (`assertArchiveCascadeInScope`).
        if (fields.contractWrite) actions.push('archive')
        fields.techStack = targetHasTechStack
        fields.registrationDate = true
        fields.realContacts = true
        fields.adminNote = true
        fields.fopPii = true
        fields.legalName = true
      }
    } else if (isJunior && targetIsLegendSubject) {
      // JUNIOR can view the legend of the SENIOR or DROP associated with their active project.
      // For SENIOR: projects.seniorId = target. For DROP: projects.dropId = target.
      // surfaces overview/projects/team tabs so the profile is reachable.
      // RBAC: JUNIOR sees SENIOR/DROP only through their legend persona.
      // Real contacts (email/phone/telegram) and FOP PII are hidden — these are
      // identity fields of the real person behind the legend.
      if (await this.isJuniorUnderLegendSubject(viewer.id, target.id)) {
        tabs.push('overview', 'projects', 'team')
        fields.techStack = targetHasTechStack
        fields.registrationDate = true
        fields.adminNote = false
        fields.fopPii = false
        // CRITICAL: JUNIOR must NOT see real contacts of their SENIOR/DROP.
        // The legend persona boundary requires this: JUNIOR interacts with the
        // client-facing persona, not the real identity behind it (OWASP A01).
        fields.realContacts = false
        fields.legend = true
      }
    }
    // task-drop-profile-lockdown: DROP has NO access to ANY other user's profile.
    // The previous "own-team open card" branch (Finding B from #202) is removed —
    // DROP→non-self always yields zero tabs → 403. DROP sees teammates' inline
    // contacts on the team page (/crm/team/$teamId), which is sufficient; there is
    // no profile surface for them. This tightens the model (less exposure) and
    // partially reverts finding B1 from #202. DROP self-view (overview+requisites,
    // Finding A) is unchanged — handled in the isSelf branch above.
    //
    // Other JUNIOR viewing non-SENIOR/non-DROP, DROP viewing ANY other
    // user, MANAGER viewing ANY other user (manager-role plan PR 2 default deny):
    // no tabs → 403.

    // task-resume-base §4: surface the 'resume' tab only on a SENIOR card (the
    // resume is a senior artefact — SeniorResumesService 404s for every other
    // target role, so the tab would be a dead end elsewhere) and only for
    // viewers the resume access table actually grants it to.
    //
    // Appended AFTER the role branches rather than inside each of them on
    // purpose: the rule is one row of one table, and restating it in the
    // ADMIN / isSelf / HR branches is exactly how such rules drift apart.
    //
    // `tabs.length > 0` is a deliberate NARROWING, not a second rule: this
    // task must not widen the PROFILE surface. HR access to the profile card
    // is team-scoped (isHrInTargetTeam) and an HR viewing a senior outside
    // their team currently gets zero tabs -> 403 on the whole profile. Adding
    // 'resume' unconditionally would have made that card reachable for the
    // first time — an RBAC regression smuggled in by a resume feature. The
    // resume ENDPOINTS still follow the §4 table as written (HR may read any
    // senior's resume); this line only governs which cards show the tab.
    if (targetIsSenior && tabs.length > 0 && canSeeResumeTab(viewer, target, managerResumeScope)) {
      tabs.push('resume')
    }

    return { tabs, actions, fields }
  }

  private async isHrInTargetTeam(hrId: string, target: User): Promise<boolean> {
    // Shared-team membership path: the target is visible to HR when both are
    // active members of at least one common team. Covers SENIOR, the
    // HR teammate-access path (task-hr-rbac-teammate-access §1) and DROP (owner
    // decision 2026-11-19: the HR of a drop-team opens its drop's profile). ADMIN is
    // never opened to HR via this branch. self is handled earlier by the isSelf
    // branch in getViewPermissions, so an HR target here is HR↔other-HR.
    if (target.role === 'SENIOR' || target.role === 'DROP' || target.role === 'HR') {
      const peers = await this.db.db
        .select({ teamId: teamMembers.teamId })
        .from(teamMembers)
        .where(and(eq(teamMembers.userId, hrId), isNull(teamMembers.leftAt)))
      if (peers.length === 0) return false
      const shared = await this.db.db
        .select({ teamId: teamMembers.teamId })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.userId, target.id),
            inArray(
              teamMembers.teamId,
              peers.map((m) => m.teamId),
            ),
            isNull(teamMembers.leftAt),
          ),
        )
      return shared.length > 0
    }
    if (target.role === 'JUNIOR') {
      // A JUNIOR is never a team_members row: reach them through the projects of the
      // HR's scope (the project's senior OR drop is in one of the HR's active teams).
      // task-project-draft-status: `visibleProjects` excludes DRAFT/REJECTED.
      const { seniorIds, dropIds } = await getHrScope(this.db, hrId)
      if (seniorIds.length === 0 && dropIds.length === 0) return false
      const scopeClauses = [
        ...(seniorIds.length ? [inArray(visibleProjects.seniorId, seniorIds)] : []),
        ...(dropIds.length ? [inArray(visibleProjects.dropId, dropIds)] : []),
      ]
      const targetActive = await this.db.db
        .select({ id: projectMembers.id })
        .from(projectMembers)
        .innerJoin(visibleProjects, eq(visibleProjects.id, projectMembers.projectId))
        .where(
          and(
            eq(projectMembers.userId, target.id),
            isNull(projectMembers.leftAt),
            or(...scopeClauses),
          ),
        )
      return targetActive.length > 0
    }
    return false
  }

  /**
   * SENIOR viewing a JUNIOR: true if the JUNIOR is an active project_member
   * on any project where projects.seniorId = seniorId.
   * (SENIOR lives in projects.seniorId, not in project_members.)
   */
  private async isSeniorViewingOwnProjectMember(
    seniorId: string,
    targetId: string,
  ): Promise<boolean> {
    // Find active projects owned by this SENIOR. task-project-draft-status:
    // sourced from `visibleProjects` — a DRAFT/REJECTED project has no real
    // members yet (narrow admin/approver path only), so this also closes a
    // pre-existing gap where this read never excluded archived projects either.
    const seniorProjects = await this.db.db
      // Stryker disable next-line ObjectLiteral: the SELECTED-COLUMNS shape is unobservable from this file's mocked unit specs (they stub `select()` to return canned rows regardless of the requested columns) — a wrong/empty column list is caught by the RBAC integration specs that exercise this exact SENIOR/JUNIOR visibility path against real seeded data, not by a mocked unit double.
      .select({ id: visibleProjects.id })
      .from(visibleProjects)
      .where(eq(visibleProjects.seniorId, seniorId))
    if (seniorProjects.length === 0) return false
    const projectIds = seniorProjects.map((p) => p.id)

    // Check if target is an active member of any of those projects
    const targetActive = await this.db.db
      .select({ id: projectMembers.id })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.userId, targetId),
          inArray(projectMembers.projectId, projectIds),
          isNull(projectMembers.leftAt),
        ),
      )
      .limit(1)
    return targetActive.length > 0
  }

  /**
   * JUNIOR viewing a SENIOR or DROP: true if the JUNIOR is an active project_member
   * on a non-archived project where projects.seniorId = targetId OR projects.dropId = targetId.
   * Same active-membership rule as LegendsService.juniorCanAccess.
   */
  private async isJuniorUnderLegendSubject(juniorId: string, targetId: string): Promise<boolean> {
    // Step 1: collect active project IDs for this JUNIOR. task-project-draft-
    // status: sourced from `visibleProjects` — a JUNIOR cannot legitimately be
    // a member of a still-DRAFT project (narrow admin/approver path only),
    // and a REJECTED one is equally not a real membership.
    const membership = await this.db.db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .innerJoin(visibleProjects, eq(projectMembers.projectId, visibleProjects.id))
      .where(and(eq(projectMembers.userId, juniorId), isNull(projectMembers.leftAt)))
      .limit(50)

    if (membership.length === 0) return false

    const projectIds = membership.map((m) => m.projectId)

    // Step 2: check if targetId is senior OR drop on any of those projects
    const matched = await this.db.db
      .select({
        id: visibleProjects.id,
        seniorId: visibleProjects.seniorId,
        dropId: visibleProjects.dropId,
      })
      .from(visibleProjects)
      .where(inArray(visibleProjects.id, projectIds))

    return matched.some((p) => p.seniorId === targetId || p.dropId === targetId)
  }
}
