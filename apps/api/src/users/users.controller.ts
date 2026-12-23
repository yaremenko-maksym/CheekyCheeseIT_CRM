import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
  Optional,
} from '@nestjs/common'

/** Strip keys whose value is `undefined` so exactOptionalPropertyTypes is satisfied. */

function compact<T>(obj: T): T {
  return Object.fromEntries(
    Object.entries(obj as Record<string, unknown>).filter(([, v]) => v !== undefined),
  ) as T
}
import {
  adminUpdateUserSchema,
  changePersonalEmailSchema,
  changeRequisitesSchema,
  changeRoleSchema,
  changeSalarySchema,
  createDropSchema,
  managerCreateDropSchema,
  createUserSchema,
  hrCreateSeniorSchema,
  managerCreateUserSchema,
  paymentRequisitesSchema,
  rejectPendingShareSchema,
  rejoinTeamSchema,
  setNoteSchema,
  updateProfileSchema,
  type SessionUser,
} from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { AdminWriteThrottle } from '../config/throttle-decorators'
import { apiError } from '../common/api-error'
import { Roles } from '../common/decorators/roles.decorator'
import { AuditLog } from '../common/decorators/audit-log.decorator'
import { SENIOR_SHARE_ROUTES } from '../approvals/senior-share-routes'
import { RolesGuard } from '../common/guards/roles.guard'
import { AuditInterceptor } from '../common/interceptors/audit.interceptor'
import { AuditLogService } from './audit-log.service'
import { PersonalEmailInviteMailerService } from './personal-email-invite-mailer.service'
import { MANAGER_CREATABLE_ROLES } from './manager-create.util'
import { withoutManagerShare } from './profile-view.util'
import { assertManagerEditableFields } from './manager-user-writes'
import { MANAGER_READABLE_TARGET_ROLES, UsersAccessService } from './users-access.service'
import { UsersService } from './users.service'
import { TransactionsService } from '../finance/transactions.service'
import type { User } from '../database/schema'

