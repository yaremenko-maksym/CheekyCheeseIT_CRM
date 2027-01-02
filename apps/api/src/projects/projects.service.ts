import {
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  forwardRef,
} from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type {
  ArchiveImpact,
  CreateProjectDto,
  DropProjectDto,
  HiredProjectDto,
  PendingSeniorShare,
  SessionUser,
  UpdateProjectDto,
} from '@crm/shared'
import {
  DROP_PROJECT_SENIOR_SHARE_PERCENT,
  NOTIFICATION_TITLES,
  projectPaymentTypeSchema,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { NotificationsService } from '../notifications/notifications.service'
import { ApprovalsService } from '../approvals/approvals.service'
import { HrAccessService } from '../common/hr-access.service'
import { lockSessionActor } from '../common/lock-session-actor'
import { resolveManagerAssignment } from '../common/manager-assign'
import { resolveTeamManagerId } from '../common/manager-scope'
import { DatabaseService } from '../database/database.service'
import { resolveSeniorCut } from '../finance/income-share-snapshot.util'
import { projects, users, type Interview, type User } from '../database/schema'
import { withDeadlockRetry } from '../database/pg-errors'
import {
  assertSeniorShareSettable,
  ProjectAccessService,
  PROJECT_APPROVAL_SUBJECT_TYPE,
  PROJECT_WRITE_ROLES,
} from './project-access.service'
import { ProjectArchiveService } from './project-archive.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { ProjectDraftService } from './project-draft.service'
import { ProjectInterviewSeedService } from './project-interview-seed.service'
import { ProjectMembersService } from './project-members.service'
import { ProjectReadService } from './project-read.service'
import { ProjectScopedReadService } from './project-scoped-read.service'
import { ProjectShareChangeService } from './project-share-change.service'
import { canSeePendingSeniorShare } from './project-visibility.util'
import { mapProjectToDto, type ProjectWithRelations } from './project-map.util'
import { assertLogoDocument, bindLogoDocument } from './project-logo.util'
import {
  assertWriteFinanceFieldsAllowed,
  buildProjectUpdateData,
  lockProjectStaff,
  resolveActiveDropId,
  writeProjectUpdate,
} from './project-update-data.util'
import { UsersService } from '../users/users.service'
import {
  isDropOverrideChange,
  isSeniorOverrideChange,
  pickSeniorDefault,
  resolveOverrideEffective,
} from './project-share.util'
import type { DrizzleTx } from '../database/types'
import { markProjectClientDirty } from '../job-sourcing/dirty-producers'

@Injectable()
export class ProjectsService {
  constructor(
    private db: DatabaseService,
    private projectAuditLogService: ProjectAuditLogService,
    @Inject(forwardRef(() => UsersService))
    private usersService: UsersService,
    private readonly hrAccess: HrAccessService,
    private readonly approvals: ApprovalsService,
    // task-notification-types-producers (позиция 6). Производитель трёх типов:
    // «вас добавили в проект», «ждёт решения: новый проект» и — через шов
    // `notifyPendingSeniorShareProposed` ниже — «ждёт решения: новая доля».
    private readonly notifications: NotificationsService,
    // Optional so the many positional `new ProjectsService(a..f)` spec
    // factories keep working; Nest injects the provider, otherwise it is
    // built from the same db/approvals the service already holds.
    @Optional() access?: ProjectAccessService,
    @Optional() members?: ProjectMembersService,
    @Optional() read?: ProjectReadService,
    @Optional() draft?: ProjectDraftService,
    @Optional() archiveService?: ProjectArchiveService,
    @Optional() shareChange?: ProjectShareChangeService,
    @Optional() interviewSeed?: ProjectInterviewSeedService,
    @Optional() scopedRead?: ProjectScopedReadService,
  ) {
    this.access = access ?? new ProjectAccessService(db, approvals)
    this.read = read ?? new ProjectReadService(db, this.access, approvals)
    this.members = members ?? new ProjectMembersService(db, this.access, notifications)
    this.draft = draft ?? new ProjectDraftService(db, approvals, this.read, notifications)
    this.shareChange =
      shareChange ??
      new ProjectShareChangeService(db, approvals, this.read, projectAuditLogService, notifications)
    this.archiveService =
      archiveService ??
      new ProjectArchiveService(
        db,
        projectAuditLogService,
        usersService,
        this.read,
        this.shareChange,
      )
    this.interviewSeed = interviewSeed ?? new ProjectInterviewSeedService(approvals, notifications)
    this.scopedRead = scopedRead ?? new ProjectScopedReadService(db, hrAccess, approvals)
  }

  private readonly access: ProjectAccessService
  private readonly members: ProjectMembersService
  private readonly read: ProjectReadService
  private readonly draft: ProjectDraftService
  private readonly archiveService: ProjectArchiveService
  private readonly shareChange: ProjectShareChangeService
  private readonly interviewSeed: ProjectInterviewSeedService
  private readonly scopedRead: ProjectScopedReadService

  /** task-project-draft-status. `subjectType` this module registers approvals under. */
  private static readonly APPROVAL_SUBJECT_TYPE = PROJECT_APPROVAL_SUBJECT_TYPE

  private mapProject(
    project: ProjectWithRelations,
    // `| null` (failed overrides load, backlog 187) is forwarded to mapProjectToDto as-is.
    teamOverridesBySeniorId:
      Map<string, { id: string; seniorSharePercentOverride: number | null }[]> | null | undefined,
    viewerRole: SessionUser['role'],
    rejectionReasonByProjectId: Map<string, string> = new Map(),
    pendingApproverIdsByProjectId: Map<string, Set<string>> = new Map(),
    pendingSeniorShare?: PendingSeniorShare | null,
  ) {
    return mapProjectToDto(
      project,
      teamOverridesBySeniorId,
      viewerRole,
      rejectionReasonByProjectId,
      pendingApproverIdsByProjectId,
      pendingSeniorShare,
    )
  }

  findAll(currentUser: SessionUser, filter: { archived?: boolean | 'all' } = {}) {
    return this.read.findAll(currentUser, filter)
  }

  /**
   * Self-only DROP project feed for `GET /api/projects/drop/me`.
   *
   * Drop role - phase 2 (task-drop-2-backend). RBAC: DROP only — every other
   * role gets 403. Returns ALL drop-projects the caller owns — both active and
   * closed (`dropId = self.id`, no archivedAt filter), each enriched with:
   *   - `seniorDisplayName` — the senior's REAL display name. Unlike the JUNIOR
   *     legend persona, the drop coordinates directly with the senior, so this
   *     is NOT masked (design spec §10.1).
   *   - `incomesCount`      — number of DROP_INCOME rows the drop owns on this
   *     project (`receiverId = self.id AND projectId = project.id`).
   *   - `status`            — project archival mapped to active|closed.
   *
   * archivedAt IS NOT filtered out here: DropProjectDto.status is
   * 'active'|'closed' per spec §10.1 — showing only active projects made the
   * 'closed' branch unreachable (dead code). Fix: MED review finding code-review-1.
   * incomesCount is computed from a single batched read of this drop's
   * DROP_INCOME rows (no N+1).
   */
  findDropOwnProjects(currentUser: SessionUser): Promise<DropProjectDto[]> {
    return this.scopedRead.findDropOwnProjects(currentUser)
  }

  findOne(id: string, currentUser: SessionUser) {
    return this.read.findOne(id, currentUser)
  }

  /** Who may create a project at all: the caller gates of `create()`, shared with the hire door. */
  private async assertMayCreateProject(
    data: Pick<
      CreateProjectDto,
      | 'seniorId'
      | 'dropId'
      | 'seniorSharePercentOverride'
      | 'dropSharePercentOverride'
      | 'paymentType'
    >,
    currentUser: SessionUser,
  ): Promise<void> {
    // Field-scoped RBAC, the same gate as update() (owner OQ-3: a MANAGER sets both shares, not
    // paymentType); runs BEFORE the create-role check so an HR caller gets the more-specific 403.
    const role = currentUser.role
    assertWriteFinanceFieldsAllowed(data, role)

    if (!PROJECT_WRITE_ROLES.includes(role)) throw new ForbiddenException()
    // Manager-role plan PR 3 (design §5, AC 6): a MANAGER places only people exclusively his. Runs
    // before any lookup (review round 2, SO-4): an id outside his scope is a 403, never a 404 / 400.
    await this.access.assertManagerMayStaff([data.seniorId, data.dropId], currentUser)
  }

  /**
   * QA-M-40: the gates `create()` runs, for the project a move to HIRED creates from the hire
   * dialog's values (`PATCH /interviews/:id/move` with `project`). The senior is the interview's,
   * so it exists and is a senior; there is never a drop. Runs before the move's transaction, so a
   * refusal leaves the card where it was. A SENIOR passes for his own card only (owner decision
   * 2026-12-27: he enters the rate of the project he is hired to); `POST /projects` stays closed to him.
   */
  async assertMayCreateFromInterview(
    seniorId: string,
    project: HiredProjectDto,
    currentUser: SessionUser,
  ): Promise<void> {
    if (currentUser.role !== 'SENIOR' || currentUser.id !== seniorId) {
      await this.assertMayCreateProject({ seniorId, dropId: null }, currentUser)
      if (currentUser.role !== 'MANAGER') {
        await this.access.assertHrCanManageProject({ seniorId, dropId: null }, currentUser)
      }
    }
    await assertLogoDocument(this.db.db, project.logoDocumentId, null, currentUser)
  }

  async create(data: CreateProjectDto, currentUser: SessionUser) {
    const role = currentUser.role
    await this.assertMayCreateProject(data, currentUser)

    const senior = await this.db.db.query.users.findFirst({
      where: eq(users.id, data.seniorId),
    })
    if (!senior) throw apiError('SENIOR_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (senior.role !== 'SENIOR' && senior.role !== 'ADMIN')
      throw apiError('USER_NOT_SENIOR_OR_ADMIN', HttpStatus.BAD_REQUEST)

    // HR cross-team scoping: HR may only create projects for seniors in their own teams.
    // The drop is not part of the create scope: a drop of the HR's team must not let
    // the HR create a project for a senior outside it.
    // A MANAGER creates his own project: no HR team scope applies, the staffing check below does.
    if (role !== 'MANAGER') {
      await this.access.assertHrCanManageProject(
        { seniorId: data.seniorId, dropId: null },
        currentUser,
      )
    }

    // task-drop-share-override-and-receiver (D6). Per-project drop override,
    // stored raw (mirrors the senior override at create time — implicit-null
    // reset only applies on update). null = use the drop's global default.
    const dropOverride =
      data.dropSharePercentOverride === undefined ? null : data.dropSharePercentOverride

    // task-drop-share-override-and-receiver (D1). Validate the loose write
    // value against the enum (throws 400 on an unknown value). Undefined/null →
    // omitted from the insert so the DB default ('FOP') applies.
    const validatedPaymentType =
      data.paymentType === undefined || data.paymentType === null
        ? undefined
        : projectPaymentTypeSchema.parse(data.paymentType)

    // Drop role - phase 2: validate `dropId` references an active DROP user.
    // `undefined`/`null` = regular senior-project (no drop). Reject any other
    // role to keep the FK invariant (`projects.dropId` → users WHERE role=DROP).
    const resolvedDropId = await resolveActiveDropId(this.db.db, data.dropId)

    // Owner decision 2026-12-06: a drop-project without an explicit senior share starts at
    // DROP_PROJECT_SENIOR_SHARE_PERCENT. Applied after the finance-field gate, so an HR create
    // (which may not send the key) still gets it. An explicit value, null included, wins.
    const override =
      data.seniorSharePercentOverride !== undefined
        ? data.seniorSharePercentOverride
        : resolvedDropId
          ? DROP_PROJECT_SENIOR_SHARE_PERCENT
          : null

    // Validate logo document FK before insert — if it points at a non-LOGO
    // document or a deleted row, fail with 400 instead of catching a DB
    // constraint violation. Project does not exist yet, so projectId is null.
    if (data.logoDocumentId !== undefined && data.logoDocumentId !== null) {
      await assertLogoDocument(this.db.db, data.logoDocumentId, null, currentUser)
    }

    // task-project-draft-status, decision Д1: "Строки согласования создаются
    // в той же транзакции, что и черновик — поэтому запасного пути не
    // требуется: черновика без строк согласования не существует." The insert
    // and the approvals proposal are ONE `db.transaction` — if the proposal
    // half fails (e.g. a duplicate-approver constraint), the project insert
    // rolls back too, so a DRAFT can never exist without its approval rows.
    // Approvers: the senior always; the drop too, when the project has one
    // (spec §3 decision 4, "Проект подтверждают оба").
    const approverUserIds = resolvedDropId ? [data.seniorId, resolvedDropId] : [data.seniorId]

    // This transaction can be the victim of a deadlock with another write, and then it runs again.
    const insertDraft = async (tx: DrizzleTx) => {
      // The caller, with everyone `lockProjectStaff` locks below as strongly, in one pass.
      const seniorLock = [data.seniorId, role === 'MANAGER' ? 'update' : 'no key update'] as const
      const dropLock = resolvedDropId === null ? [] : [[resolvedDropId, 'update'] as const]
      await lockSessionActor(tx, currentUser, [seniorLock, ...dropLock], PROJECT_WRITE_ROLES)
      // An HR's team scope again: a removal from the team this create waited for counts. Before the
      // staff checks: out of his scope he is told nothing about the senior.
      if (role !== 'MANAGER') {
        await this.access.assertHrCanManageProject(
          { seniorId: data.seniorId, dropId: null },
          currentUser,
          { db: tx },
        )
      }
      await lockProjectStaff(tx, data.seniorId, resolvedDropId, currentUser) // SO-R4-7, SO-R5-E2
      // A MANAGER's project is his; any other creator's project gets the manager of the senior's /
      // drop's team (none or two different ones: NULL, ADMIN assigns). Read after the locks: a team
      // write this create waited for counts.
      const managerId =
        role === 'MANAGER'
          ? currentUser.id
          : await resolveTeamManagerId(tx, [data.seniorId, resolvedDropId])
      const [inserted] = await tx
        .insert(projects)
        .values({
          name: data.name,
          companyName: data.companyName,
          domain: data.domain,
          logoDocumentId: data.logoDocumentId ?? null,
          logoExternalUrl: data.logoExternalUrl ?? null,
          startDate: new Date(data.startDate),
          seniorId: data.seniorId,
          managerId,
          dropId: resolvedDropId,
          rate: data.rate,
          currency: data.currency,
          seniorSharePercentOverride: override,
          dropSharePercentOverride: dropOverride,
          techStack: data.techStack ?? null,
          teamSize: data.teamSize ?? null,
          benefits: data.benefits ?? null,
          // Omit when undefined so the NOT NULL column falls back to DEFAULT 'FOP'.
          ...(validatedPaymentType !== undefined ? { paymentType: validatedPaymentType } : {}),
          salaryReview: data.salaryReview ?? null,
          corpTech: data.corpTech ?? null,
          notesGeneral: data.notesGeneral ?? null,
          // task-project-draft-status: every new project starts life
          // unconfirmed, regardless of who created it (ADMIN or HR) — see
          // this.approvals below for the mechanism that flips it to ACTIVE.
          status: 'DRAFT',
        })
        .returning()
      // Stryker disable next-line ConditionalExpression: defensive-only — a single-row `.insert(...).values({...}).returning()` with no `WHERE` cannot return an empty array on a real Postgres (it either inserts the one row or the whole INSERT throws), so no mock or integration fixture can construct the `!inserted` branch without lying about what Postgres does. Same class as the "practically unreachable, kept for type-narrowing" defensive branches already accepted elsewhere in this codebase (e.g. `pending-settlement.service.ts`'s own `if (!source)` comment).
      if (!inserted) throw new Error('Failed to insert project')
      await bindLogoDocument(tx, data.logoDocumentId, inserted.id, currentUser)

      // Mirror to project_finance_settings so the existing
      // transactions.service.ts SENIOR_INCOME calc keeps reading the same
      // effective value via `project.financeSettings.seniorSharePercentOverride`.
      // In this transaction: no one can save the settings of a project before it is committed (FS-1).
      if (data.seniorSharePercentOverride !== undefined || override !== null) {
        await this.shareChange.syncFinanceSettingsOverride(
          inserted.id,
          override,
          currentUser.impersonatorId ?? currentUser.id,
          tx,
        )
      }

      const approvalRows = await this.approvals.proposeInTx(tx, {
        subjectType: ProjectsService.APPROVAL_SUBJECT_TYPE,
        subjectId: inserted.id,
        approverUserIds,
        // Backlog 177 (3): the real operator under impersonation, as the author filter below reads it.
        proposedByUserId: currentUser.impersonatorId ?? currentUser.id,
      })

      // task-notification-types-producers (позиция 6): «ждёт решения: новый
      // проект» — приглашённым подтверждающим, в ТОЙ ЖЕ транзакции, что и
      // черновик со строками согласования. Черновика без просьбы подтвердить
      // не существует — по той же причине, по которой не существует черновика
      // без строк согласования (решение Д1 позиции 4).
      // SR-H-2 (security-review круг 2): путь производителя целиком — во
      // ВЛОЖЕННОЙ транзакции (SAVEPOINT). Событие уже состоялось; уронить его
      // из-за того, что уведомление о нём не собралось, — ровно то вето,
      // которое круг 2 запретил. Откат события по-прежнему уносит и запись:
      // savepoint вложен в транзакцию события, а не заменяет её.
      await this.notifications.emitInTx(tx, async (sp) => {
        await this.notifications.createManyInTx(
          sp,
          // QA-H-1 (круг 3): список строится из СТРОК СОГЛАСОВАНИЯ, а не из
          // `approverUserIds`. Это те же люди — `proposeInTx` вставляет по
          // строке на каждого, — но у строки есть ещё и идентификатор, который
          // уведомление обязано унести с собой: иначе повторное предложение
          // (новое поколение строк) не погасит старое уведомление, и
          // подтверждающий увидит два активных с разными цифрами. Запасного
          // значения здесь нет и не нужно: неоткуда взяться подтверждающему
          // без своей строки.
          approvalRows
            .filter((row) => row.approverUserId !== (currentUser.impersonatorId ?? currentUser.id))
            .map((row) => ({
              userId: row.approverUserId,
              type: 'PROJECT_CONFIRM_REQUIRED' as const,
              title: NOTIFICATION_TITLES.PROJECT_CONFIRM_REQUIRED,
              subjectType: 'PROJECT' as const,
              subjectId: inserted.id,
              // ORCH-3 (fix-round 7): `companyName`, не `projects.name` — попап
              // называет проект тем же словом, что экран «Ждут решения» (copy r2 на
              // #667). Ключ данных `projectName` остаётся, меняется только источник.
              data: { projectName: inserted.companyName, approvalId: row.id },
            })),
        )
      })

      // r5 4.6 S5. Last: the advisory lock goes after every row write (backlog 502).
      await markProjectClientDirty(tx, inserted.id, 'project.create')

      return [inserted]
    }
    const [project] = await withDeadlockRetry(() => this.db.db.transaction(insertDraft))

    const created = (await this.db.db.query.projects.findFirst({
      where: eq(projects.id, project!.id),
      // Drop role - phase 2: load `drop` relation so mapProject can emit
      // dropName/dropSharePercent for the «Drop-проект» badge + breakdown.
      with: { senior: true, drop: true, members: { with: { user: true } }, legend: true },
    })) as ProjectWithRelations

    const teamOverridesBySeniorId = await this.read.loadTeamOverridesBySenior([created])
    // SPEC-M-2 (PR #646 fix-round 1). Unlike rejectionReason (structurally
    // impossible here — a project this method just inserted is always
    // DRAFT, never REJECTED), a fresh DRAFT's pendingApproverIds is NOT
    // empty: every one of `approverUserIds` (built just above, right before
    // `proposeInTx`) is PENDING the instant `propose` inserts their row — no
    // DB round-trip needed, we already know the answer from what THIS call
    // just proposed.
    const pendingApproverIdsByProjectId = new Map<string, Set<string>>([
      [created.id, new Set(approverUserIds)],
    ])
    // Pass currentUser.role so mapProject can apply SENIOR dropName masking
    // (defense-in-depth: callers of create are ADMIN/HR whose role never triggers
    // the mask, but the contract is explicit and mirrors findOne/findAll).
    return this.mapProject(
      created,
      teamOverridesBySeniorId,
      currentUser.role,
      undefined,
      pendingApproverIdsByProjectId,
    )
  }

  approveDraft(id: string, currentUser: SessionUser) {
    return this.draft.approveDraft(id, currentUser)
  }

  rejectDraft(id: string, reason: string, currentUser: SessionUser) {
    return this.draft.rejectDraft(id, reason, currentUser)
  }

  approveSeniorShareChange(id: string, currentUser: SessionUser) {
    return this.shareChange.approveSeniorShareChange(id, currentUser)
  }

  rejectSeniorShareChange(id: string, reason: string, currentUser: SessionUser) {
    return this.shareChange.rejectSeniorShareChange(id, reason, currentUser)
  }

  cancelSeniorShareChange(id: string, currentUser: SessionUser) {
    return this.shareChange.cancelSeniorShareChange(id, currentUser)
  }

  async update(id: string, data: UpdateProjectDto, currentUser: SessionUser) {
    // Field-scoped RBAC (shares: ADMIN and MANAGER; paymentType: ADMIN). HR edits the other fields.
    const role = currentUser.role
    assertWriteFinanceFieldsAllowed(data, role)
    // The locked caller before any answer about the project; `writeProjectUpdate` locks him again.
    if (PROJECT_WRITE_ROLES.includes(role)) {
      await withDeadlockRetry(() =>
        this.db.db.transaction((tx) => lockSessionActor(tx, currentUser, [], PROJECT_WRITE_ROLES)),
      )
    }
    // SPEC-M-1 (AC 4): `managerId` is ADMIN only, refused before any other check.
    const managerId = await resolveManagerAssignment(this.db, data.managerId, currentUser)

    // Manager-role plan PR 3, part 2: a MANAGER edits his own project (scope checks below).
    if (!PROJECT_WRITE_ROLES.includes(role)) throw new ForbiddenException()

    const project = (await this.db.db.query.projects.findFirst({
      where: eq(projects.id, id),
      with: { senior: true, drop: true, members: { with: { user: true } }, legend: true },
    })) as ProjectWithRelations | undefined

    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    this.access.assertManagerProjectNotArchived(project, currentUser)

    // SR-H-1 (PR #646 fix-round 2). update() is a WRITE path, and predates
    // the draft-visibility gate (task-project-draft-status) — it never
    // asserted DRAFT/REJECTED visibility because at the time it was written
    // there was nothing draft-shaped to hide. Fix-round 1 (CR-M-1, SPEC-M-2)
    // started returning rejectionReason and the two ApprovalPending booleans
    // from its response WITHOUT adding this gate, so HR — who
    // findOne already 404s on any non-ACTIVE project (see assertAccess) — could PATCH a field they are
    // allowed to touch (e.g. `name`) on a REJECTED project and get the full
    // rejection reason back in the response, despite never being able to
    // GET that project at all. Same gate, same place in the call order,
    // same reasoning as findOne: MUST run before any role-specific
    // early-return so a DRAFT/REJECTED project is never visible-by-write
    // even to a role that would otherwise pass.
    await this.assertAccess(project, currentUser)

    // HR cross-team scoping: HR may only update projects for seniors in their own teams.
    await this.access.assertHrCanManageProject(project, currentUser)

    // Drop role - phase 2: validate updated `dropId` (when present). Same
    // contract as create: `null` → clear, uuid → set to existing DROP user.
    // `undefined` (key absent) → leave unchanged. SO-R2-7: scope before lookup, as in create.
    let resolvedDropId: string | null | undefined = undefined
    if (data.dropId !== undefined) {
      // R10-L-3: compare the lowercase form; a body uuid may be uppercase.
      if ((data.dropId?.toLowerCase() ?? null) !== project.dropId)
        await this.access.assertManagerMayStaff([data.dropId], currentUser)
      resolvedDropId = await resolveActiveDropId(this.db.db, data.dropId) // null clears
      // An HR in scope only through the current drop must keep the project in scope with the new one.
      if (resolvedDropId && resolvedDropId !== project.dropId) {
        await this.access.assertHrCanManageProject(
          { seniorId: project.seniorId, dropId: resolvedDropId, managerId: project.managerId },
          currentUser,
        )
      }
    }

    // A DRAFT project re-asks the new drop (`ProjectDraftService.replaceDropApprover`, QA-M-1 of
    // #1693). What follows is about an ACTIVE one.
    //
    // security-review round 3 (SR-M-4, task-project-draft-status) — DECLINED,
    // not fixed. Assigning a NEW drop to an already-ACTIVE project (dropId
    // null -> uuid) does not touch `status` or create an approval row for
    // that drop — no re-confirmation, no chance for them to decline. This is
    // real: the drop becomes a party carrying a share without ever being
    // asked.
    //
    // Not fixed here because it is out of THIS task's scope, not because it
    // is fine. §9 "Порядок работ" of the design spec (docs/superpowers/specs
    // /2026-09-01-notifications-and-confirmations-design.md) lists "Ожидающая
    // доля" (pending-share: a changed share value goes through a pending
    // slot + re-confirmation before taking effect, §4.3) as position 5 — a
    // SEPARATE, not-yet-built work item, deliberately sequenced after
    // position 4 (draft/confirmation status, this task) specifically because
    // it needs 2-5 to already exist. Assigning a drop where none existed is
    // arguably a third case neither position covers exactly (a new PARTY,
    // not a changed VALUE on an existing one) — which is itself a reason
    // this needs a decision from whoever owns position 5's design, not a
    // guessed fix bolted onto position 4's gate. Flagged for the owner;
    // resolve when position 5 is scoped.

    // Round-3 implicit-null detection (PR #39 round 2): UI больше не имеет
    // toggle/«Сбросить» — слайдер всегда виден. Когда ADMIN
    // ставит значение === эффективному дефолту синьера, мы интерпретируем
    // это как сброс переопределения (пишем `null`). Иначе — пишем число.
    // Это касается и `projects.seniorSharePercentOverride`, и mirror в
    // `project_finance_settings.seniorSharePercentOverride`.
    const overrideEffective = resolveOverrideEffective(
      data.seniorSharePercentOverride,
      pickSeniorDefault(project.senior),
    )
    // The manager-owned check reads the post-update manager: one PATCH may set both (S5).
    if (isSeniorOverrideChange(overrideEffective, project.seniorSharePercentOverride))
      assertSeniorShareSettable(
        {
          seniorId: project.seniorId,
          managerId: managerId !== undefined ? managerId : project.managerId,
        },
        currentUser,
      )

    // Validate a new logo before applying. A re-sent one is no change, whoever uploaded it.
    if (data.logoDocumentId?.toLowerCase() !== project.logoDocumentId) {
      await assertLogoDocument(this.db.db, data.logoDocumentId, project.id, currentUser)
    }
    // task-pending-share (position 5): `seniorSharePercentOverride` is
    // DELIBERATELY excluded from the patch — `overrideEffective` is routed
    // through `proposeSeniorShareChange` below instead (SENIOR must confirm).
    const updateData = buildProjectUpdateData(data, resolvedDropId)
    if (managerId !== undefined) updateData.managerId = managerId

    // r5 4.6 S5: an edit of a client-deriving column commits with its roster dirty row.
    // `before` is the row the write locked: the project read above may be stale by then.
    const { before, written } = await writeProjectUpdate(
      this.db.db,
      project,
      updateData,
      resolvedDropId,
      currentUser,
      (tx, locked) =>
        this.draft.replaceDropApprover(
          tx,
          { id, companyName: updateData.companyName ?? locked.companyName },
          locked.dropId,
          resolvedDropId ?? null,
          currentUser.impersonatorId ?? currentUser.id,
        ),
    )

    // Audited before the proposal below: a refused proposal leaves this edit committed.
    if (managerId !== undefined && managerId !== before.managerId) {
      await this.projectAuditLogService.record({
        actorId: currentUser.impersonatorId ?? currentUser.id,
        targetId: id,
        action: 'project_edited',
        changes: { managerId: { before: before.managerId, after: managerId } },
      })
    }

    // task-drop-share-override-and-receiver (D6). Audit the drop override change
    // (no project_finance_settings mirror sync — the canonical value lives on
    // projects.dropSharePercentOverride, which the resolver reads directly).
    if (isDropOverrideChange(written.dropSharePercentOverride, before.dropSharePercentOverride)) {
      // security-review round 2 (authz-hardening): attribute to the real
      // operator under impersonation — see sessionUserSchema.impersonatorId's doc.
      await this.projectAuditLogService.record({
        actorId: currentUser.impersonatorId ?? currentUser.id,
        targetId: id,
        action: 'project_edited',
        changes: {
          dropSharePercentOverride: {
            before: before.dropSharePercentOverride,
            after: written.dropSharePercentOverride,
          },
        },
      })
    }

    // task-pending-share (position 5): a REQUESTED change to the SENIOR
    // share override opens a proposal instead of applying immediately — no
    // proposal (and no audit log entry; the audit log records what actually
    // CHANGED, and nothing has, yet — see `approveSeniorShareChange`, which
    // logs the real before/after once the swap happens) when the requested
    // value equals what is already active, mirroring the exact
    // "actual-change, not mere presence" gate `updateUserRow` applies to
    // every other entitlement column (no proposal spam on a routine resubmit
    // of an unchanged form).
    if (isSeniorOverrideChange(overrideEffective, before.seniorSharePercentOverride)) {
      // S5 H1 (item 193): the shares that apply before and after approval, with their source.
      const teamOverridesBySeniorId = await this.read.loadTeamOverridesBySenior([project])
      const { senior, seniorId } = project
      // A failed overrides load (null, backlog 187) sends no percent rather than a wrong one.
      const cutWith =
        teamOverridesBySeniorId && senior
          ? (seniorSharePercentOverride: number | null) =>
              resolveSeniorCut(
                {
                  seniorId,
                  // The manager as this PATCH leaves it.
                  managerId: managerId !== undefined ? managerId : before.managerId,
                  seniorSharePercentOverride,
                },
                senior,
                teamOverridesBySeniorId.get(senior.id),
              )
          : undefined
      await this.shareChange.proposeSeniorShareChange(
        id,
        project.seniorId,
        overrideEffective,
        currentUser,
        // ORCH-3 (fix-round 7): companyName, не projects.name — параметр остаётся
        // projectName (см. NotifyPendingShareInput/proposeSeniorShareChange).
        // The name as this PATCH leaves it.
        written.companyName ?? before.companyName,
        cutWith,
      )
    }
    // task-648-fix-round-2 (SR-H-2): there is deliberately NO `else` branch
    // here. Round 1 made "requested == active" cancel a live proposal;
    // round 2 revokes that. On this surface the branch was unreachable from
    // the product anyway (the edit form only sends
    // `seniorSharePercentOverride` when it DIFFERS from the active value —
    // `$projectId.tsx`'s `overrideChanged` gate), and on the user half the
    // same shape let an unrelated field edit kill a live proposal
    // (SR-M-5 / QA-HIGH-3). Withdrawing a proposal is EXPLICIT only, via
    // `cancelSeniorShareChange` behind the "Отменить предложение" button.

    const updated = (await this.db.db.query.projects.findFirst({
      where: eq(projects.id, id),
      with: { senior: true, drop: true, members: { with: { user: true } }, legend: true },
    })) as ProjectWithRelations

    const teamOverridesBySeniorId = await this.read.loadTeamOverridesBySenior([updated])
    // CR-M-1 (PR #646 fix-round 1): update() is reachable on a REJECTED
    // project too — ProjectRow's row-Link is unconditional for isRejected,
    // same as isArchived — so a PATCH here must not silently answer
    // rejectionReason: null for the one project status where AC4 requires
    // it to render. Same guarded batch-lookup as findOne (skipped outright,
    // not just internally short-circuited, for every non-REJECTED project).
    const rejectionReasonByProjectId =
      updated.status === 'REJECTED'
        ? await this.approvals.getRejectionReasons(ProjectsService.APPROVAL_SUBJECT_TYPE, [
            updated.id,
          ])
        : new Map<string, string>()
    // SPEC-M-2 (PR #646 fix-round 1). update() is reachable on a DRAFT
    // project too (ADMIN/HR editing a draft's name/company before anyone
    // has confirmed it) — same guarded batch-lookup as findOne, DRAFT side.
    const pendingApproverIdsByProjectId =
      updated.status === 'DRAFT'
        ? await this.approvals.getPendingApproverIds(ProjectsService.APPROVAL_SUBJECT_TYPE, [
            updated.id,
          ])
        : new Map<string, Set<string>>()
    // task-pending-share: resolve so the admin sees "proposal opened"
    // immediately in this PATCH's own response, no extra round-trip needed.
    //
    // task-648-fix-round-3 (SR-L-4): gated by role, exactly like `findOne` and
    // `loadForResponse` already were. `mapProject` below masks the field for
    // every role except ADMIN and the affected SENIOR, and HR is an admitted
    // caller of this method (the role check at the top of `update`) — so this
    // was the third response path asking `approvals` a question whose answer
    // it then threw away, the one SR-bm-3 missed in round 2.
    const pendingSeniorShare = canSeePendingSeniorShare(currentUser.role)
      ? await this.read.loadPendingSeniorShare(updated, teamOverridesBySeniorId)
      : null
    // Pass currentUser.role so mapProject can apply SENIOR dropName masking
    // (defense-in-depth: callers of update are ADMIN/HR whose role
    // never triggers the mask, but the contract is explicit and mirrors findOne/findAll).
    return this.mapProject(
      updated,
      teamOverridesBySeniorId,
      currentUser.role,
      rejectionReasonByProjectId,
      pendingApproverIdsByProjectId,
      pendingSeniorShare,
    )
  }

  archive(id: string, currentUser: SessionUser) {
    return this.archiveService.archive(id, currentUser)
  }

  unarchive(id: string, currentUser: SessionUser, cascade = false) {
    return this.archiveService.unarchive(id, currentUser, cascade)
  }

  getArchiveImpact(id: string, currentUser: SessionUser): Promise<ArchiveImpact> {
    return this.archiveService.getArchiveImpact(id, currentUser)
  }

  addMember(projectId: string, userId: string, currentUser: SessionUser) {
    return this.members.addMember(projectId, userId, currentUser)
  }

  removeMember(projectId: string, userId: string, currentUser: SessionUser) {
    return this.members.removeMember(projectId, userId, currentUser)
  }

  /** See ProjectInterviewSeedService.createFromInterview for the full contract. */
  createFromInterview(
    interview: Interview & { senior: User | null },
    currentUser: SessionUser,
    tx: DrizzleTx,
    project: HiredProjectDto,
  ) {
    return this.interviewSeed.createFromInterview(interview, currentUser, tx, project)
  }

  /**
   * GET /api/projects/:id/hr-contact
   *
   * Returns the HR contact for the project's senior team.
   * Allowlist-only: displayName, telegram, phone — no ids/roles/finance.
   * Returns null fields when no HR is assigned.
   *
   * Access:
   *   - ADMIN → always
   *   - Active JUNIOR project member → yes (their primary consumer)
   *   - HR of project's team → yes
   *   - All others → 403
   */
  getHrContact(
    projectId: string,
    currentUser: SessionUser,
  ): Promise<{
    displayName: string | null
    telegram: string | null
    phone: string | null
    avatarUrl: string | null
  }> {
    return this.scopedRead.getHrContact(projectId, currentUser)
  }

  // Thin delegate kept (not inlined): unit specs stub the guard via
  // `vi.spyOn(service, 'assertAccess')`.
  private assertAccess(project: ProjectWithRelations, currentUser: SessionUser) {
    return this.access.assertAccess(project, currentUser)
  }
}