// JwtAuthGuard runs globally (AppModule APP_GUARD); RolesGuard remains
// controller-level because it depends on `req.user.role`.
@Controller('users')
@UseGuards(RolesGuard)
@UseInterceptors(AuditInterceptor)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly auditLogService: AuditLogService,
    private readonly accessService: UsersAccessService,
    private readonly inviteMailer: PersonalEmailInviteMailerService,
    @Optional() private readonly transactionsService?: TransactionsService,
  ) {}

  @Get()
  async findAll(
    @CurrentUser() currentUser: SessionUser,
    @Query('archived') archivedParam?: string,
    @Query('writable') writableParam?: string,
  ) {
    // Drop role - phase 1 (AC3, security): DROP must not enumerate users.
    // ADMIN/HR are the only callers that need the global directory listing —
    // every other role (including DROP) is rejected. /me, /:id (single
    // profile lookup) and /me/* endpoints remain available since they're
    // self-only or used by the existing profile view.
    // manager-role plan PR 3 (design §5 "See users"): a MANAGER lists the people in his scope.
    const isManager = currentUser.role === 'MANAGER'
    if (currentUser.role !== 'ADMIN' && currentUser.role !== 'HR' && !isManager) {
      throw new ForbiddenException()
    }
    // round 7 (ut-44): tri-state filter — 'true' = archived only, 'all' = both,
    // anything else (including missing) = active only. Boolean kept for legacy
    // E2E + clients still expecting only `true`/absent.
    const archived: boolean | 'all' = archivedParam === 'all' ? 'all' : archivedParam === 'true'
    if (isManager) {
      // Owner 2026-12-05: `?writable=true` narrows the list to the users exclusively his — the
      // owners his `/documents` upload accepts. ADMIN / HR ignore the flag.
      const ids =
        writableParam === 'true'
          ? await this.accessService.managerWritableUserIds(currentUser.id)
          : await this.accessService.managerReadableUserIds(currentUser.id)
      if (ids.size === 0) return []
      // CR-H-2: the scope and the role filter run in SQL. The share and salary currency stay
      // ADMIN/HR list columns, as on the MANAGER profile card.
      const scope = { ids: [...ids], roles: [...MANAGER_READABLE_TARGET_ROLES] }
      return (await this.usersService.findAll({ archived, scope })).map(
        ({
          seniorSharePercent: _share,
          dropSharePercent: _dropShare,
          salaryCurrency: _currency,
          ...row
        }) => row,
      )
    }
    return currentUser.role === 'ADMIN'
      ? this.usersService.findAllIncludingAdmin({ archived })
      : this.usersService.findAll({ archived })
  }

  @Post()
  @Roles('ADMIN', 'HR', 'MANAGER')
  // security-review PR #623 (SR-M-5, MED): a 409 here confirms an email is
  // already registered — including as someone's PERSONAL address, which the
  // caller (HR included) has no read access to otherwise. Uniqueness itself
  // cannot be relaxed (that reopens SR-H-1's one-address-two-accounts hole),
  // so this throttles the only remaining lever: how many probes per minute
  // an HR/ADMIN session can burn turning this into an enumeration oracle.
  @AdminWriteThrottle()
  async createUser(@CurrentUser() currentUser: SessionUser, @Body() body: unknown) {
    // An HR actor's ONLY provisioning ability is the team page's
    // HrCreateSeniorDialog: a SENIOR WITHOUT payment requisites or a legal
    // name (the senior fills requisites later via PATCH /users/me/requisites).
    // `createUserSchema` forces USDT + wallet + legalFullName on a SENIOR, so
    // it can never validate that payload — HR gets its own narrower schema.
    if (currentUser.role === 'HR') return this.createSeniorAsHr(currentUser, body)
    if (currentUser.role === 'MANAGER') return this.createUserAsManager(currentUser, body)
    const dto = createUserSchema.parse(body)
    // ut-12: ADMIN creation is fixed-pool — block at the HTTP boundary too.
    // Service has its own guard, but failing early avoids the email uniqueness
    // round-trip and surfaces a 403 instead of a 409 if the email collides.
    if (dto.role === 'ADMIN') {
      throw apiError('ADMIN_CREATION_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    // Drop role - phase 1: DROP creation goes through POST /api/users/drops.
    if (dto.role === 'DROP') {
      throw apiError('DROP_CREATE_VIA_DEDICATED_ENDPOINT', HttpStatus.FORBIDDEN)
    }
    return this.usersService.createUser({
      email: dto.email,
      personalEmail: dto.personalEmail ?? null,
      displayName: dto.displayName,
      role: dto.role,
      telegram: dto.telegram ?? null,
      phone: dto.phone ?? null,
      avatarUrl: dto.avatarUrl ?? null,
      techStack: dto.techStack ?? null,
      technicalRoles: dto.technicalRoles,
      ...(dto.seniorSharePercent !== undefined && { seniorSharePercent: dto.seniorSharePercent }),
      // Owner 2026-12-09: written in the same insert (no create-then-PATCH); ADMIN-only path.
      ...(dto.managerSharePercent !== undefined && {
        managerSharePercent: dto.managerSharePercent,
      }),
      monthlySalary: dto.monthlySalary ?? null,
      ...(dto.salaryCurrency !== undefined && { salaryCurrency: dto.salaryCurrency }),
      hrIds: dto.hrIds ?? [],
      projectId: dto.projectId ?? null,
      // `paymentMethod` is required by createUserSchema — always defined here.
      paymentMethod: dto.paymentMethod,
      walletUsdtErc20: dto.walletUsdtErc20 ?? null,
      walletUsdtLabel: dto.walletUsdtLabel ?? null,
      bankUahRecipient: dto.bankUahRecipient ?? null,
      bankUahIban: dto.bankUahIban ?? null,
      bankUahRnokpp: dto.bankUahRnokpp ?? null,
      bankUahBankName: dto.bankUahBankName ?? null,
      ...(dto.teamMode !== undefined && { teamMode: dto.teamMode }),
      ...(dto.dropTeamId !== undefined && { dropTeamId: dto.dropTeamId }),
      // A MANAGER may be created without a legal name (createUserSchema exempts him); the key is then left out.
      ...(dto.legalFullName !== undefined && { legalFullName: dto.legalFullName }),
      ...(dto.registrationAddress !== undefined && {
        registrationAddress: dto.registrationAddress,
      }),
      // task-i18n-stage2 (Task 3).
      ...(dto.locale !== undefined && { locale: dto.locale }),
      actorRole: currentUser.role,
      actorId: currentUser.id,
    })
  }

  /**
   * HR provisioning path of `POST /users`. MED (security-audit authz-hardening):
   * a rogue/compromised HR account must not be able to set its OWN wallet, a
   * 100% share, an inflated salary or a spoofed legalFullName on the account it
   * provisions. `hrCreateSeniorSchema` already strips those keys; they are
   * ALSO forced to the server defaults here (defense-in-depth). Only
   * `seniorSharePercent` (and `locale`, which has no finance/PII surface) is
   * HR-settable. SENIOR is the only role HR may create — checked on the raw
   * body first so a non-SENIOR attempt is a 403, not a schema 400.
   */
  private createSeniorAsHr(currentUser: SessionUser, body: unknown) {
    const requestedRole =
      typeof body === 'object' && body !== null ? Reflect.get(body, 'role') : undefined
    if (requestedRole !== 'SENIOR') throw apiError('HR_SENIOR_ONLY_CREATION', HttpStatus.FORBIDDEN)
    const dto = hrCreateSeniorSchema.parse(body)
    // Review round 1 on PR #1559 (low): the manager is set on a NEW team only; a drop team keeps its own.
    if (dto.managerId !== undefined && dto.teamMode === 'JOIN_DROP_TEAM') {
      throw apiError('HR_MANAGER_ID_NEW_TEAM_ONLY', HttpStatus.BAD_REQUEST)
    }
    return this.usersService
      .createUser({
        email: dto.email,
        // §4.4: the personal address (PII the invite flow emails) is ADMIN-only.
        personalEmail: null,
        displayName: dto.displayName,
        role: dto.role,
        telegram: dto.telegram ?? null,
        phone: dto.phone ?? null,
        avatarUrl: dto.avatarUrl ?? null,
        techStack: dto.techStack ?? null,
        technicalRoles: dto.technicalRoles,
        ...(dto.seniorSharePercent !== undefined && { seniorSharePercent: dto.seniorSharePercent }),
        monthlySalary: null,
        hrIds: dto.hrIds ?? [],
        projectId: dto.projectId ?? null,
        walletUsdtErc20: null,
        walletUsdtLabel: null,
        bankUahRecipient: null,
        bankUahIban: null,
        bankUahRnokpp: null,
        bankUahBankName: null,
        ...(dto.teamMode !== undefined && { teamMode: dto.teamMode }),
        ...(dto.dropTeamId !== undefined && { dropTeamId: dto.dropTeamId }),
        ...(dto.locale !== undefined && { locale: dto.locale }),
        ...(dto.managerId !== undefined && { teamManagerId: dto.managerId }),
        // MED-3 (security-review round 2): lets the service scope
        // teamMode=JOIN_DROP_TEAM to a drop-team the HR actor actually
        // belongs to (see UsersService.createUser's check).
        actorRole: currentUser.role,
        actorId: currentUser.id,
      })
      .then(withoutManagerShare)
  }

  /**
   * MANAGER path of `POST /users` (manager-role plan PR 3, design §5). The role is checked on the
   * raw body first, so a role he may not create is a 403, not a schema 400. No payout requisites
   * and no personal e-mail (`managerCreateUserSchema` strips them; nulled here too); the
   * registration address he may set (owner 2026-12-01, SR-M-1). The service checks the drop team,
   * the enrolled HRs and the junior's project against his scope. He gets his profile-view projection.
   */
  private async createUserAsManager(currentUser: SessionUser, body: unknown) {
    const requestedRole =
      typeof body === 'object' && body !== null ? Reflect.get(body, 'role') : undefined
    if (!MANAGER_CREATABLE_ROLES.has(requestedRole)) {
      throw apiError('MANAGER_CREATE_ROLE_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    const dto = managerCreateUserSchema.parse(body)
    const user = await this.usersService.createUser({
      email: dto.email,
      personalEmail: null,
      displayName: dto.displayName,
      role: dto.role,
      telegram: dto.telegram ?? null,
      phone: dto.phone ?? null,
      avatarUrl: dto.avatarUrl ?? null,
      techStack: dto.techStack ?? null,
      technicalRoles: dto.technicalRoles,
      ...(dto.seniorSharePercent !== undefined && { seniorSharePercent: dto.seniorSharePercent }),
      monthlySalary: dto.monthlySalary ?? null,
      ...(dto.salaryCurrency !== undefined && { salaryCurrency: dto.salaryCurrency }),
      hrIds: dto.hrIds ?? [],
      projectId: dto.projectId ?? null,
      walletUsdtErc20: null,
      walletUsdtLabel: null,
      bankUahRecipient: null,
      bankUahIban: null,
      bankUahRnokpp: null,
      bankUahBankName: null,
      ...(dto.teamMode !== undefined && { teamMode: dto.teamMode }),
      ...(dto.dropTeamId !== undefined && { dropTeamId: dto.dropTeamId }),
      ...(dto.legalFullName !== undefined && { legalFullName: dto.legalFullName }),
      ...(dto.registrationAddress !== undefined && {
        registrationAddress: dto.registrationAddress,
      }),
      ...(dto.locale !== undefined && { locale: dto.locale }),
      actorRole: currentUser.role,
      actorId: currentUser.id,
    })
    return this.managerView(currentUser, user.id)
  }

  // ─────────────────── Drop role - phase 1 endpoints ───────────────────

  /**
   * Create a DROP user + drop-team atomically. Mirrors the senior-create
   * dialog shape but with mandatory team section and `dropSharePercent`.
   */
  @Post('drops')
  @Roles('ADMIN', 'MANAGER')
  // SR-M-5 — same existence-oracle reasoning as createUser above.
  @AdminWriteThrottle()
  async createDrop(@CurrentUser() currentUser: SessionUser, @Body() body: unknown) {
    if (currentUser.role === 'MANAGER') return this.createDropAsManager(currentUser, body)
    const dto = createDropSchema.parse(body)
    return this.usersService.createDrop(
      {
        email: dto.email,
        displayName: dto.displayName,
        telegram: dto.telegram ?? null,
        phone: dto.phone ?? null,
        avatarUrl: dto.avatarUrl ?? null,
        techStack: dto.techStack ?? null,
        ...(dto.dropSharePercent !== undefined && { dropSharePercent: dto.dropSharePercent }),
        paymentMethod: dto.paymentMethod,
        walletUsdtErc20: dto.walletUsdtErc20 ?? null,
        walletUsdtLabel: dto.walletUsdtLabel ?? null,
        bankUahRecipient: dto.bankUahRecipient ?? null,
        bankUahIban: dto.bankUahIban ?? null,
        bankUahRnokpp: dto.bankUahRnokpp ?? null,
        bankUahBankName: dto.bankUahBankName ?? null,
        // Contract data — persist so the drop's MSA contract renders the legal
        // ФИО / registration address the admin typed (previously dropped).
        legalFullName: dto.legalFullName ?? null,
        registrationAddress: dto.registrationAddress ?? null,
        hrIds: dto.hrIds,
      },
      currentUser,
    )
  }

  /**
   * Manager-role plan PR 3 (design §5): a MANAGER creates a drop with no payout requisites (they
   * stay ADMIN-only; `managerCreateDropSchema` strips them). The service checks his HRs.
   */
  private async createDropAsManager(currentUser: SessionUser, body: unknown) {
    const dto = managerCreateDropSchema.parse(body)
    const created = await this.usersService.createDrop(
      {
        email: dto.email,
        displayName: dto.displayName,
        telegram: dto.telegram ?? null,
        phone: dto.phone ?? null,
        avatarUrl: dto.avatarUrl ?? null,
        techStack: dto.techStack ?? null,
        ...(dto.dropSharePercent !== undefined && { dropSharePercent: dto.dropSharePercent }),
        legalFullName: dto.legalFullName ?? null,
        registrationAddress: dto.registrationAddress ?? null,
        hrIds: dto.hrIds,
      },
      currentUser,
    )
    return { ...created, user: await this.managerView(currentUser, created.user.id) }
  }

  /**
   * Archive a DROP user. Cascade: drop-team archived, drop-projects
   * archived, active SENIOR (if any) DETACHED but kept active. A MANAGER
   * only when the cascade stays in his scope (manager-role plan PR 3).
   */
  @Delete('drops/:id')
  @Roles('ADMIN', 'MANAGER')
  async archiveDrop(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    if (currentUser.role === 'MANAGER') {
      await this.accessService.assertArchiveCascadeInScope(currentUser.id, id)
    }
    return this.usersService.archiveDrop(id, currentUser)
  }

  /**
   * Rejoin-team endpoint for a teamless SENIOR. Self-only — caller must
   * be the senior themselves. Returns the new/joined team id.
   */
  @Post('me/rejoin-team')
  async rejoinTeam(@CurrentUser() currentUser: SessionUser, @Body() body: unknown) {
    if (currentUser.role !== 'SENIOR') {
      throw apiError('REJOIN_TEAM_SENIOR_ONLY', HttpStatus.FORBIDDEN)
    }
    const dto = rejoinTeamSchema.parse(body)
    return this.usersService.rejoinTeam(currentUser.id, {
      teamMode: dto.teamMode,
      ...(dto.dropTeamId !== undefined && { dropTeamId: dto.dropTeamId }),
      ...(dto.hrIds !== undefined && { hrIds: dto.hrIds }),
    })
  }

  // Static named routes MUST come before :id to avoid NestJS matching "me" as an id param
  @Get('me')
  async getMe(@CurrentUser() currentUser: SessionUser) {
    const viewer = await this.usersService.findById(currentUser.id)
    if (!viewer) throw new ForbiddenException()
    return this.usersService.buildProfileView(viewer, currentUser.id, currentUser.impersonatorId)
  }

  @Patch('me')
  @AuditLog('profile_edit')
  async updateMe(@CurrentUser() currentUser: SessionUser, @Body() body: unknown) {
    const dto = updateProfileSchema.parse(body)
    return this.usersService
      .updateProfile(
        currentUser.id,
        compact(dto) as Parameters<typeof this.usersService.updateProfile>[1],
      )
      .then(withoutManagerShare)
  }

  @Patch('me/requisites')
  @AuditLog('requisites_edit')
  async updateMeRequisites(@CurrentUser() currentUser: SessionUser, @Body() body: unknown) {
    const dto = paymentRequisitesSchema.parse(body)
    if (
      (currentUser.role === 'SENIOR' || currentUser.role === 'ADMIN') &&
      dto.paymentMethod !== 'USDT_ERC20'
    ) {
      throw apiError('SENIOR_ADMIN_USDT_ONLY', HttpStatus.FORBIDDEN)
    }
    return this.usersService
      .updateRequisites(
        currentUser.id,
        dto as Parameters<typeof this.usersService.updateRequisites>[1],
      )
      .then(withoutManagerShare)
  }

  @Get(':id')
  async getProfile(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const viewer = await this.usersService.findById(currentUser.id)
    if (!viewer) throw new ForbiddenException()
    return this.usersService.buildProfileView(viewer, id, currentUser.impersonatorId)
  }

  @Get(':id/team')
  async getUserTeam(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: SessionUser,
  ) {
    const viewer = await this.usersService.findById(currentUser.id)
    const target = await this.usersService.findById(id)
    if (!viewer || !target) throw new ForbiddenException()
    const permissions = await this.accessService.getViewPermissions(viewer, target)
    if (!permissions.tabs.includes('team')) throw new ForbiddenException()
    // security-review PR #541 follow-up (HIGH): the viewer is threaded through
    // so getTeamMembersForUser can mask JUNIOR identity from a SENIOR viewer
    // (including SENIOR self-view — this is that self-view's data source).
    // His id too (SR-M-2, PR #1690): a junior viewer's own row is never hidden.
    return this.usersService.getTeamMembersForUser(id, viewer)
  }

  @Get(':id/audit-log')
  @Roles('ADMIN')
  async getAuditLog(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('page') pageParam?: string,
    @Query('limit') limitParam?: string,
  ) {
    const page = Math.max(1, parseInt(pageParam ?? '1', 10))
    const limit = Math.min(100, Math.max(1, parseInt(limitParam ?? '20', 10)))
    const { entries, total } = await this.auditLogService.list(id, page, limit)
    return { entries, total, page, limit }
  }

  @Get(':id/transactions')
  @Roles('ADMIN', 'MANAGER')
  async getUserTransactions(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: SessionUser,
  ) {
    // Himself (PR 7a); owner A2 2026-12-06: a readable-role user's rows of his snapshot; else [].
    if (currentUser.role === 'MANAGER') {
      if (!this.transactionsService) return []
      if (id.toLowerCase() !== currentUser.id) {
        const target = await this.usersService.findById(id)
        if (!target || !MANAGER_READABLE_TARGET_ROLES.has(target.role)) return []
      }
      return this.transactionsService.findAll(currentUser, { partyUserId: id })
    }
    // Defense-in-depth: also assert role explicitly here so removing/reordering
    // guards or decorators cannot accidentally expose this endpoint.
    if (currentUser.role !== 'ADMIN') {
      throw new ForbiddenException()
    }
    if (!this.transactionsService) return []
    // ADMIN sees all transactions in TransactionsService.findAll,
    // so we pass the real viewer — no role spoofing.
    return this.transactionsService.findAll(currentUser, { seniorId: id })
  }

  /**
   * Manager-role plan PR 3, part 2a (design §5): a MANAGER writes only an exclusively-his user — never
   * an ADMIN, another MANAGER or himself. ADMIN passes untouched.
   */
  private async assertManagerUserWrite(currentUser: SessionUser, id: string): Promise<void> {
    if (currentUser.role === 'MANAGER') {
      await this.accessService.assertManagerMayWriteUser(currentUser.id, id)
    }
  }

  /**
   * Review round 1 on PR #1559 (SR-H-1): a write by a MANAGER answers with the allow-list his
   * profile view gives (`buildProfileView`), never the raw row (requisites, googleId, …).
   */
  private async managerView(currentUser: SessionUser, id: string) {
    const viewer = await this.usersService.findById(currentUser.id)
    if (!viewer) throw new ForbiddenException()
    return (await this.usersService.buildProfileView(viewer, id)).user
  }

  /** The raw row to an ADMIN, the profile-view projection to a MANAGER (SR-H-1). */
  private async writeResult(currentUser: SessionUser, user: User) {
    return currentUser.role === 'MANAGER' ? this.managerView(currentUser, user.id) : user
  }

  @Patch(':id')
  @Roles('ADMIN', 'MANAGER')
  @AuditLog('profile_edit')
  async updateUser(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    // The scope gate runs before the body is parsed: a foreign target is a 403, never a 400.
    await this.assertManagerUserWrite(currentUser, id)
    const dto = compact(adminUpdateUserSchema.parse(body))
    // Per-field gate: login email, payout requisites and team wiring stay ADMIN only.
    if (currentUser.role === 'MANAGER') assertManagerEditableFields(dto)
    const user = await this.usersService.adminUpdateUser(
      id,
      dto as Parameters<typeof this.usersService.adminUpdateUser>[1],
      currentUser.id,
      currentUser,
    )
    return this.writeResult(currentUser, user)
  }

  @Patch(':id/role')
  @Roles('ADMIN', 'MANAGER')
  @AuditLog('role_change')
  async changeRole(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    // Into ADMIN, MANAGER or DROP, and out of ADMIN or MANAGER, stays refused for every actor
    // (`assertAssignableRole*`). Out of DROP is allowed; for a MANAGER only while the drop has no
    // live tie (owner 2026-12-01, CR-M-1: `assertManagerDropRoleChange`).
    await this.assertManagerUserWrite(currentUser, id)
    const dto = changeRoleSchema.parse(body)
    const user = await this.usersService.changeRole(id, dto.role, currentUser.id, currentUser)
    return this.writeResult(currentUser, user)
  }

  @Patch(':id/salary')
  @Roles('ADMIN', 'MANAGER')
  @AuditLog('salary_change')
  async changeSalary(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.assertManagerUserWrite(currentUser, id)
    const dto = changeSalarySchema.parse(body)
    const user = await this.usersService.changeSalary(
      id,
      compact(dto) as Parameters<typeof this.usersService.changeSalary>[1],
      currentUser.id,
      currentUser,
    )
    return this.writeResult(currentUser, user)
  }

  /**
   * task-pending-share, position 5. The affected SENIOR confirms a proposed
   * change to their OWN base share % (`users.seniorSharePercent`). No
   * `@Roles(...)` — mirrors `ProjectsController.approveDraft`: a caller who
   * was never the subject of a live proposal simply gets 404 from
   * `ApprovalsService` (no live row for them), so a role check would be
   * redundant, not protective.
   *
   * `@AuditLog('salary_change')` (task-648-fix-round-1, SR-M-1): before this
   * PR, `seniorSharePercent` only ever moved via `PATCH /:id` /
   * `PATCH /:id/salary`, both already decorated — this route is a THIRD
   * writer of the same column that had no audit coverage at all. The
   * interceptor reads `targetId` from `params.id`, present here.
   */
  @Post(SENIOR_SHARE_ROUTES.approve)
  @AuditLog('salary_change')
  approveSeniorShareChange(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: SessionUser,
  ) {
    return this.usersService.approveSeniorShareChange(id, currentUser)
  }

  /**
   * task-pending-share, design spec §3 decision 3 — rejection requires a
   * reason. Same no-`@Roles` reasoning as the approve endpoint above.
   * `@AuditLog('salary_change')` — SR-M-1, same reasoning as approve above.
   */
  @Post(SENIOR_SHARE_ROUTES.reject)
  @AuditLog('salary_change')
  rejectSeniorShareChange(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() currentUser: SessionUser,
  ) {
    const { reason } = rejectPendingShareSchema.parse(body)
    return this.usersService.rejectSeniorShareChange(id, reason, currentUser)
  }

  /**
   * task-648-fix-round-1 (SR-H-1). ADMIN withdraws an open base-share
   * proposal outright. No `@Roles(...)` — the service checks ADMIN
   * explicitly, same as the approve/reject pair above check impersonation.
   *
   * `@AuditLog('salary_change')` (task-648-fix-round-2, SR-M-7 / CR-M-2):
   * withdrawing moves `users.pendingSeniorSharePercent` and used to leave no
   * trace of WHO did it, while both its siblings above were decorated. The
   * interceptor's own before/after diff over the `users` row records
   * `pendingSeniorSharePercent` automatically (it is not in `IGNORE_FIELDS`),
   * so the decorator alone is the whole fix — no hand-rolled `record()` call
   * that could drift from what approve/reject log.
   */
  @Post(SENIOR_SHARE_ROUTES.cancel)
  @AuditLog('salary_change')
  cancelSeniorShareChange(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: SessionUser,
  ) {
    return this.usersService.cancelSeniorShareChange(id, currentUser)
  }

  @Patch(':id/requisites')
  @Roles('ADMIN')
  @AuditLog('requisites_edit')
  async changeRequisites(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const dto = changeRequisitesSchema.parse(body)
    const target = await this.usersService.findById(id)
    if (!target) throw apiError('USER_NOT_FOUND', HttpStatus.FORBIDDEN)
    if (
      (target.role === 'SENIOR' || target.role === 'ADMIN') &&
      dto.paymentMethod !== 'USDT_ERC20'
    ) {
      throw apiError('SENIOR_ADMIN_USDT_ONLY', HttpStatus.FORBIDDEN)
    }
    return this.usersService.updateRequisites(
      id,
      dto as Parameters<typeof this.usersService.updateRequisites>[1],
    )
  }

  @Patch(':id/note')
  @Roles('ADMIN', 'MANAGER')
  @AuditLog('note_set')
  async setNote(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.assertManagerUserWrite(currentUser, id)
    const dto = setNoteSchema.parse(body)
    const user = await this.usersService.setAdminNote(id, dto.note, currentUser)
    return this.writeResult(currentUser, user)
  }

  /**
   * task-user-emails-invite (spec §5 — "Админ должен уметь выслать
   * приглашение заново"). Regenerates the invite token for the user's
   * EXISTING PERSONAL row and re-sends the email — the recovery path for a
   * typo'd address, a lost email, or a delivery failure logged by
   * `PersonalEmailInviteMailerService`. `UsersService.
   * resendPersonalEmailInvite` throws `BadRequestException` (no PERSONAL row
   * at all) or `ConflictException` (already accepted) — both surface as
   * their standard HTTP status via NestJS's exception filter, no special
   * handling needed here.
   *
   * `@AdminWriteThrottle` — same rate-limit posture as every other admin
   * write on this controller (createUser, setNote, archiveUser, …); this
   * one ALSO triggers a real outbound email per call, which is reason
   * enough on its own even before considering it as a write.
   */
  @Post(':id/personal-email/resend-invite')
  @Roles('ADMIN')
  @AdminWriteThrottle()
  async resendPersonalEmailInvite(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    // `locale` is the INVITEE's stored language, read by the service from the invitee's own row.
    // Deliberately NO `@RequestLocale()` here: the only request present is the admin's, and its
    // cookie / `Accept-Language` would write the invitee's mail in the admin's language.
    const { rawToken, email, displayName, locale } =
      await this.usersService.resendPersonalEmailInvite(id, currentUser.id)
    // copy-review PR #623 (COPY-M-1): report whether the mail actually left
    // this process — the frontend toast must not claim "отправлено" when
    // sendInvite silently no-op'd (missing API key) or exhausted its retries.
    const delivered = await this.inviteMailer.sendInvite({
      to: email,
      displayName,
      rawToken,
      locale,
    })
    return { ok: true, delivered }
  }

  /**
   * PATCH /api/users/:id/personal-email — security-review PR #623 round 4,
   * owner decision (see `changePersonalEmailSchema`'s doc, `@crm/shared`):
   * fast, unconditional fix for a mistyped personal address. Deliberately a
   * SEPARATE endpoint from `PATCH /:id` (`updateUser` above) — see that
   * schema's own comment for why this stays out of `adminUpdateUserSchema`.
   *
   * `@AuditLog` is NOT used here — `UsersService.changePersonalEmail`
   * records its own audit entry directly (`personal_email_changed`), for
   * the same reason `resendPersonalEmailInvite` does: the automatic
   * before/after diff `AuditInterceptor` performs compares the `users`
   * TABLE row, which never changes here (only `user_emails` does).
   *
   * SR-L-2 (security-review PR #623 round 5): `@AdminWriteThrottle()`
   * (5/min) was flagged as possibly too tight for this specific endpoint —
   * this is the emergency-revocation path, and if a raced accept forced the
   * admin to retry, the 5/min budget could be exhausted mid-incident.
   * Left unchanged: that concern was downstream of SR-H-5 (`UsersService.
   * acceptPersonalEmailInvite`'s own doc), which removed the race that
   * would have forced a retry in the first place — a correctly-ordered
   * `changePersonalEmail` call now either succeeds outright or blocks
   * briefly on a row lock, never fails and needs re-issuing. 5/min remains
   * generous for a single deliberate admin action.
   */
  @Patch(':id/personal-email')
  @Roles('ADMIN')
  @AdminWriteThrottle()
  async changePersonalEmail(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const dto = changePersonalEmailSchema.parse(body)
    const result = await this.usersService.changePersonalEmail(
      id,
      dto.personalEmail,
      currentUser.id,
    )
    if (!result) return { ok: true, delivered: null }
    const delivered = await this.inviteMailer.sendInvite({
      to: result.email,
      displayName: result.displayName,
      rawToken: result.rawToken,
      // The invitee's stored language, not the admin's request locale (see resend-invite above).
      locale: result.locale,
    })
    return { ok: true, delivered }
  }

  @Delete(':id')
  @Roles('ADMIN', 'MANAGER')
  async archiveUser(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    // Backlog 501: `ParseUUIDPipe` passes an uppercase uuid, the session holds the stored lowercase one.
    if (id.toLowerCase() === currentUser.id) {
      throw apiError('CANNOT_ARCHIVE_YOURSELF', HttpStatus.FORBIDDEN)
    }
    // AC 5: the archive cascade must stay inside his scope (`manager-user-writes.ts`).
    if (currentUser.role === 'MANAGER') {
      await this.accessService.assertArchiveCascadeInScope(currentUser.id, id)
    }
    const user = await this.usersService.archive(id, currentUser.id, currentUser)
    // SR-H-1: the archived user may leave his read scope, so a MANAGER gets the id and the date only.
    return currentUser.role === 'MANAGER' ? { id: user.id, archivedAt: user.archivedAt } : user
  }

  @Post(':id/unarchive')
  @Roles('ADMIN')
  async unarchiveUser(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.usersService.unarchive(id, currentUser.id)
  }

  @Get(':id/archive-impact')
  @Roles('ADMIN', 'MANAGER')
  async archiveImpact(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    // #1615 g3: the preview answers a MANAGER only where his archive would pass (same rule as DELETE).
    if (currentUser.role === 'MANAGER') {
      await this.accessService.assertArchiveCascadeInScope(currentUser.id, id)
    }
    return this.usersService.getArchiveImpact(id, currentUser)
  }

  /**
   * GET /api/users/me/salary-meta — self-only salary metadata for JUNIOR hub.
   *
   * Returns current monthly salary, currency, and the date it was last changed
   * (from user_audit_log where changes contains 'monthlySalary' key).
   * No role restriction — any authenticated user can query their own data.
   * Self-only by construction: userId from JWT, no param accepted.
   *
   * AC3/4: salary block in JUNIOR hub.
   */
  @Get('me/salary-meta')
  async getSalaryMeta(@CurrentUser() currentUser: SessionUser) {
    return this.usersService.getSalaryMeta(currentUser.id)
  }
}
