/**
 * MANAGER default-deny (manager-role plan PR 2, AC 2 / AC 5): an app-wide sweep over EVERY HTTP
 * handler reachable from `AppModule`'s module graph (read from `@Module` metadata, no DI compile).
 *
 * Each handler falls into exactly one bucket:
 *  - guarded: it carries a non-empty `@Roles` set and `RolesGuard` is applied (method or class). The
 *    REAL `RolesGuard` with the REAL `Reflector` must refuse a MANAGER session with
 *    `FORBIDDEN_INSUFFICIENT_ROLE`. A `@Roles` set without `RolesGuard` applied is a failure: the
 *    decorator alone is a no-op.
 *  - unguarded: no effective `@Roles` (or an empty override). `RolesGuard` lets everyone through, so
 *    the handler must be listed in `UNGUARDED` below with the reason MANAGER is safe there. A new
 *    unguarded handler fails this test until it is classified.
 *
 * The literal table is the audit record; the `manager-deny` HTTP specs prove the SERVICE rows.
 */
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { type ExecutionContext, type Type } from '@nestjs/common'
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'
import type { SessionUser } from '@crm/shared'
import { RolesGuard } from './common/guards/roles.guard'
import { ROLES_KEY } from './common/decorators/roles.decorator'

// `AppModule` validates env the moment it is evaluated, so the placeholders must exist before it
// is imported (same `||=` reasoning as `app.module.spec.ts`: the pre-push run carries an empty
// `DATABASE_URL`). `vi.hoisted` runs before every import of this file. Nothing is instantiated,
// so nothing connects.
vi.hoisted(() => {
  process.env['DATABASE_URL'] ||= 'postgresql://test:test@localhost:5432/test'
  process.env['GOOGLE_CLIENT_ID'] ||= 'test-google-client-id'
  process.env['GOOGLE_CLIENT_SECRET'] ||= 'test-google-client-secret'
  process.env['GOOGLE_CALLBACK_URL'] ||= 'http://localhost:3001/api/auth/google/callback'
  process.env['JWT_SECRET'] ||= 'x'.repeat(40)
  process.env['SESSION_SECRET'] ||= 'x'.repeat(40)
})
import { AppModule } from './app.module'

type Ctor = Type<object>

/**
 * Why each unguarded handler is safe for a MANAGER:
 *  - SELF: scoped to the caller's own id from the session (his own data; AC 2 self endpoints or
 *    onboarding steps).
 *  - SERVICE: the service body refuses a MANAGER (403 or empty) or narrows him to his scope; proven
 *    per controller by its `*.manager-deny.rbac.integration.spec.ts` or
 *    `*.manager-scope.rbac.integration.spec.ts`.
 *  - PUBLIC: no session data at all, or infrastructure (telemetry, health).
 */
type Why = 'SELF' | 'SERVICE' | 'PUBLIC'

const UNGUARDED: Record<string, Why> = {
  // auth — sign-in flows carry no session; the rest act on the caller's own session only.
  'AuthController.devLogin': 'PUBLIC',
  'AuthController.googleCallback': 'PUBLIC',
  'AuthController.googleOneTap': 'PUBLIC',
  'AuthController.initiateGoogleAuth': 'PUBLIC',
  'AuthController.startInviteAccept': 'PUBLIC',
  'AuthController.logout': 'SELF',
  'AuthController.me': 'SELF',
  // only while an ADMIN impersonates; the origin must be an ADMIN
  'AuthController.stopImpersonating': 'SELF',
  // finance — every service gate is an ADMIN / SENIOR / DROP allow-list
  'BalanceController.getAdmin': 'SERVICE',
  'BalanceController.getSenior': 'SERVICE',
  'BalanceController.getTotalEarned': 'SERVICE',
  'FinanceSummaryController.getDropSelfIncomes': 'SERVICE',
  'FinanceSummaryController.getDropSelfPayments': 'SERVICE',
  'FinanceSummaryController.getDropSelfSummary': 'SERVICE',
  // NBU exchange rates: no user data
  'FinanceSummaryController.getExchangeRate': 'PUBLIC',
  'PayoutRequestsController.findAll': 'SERVICE',
  'PendingObligationsController.list': 'SERVICE',
  'ProjectFinanceSettingsController.get': 'SERVICE',
  'ProjectFinanceSettingsController.upsert': 'SERVICE',
  'TransactionsController.attachReceipt': 'SERVICE',
  'TransactionsController.findAll': 'SERVICE',
  'TransactionsController.findOne': 'SERVICE',
  'TransactionsController.updateSeniorIncome': 'SERVICE',
  // credentials — `canAccess` / `assertUserCredentialsAccess` are ADMIN / JUNIOR / HR allow-lists
  'CredentialsController.create': 'SERVICE',
  'CredentialsController.list': 'SERVICE',
  'CredentialsController.remove': 'SERVICE',
  'CredentialsController.reveal': 'SERVICE',
  'CredentialsController.update': 'SERVICE',
  'UserCredentialsController.list': 'SERVICE',
  'UserCredentialsController.reveal': 'SERVICE',
  'UserCredentialsController.update': 'SERVICE',
  // contracts — templates exist only for HR / SENIOR / JUNIOR / DROP; personal contract is self-only
  'ContractTemplatesController.current': 'SERVICE',
  'EmployeeContractsController.get': 'SELF',
  'EmployeeContractsController.getPdf': 'SELF',
  'OnboardingContractController.getForSigning': 'SELF',
  'OnboardingContractController.getOwnPdf': 'SELF',
  'OnboardingController.status': 'SELF',
  'SignedContractsController.findMine': 'SELF',
  'SignedContractsController.getMyContractStatus': 'SELF',
  'SignedContractsController.sign': 'SELF',
  'TosController.accept': 'SELF',
  'TosController.current': 'SELF',
  // notifications and the pending inbox — keyed by the caller's id
  'NotificationsController.delete': 'SELF',
  'NotificationsController.getPreferences': 'SELF',
  'NotificationsController.list': 'SELF',
  'NotificationsController.markAllRead': 'SELF',
  'NotificationsController.markRead': 'SELF',
  'NotificationsController.updatePreferences': 'SELF',
  'PendingController.getPending': 'SELF',
  // users — own profile; another user's card goes through `getViewPermissions` (no tab for MANAGER)
  'UsersController.getMe': 'SELF',
  'UsersController.getSalaryMeta': 'SELF',
  'UsersController.updateMe': 'SELF',
  'UsersController.updateMeRequisites': 'SELF',
  'UsersController.getProfile': 'SERVICE',
  'UsersController.getUserTeam': 'SERVICE',
  'UsersController.findAll': 'SERVICE',
  'UsersController.rejoinTeam': 'SERVICE',
  // share decisions: only the named approver (a SENIOR) or an ADMIN
  'UsersController.approveSeniorShareChange': 'SERVICE',
  'UsersController.cancelSeniorShareChange': 'SERVICE',
  'UsersController.rejectSeniorShareChange': 'SERVICE',
  // infrastructure and public surfaces
  'ContactController.submit': 'PUBLIC',
  'CspReportsController.report': 'PUBLIC',
  'HealthController.check': 'PUBLIC',
  'HealthController.ready': 'PUBLIC',
  'InvoicesVerifyController.verify': 'PUBLIC',
  'MeetingRecorderWebhookController.receiveWebhook': 'PUBLIC',
  'PublicVacanciesController.apply': 'PUBLIC',
  'PublicVacanciesController.getPublicBySlug': 'PUBLIC',
  'PublicVacanciesController.listPublic': 'PUBLIC',
  'TelemetryController.reportError': 'PUBLIC',
  'TelemetryController.reportEvents': 'PUBLIC',
  // machine token guard (`TelemetryDigestTokenGuard`), no session
  'TelemetryDigestController.getDigest': 'PUBLIC',
  // documents — owner-only for a MANAGER: his own AVATAR (and own INVOICE rows); any other id is 404
  'DocumentsController.download': 'SELF',
  'DocumentsController.list': 'SELF',
  'DocumentsController.preview': 'SELF',
  'DocumentsController.softDelete': 'SELF',
  'DocumentsController.thumbnail': 'SELF',
  'DocumentsController.upload': 'SELF',
  // invoices — no `@Roles` on the controller (every role reads its own); the service narrows a
  // MANAGER to his counterparty invoices plus rows in `managerSnapshotScope`, names and ids shown
  // (owner D1), the PDF owner-only (#1615 group 5, invoices.manager-scope.rbac.integration.spec.ts).
  // Signing stays counterparty-only (`INVOICE_NOT_COUNTERPARTY`).
  'InvoicesController.detail': 'SERVICE',
  'InvoicesController.list': 'SERVICE',
  'InvoicesController.sign': 'SELF',
  // signed contracts by id — ADMIN or the row's own user, else 403
  'SignedContractsController.downloadPdf': 'SELF',
  'SignedContractsController.findOne': 'SELF',
  // legends — `canAccess` is an ADMIN / HR / JUNIOR allow-list, tail `return false`
  'LegendsController.addEntry': 'SERVICE',
  'LegendsController.getLegend': 'SERVICE',
  'LegendsController.upsertLegend': 'SERVICE',
  // projects — `ProjectAccessService.assertAccess` ends in 403, `findAll` in `[]`; writes are
  // ADMIN / HR; draft and share decisions are for the named approver only
  'ProjectsController.addMember': 'SERVICE',
  'ProjectsController.approveDraft': 'SERVICE',
  'ProjectsController.approveSeniorShareChange': 'SERVICE',
  'ProjectsController.cancelSeniorShareChange': 'SERVICE',
  'ProjectsController.create': 'SERVICE',
  'ProjectsController.findAll': 'SERVICE',
  'ProjectsController.findDropOwnProjects': 'SERVICE',
  'ProjectsController.findOne': 'SERVICE',
  'ProjectsController.getHrContact': 'SERVICE',
  'ProjectsController.rejectDraft': 'SERVICE',
  'ProjectsController.rejectSeniorShareChange': 'SERVICE',
  'ProjectsController.removeMember': 'SERVICE',
  'ProjectsController.update': 'SERVICE',
  // meeting-recorder media — bearer token of an ADMIN-created connection, no session
  'RecordingMediaController.complete': 'PUBLIC',
  'RecordingMediaController.create': 'PUBLIC',
  'RecordingMediaController.part': 'PUBLIC',
  'RecordingMediaController.playback': 'PUBLIC',
  'RecordingMediaController.status': 'PUBLIC',
  // senior resumes — `canAccessResume` (ADMIN / HR, SENIOR self read) at the top of every method
  'SeniorResumesController.confirm': 'SERVICE',
  'SeniorResumesController.editStaged': 'SERVICE',
  'SeniorResumesController.get': 'SERVICE',
  'SeniorResumesController.getPdf': 'SERVICE',
  'SeniorResumesController.getSource': 'SERVICE',
  'SeniorResumesController.getStagedPdf': 'SERVICE',
  'SeniorResumesController.ingestText': 'SERVICE',
  'SeniorResumesController.regenerateStaged': 'SERVICE',
  'SeniorResumesController.remove': 'SERVICE',
  'SeniorResumesController.submit': 'SERVICE',
  'SeniorResumesController.update': 'SERVICE',
  'SeniorResumesController.updateFacts': 'SERVICE',
  'SeniorResumesController.updateHeader': 'SERVICE',
  'SeniorResumesController.updateLayout': 'SERVICE',
  'SeniorResumesController.updateTemplate': 'SERVICE',
  'SeniorResumesController.uploadSource': 'SERVICE',
  // teams — explicit MANAGER deny in `findAll` and `assertAccess` (membership is not a grant);
  // writes are ADMIN / HR
  'TeamsController.addMember': 'SERVICE',
  'TeamsController.create': 'SERVICE',
  'TeamsController.findAll': 'SERVICE',
  'TeamsController.findOne': 'SERVICE',
  'TeamsController.removeMember': 'SERVICE',
  'TeamsController.update': 'SERVICE',
  // vacancies — 404 for anyone but ADMIN / HR, and for a MANAGER outside the vacancies he
  // created (PR 3b-1)
  'VacanciesController.getResumePreviewUrl': 'SERVICE',
}

function collectControllers(): Ctor[] {
  const seen = new Set<unknown>()
  const controllers = new Set<Ctor>()
  const visit = (entry: unknown): void => {
    if (!entry) return
    // forwardRef(() => X)
    if (typeof entry === 'object' && 'forwardRef' in (entry as object)) {
      visit((entry as { forwardRef: () => unknown }).forwardRef())
      return
    }
    // Dynamic module `{ module: X, controllers?, imports? }`
    if (typeof entry === 'object' && 'module' in (entry as object)) {
      const dyn = entry as { module: unknown; controllers?: Ctor[]; imports?: unknown[] }
      for (const c of dyn.controllers ?? []) controllers.add(c)
      for (const i of dyn.imports ?? []) visit(i)
      visit(dyn.module)
      return
    }
    if (typeof entry !== 'function' || seen.has(entry)) return
    seen.add(entry)
    const own = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, entry) ?? []) as Ctor[]
    for (const c of own) controllers.add(c)
    const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, entry) ?? []) as unknown[]
    for (const i of imports) visit(i)
  }
  visit(AppModule)
  return [...controllers]
}

interface Handler {
  key: string
  ctor: Ctor
  method: string
  handler: (...args: unknown[]) => unknown
}

function collectHandlers(): Handler[] {
  const out: Handler[] = []
  for (const ctor of collectControllers()) {
    const proto = ctor.prototype as Record<string, unknown>
    for (const method of Object.getOwnPropertyNames(proto)) {
      if (method === 'constructor') continue
      const handler = proto[method]
      if (typeof handler !== 'function') continue
      if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue
      if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue
      out.push({
        key: `${ctor.name}.${method}`,
        ctor,
        method,
        handler: handler as (...args: unknown[]) => unknown,
      })
    }
  }
  return out
}

const reflector = new Reflector()
const guard = new RolesGuard(reflector)
const MANAGER: SessionUser = {
  id: '00000000-0000-4000-8000-0000000000aa',
  email: 'manager@test.local',
  role: 'MANAGER',
} as SessionUser

function rolesOf(h: Handler): string[] | undefined {
  return reflector.getAllAndOverride<string[] | undefined>(ROLES_KEY, [h.handler, h.ctor])
}

function rolesGuardApplied(h: Handler): boolean {
  const guards = [
    ...((Reflect.getMetadata(GUARDS_METADATA, h.handler) ?? []) as unknown[]),
    ...((Reflect.getMetadata(GUARDS_METADATA, h.ctor) ?? []) as unknown[]),
  ]
  return guards.includes(RolesGuard)
}

function ctxFor(h: Handler): ExecutionContext {
  return {
    getHandler: () => h.handler,
    getClass: () => h.ctor,
    switchToHttp: () => ({ getRequest: () => ({ user: MANAGER }) }),
  } as unknown as ExecutionContext
}

const handlers = collectHandlers()
const guarded = handlers.filter((h) => (rolesOf(h)?.length ?? 0) > 0)
const unguarded = handlers.filter((h) => (rolesOf(h)?.length ?? 0) === 0)

/**
 * Manager-role plan PR 3 (design §5): the handlers whose `@Roles` names MANAGER, each with the
 * spec that proves its service-side scope. The guard lets him through; the service narrows him.
 */
const USER_WRITES =
  'exclusively his users — users.manager-writes.controller.unit.spec.ts + users.manager-writes.rbac.integration.spec.ts'
const INTERVIEW_BOARDS =
  'seniors he reads — interview-access-policy.manager.unit.spec.ts + interviews.manager-scope.rbac.integration.spec.ts'
const VACANCIES_HIS =
  'vacancies he created — applications.service.spec.ts + vacancies.service.spec.ts + vacancies.manager-scope.rbac.integration.spec.ts'
const CONTRACT_WRITES =
  'exclusively his users — employee-contracts.manager-gates.spec.ts + contracts.manager-scope.rbac.integration.spec.ts'
const JOB_SOURCING =
  'seniors he reads (403), opportunities of a senior he reads (404) — job-sourcing.roles.unit.spec.ts + job-sourcing.manager-scope.rbac.integration.spec.ts'
const JOB_QUEUE =
  'the live teams he manages, never STUDIO (404 outside) — queue-scope.service.spec.ts + job-sourcing.manager-scope.rbac.integration.spec.ts'
const ARCHIVE_G3 =
  'his own row, cascade in scope — project-archive.service.spec.ts + team-archive.util.spec.ts + projects/manager-archive.rbac.integration.spec.ts'
const TAILORED =
  'the job queue scope (live teams he manages), the uniform 404 outside — tailored-resumes.controller.spec.ts + tailored-resumes.manager-scope.rbac.integration.spec.ts'
const ROLES_GRANTED: Record<string, string> = {
  'UsersController.createUser':
    'SENIOR/JUNIOR/HR in scope — create-user.manager.unit.spec.ts + users.manager-scope.rbac.integration.spec.ts',
  'UsersController.createDrop':
    'his HRs only, no requisites — drop-creation.manager.unit.spec.ts + users.manager-drops.rbac.integration.spec.ts',
  'UsersController.archiveDrop':
    'cascade in scope — users.manager-writes.controller.unit.spec.ts + users.manager-drops.rbac.integration.spec.ts',
  'UsersController.updateUser': USER_WRITES,
  'UsersController.changeRole': USER_WRITES,
  'UsersController.changeSalary': USER_WRITES,
  'UsersController.setNote': USER_WRITES,
  'UsersController.archiveUser':
    'exclusively his, cascade in scope — users.manager-writes.controller.unit.spec.ts + users.manager-writes.rbac.integration.spec.ts',
  // #1615 g3 (owner 2026-12-10; supersedes OQ-5 of PR #1559): archive his own project / team.
  'UsersController.archiveImpact': ARCHIVE_G3,
  'ProjectsController.archive': ARCHIVE_G3,
  'ProjectsController.unarchive': ARCHIVE_G3,
  'ProjectsController.archiveImpact': ARCHIVE_G3,
  'TeamsController.archive': ARCHIVE_G3,
  'TeamsController.unarchive': ARCHIVE_G3,
  'TeamsController.archiveImpact': ARCHIVE_G3,
  // PR 7a (AC 5) + owner A2 (2026-12-06): himself, or a readable-role user's rows of his snapshot.
  'UsersController.getUserTransactions':
    'himself (managerMoneyScope) or a readable-role user (managerSnapshotScope) — users.manager-transactions.controller.unit.spec.ts + manager-profile-money.rbac.integration.spec.ts',
  // Issue #1615 group 2 (owner 2026-12-10 chat: read + write): senior availability.
  'SeniorAvailabilityController.get':
    'a senior he reads (getManagerScope), else 403 — senior-availability.service.spec.ts + senior-availability.manager-scope.rbac.integration.spec.ts',
  'SeniorAvailabilityController.set':
    'a senior exclusively his (isExclusivelyMine), else 403 — senior-availability.service.spec.ts + senior-availability.manager-scope.rbac.integration.spec.ts',
  // PR 3b-1 (hiring): the boards of the seniors he reads.
  'InterviewsController.hrSummary': INTERVIEW_BOARDS,
  'InterviewsController.boardSeniors': INTERVIEW_BOARDS,
  'InterviewsController.findBySenior': INTERVIEW_BOARDS,
  'InterviewsController.create': INTERVIEW_BOARDS,
  'InterviewsController.update': INTERVIEW_BOARDS,
  'InterviewsController.move': INTERVIEW_BOARDS,
  // PR 3b-1 (hiring): vacancies he created. `removeApplication` (a file hard-delete) stays denied.
  'VacanciesController.list': VACANCIES_HIS,
  'VacanciesController.create': VACANCIES_HIS,
  'VacanciesController.update': VACANCIES_HIS,
  'VacanciesController.remove': VACANCIES_HIS,
  'VacanciesController.listApplications': VACANCIES_HIS,
  'VacanciesController.updateApplication': VACANCIES_HIS,
  'VacanciesController.getResumeUrl': VACANCIES_HIS,
  'JobSourcingController.listSuggestions': JOB_SOURCING,
  'JobSourcingController.updateStatus': JOB_SOURCING,
  'JobSourcingController.openOpportunity': JOB_SOURCING,
  'JobSourcingController.listExclusions': JOB_SOURCING,
  'JobSourcingController.createExclusion': JOB_SOURCING,
  'JobSourcingController.deleteExclusion': JOB_SOURCING,
  'JobQueueController.createManualCard': JOB_QUEUE,
  'JobQueueController.parseManual': JOB_QUEUE,
  'JobQueueController.pickManual': JOB_QUEUE,
  'JobQueueController.list': JOB_QUEUE,
  'JobQueueController.seniorOptions': JOB_QUEUE,
  'JobQueueController.card': JOB_QUEUE,
  'JobQueueController.sources': JOB_QUEUE,
  'JobQueueController.seniors': JOB_QUEUE,
  'JobQueueController.submit': JOB_QUEUE,
  'JobQueueController.cancel': JOB_QUEUE,
  'JobQueueController.dismiss': JOB_QUEUE,
  'JobQueueController.undo': JOB_QUEUE,
  'JobQueueController.opened': JOB_QUEUE,
  // Issue #1615 group 1: tailored resumes of the cards and seniors in his queue scope.
  'TailoredResumesController.list': TAILORED,
  'TailoredResumesController.generate': TAILORED,
  'TailoredResumesController.edit': TAILORED,
  'TailoredResumesController.detail': TAILORED,
  'TailoredResumesController.pdf': TAILORED,
  // Manager-role plan PR 3b, part 3: employee contracts (write = exclusively his, read = his read scope).
  'EmployeeContractsController.update': CONTRACT_WRITES,
  'EmployeeContractsController.markReady': CONTRACT_WRITES,
  'EmployeeContractsController.revert': CONTRACT_WRITES,
  'EmployeeContractsController.reset': CONTRACT_WRITES,
  'EmployeeContractsController.updateCustomValues': CONTRACT_WRITES,
  'EmployeeContractsController.getVariables':
    'his read scope — employee-contracts.manager-gates.spec.ts + contracts.manager-scope.rbac.integration.spec.ts',
  // Manager-role plan PR 7b part 1 (AC 4, 6, 7, 8): his own snapshot; task-manager-finance-parity: himself
  // or an active ADMIN as the cash party (the handover stays himself only; USDT income lost its
  // self-pin in fix round 1, owner decision 2026-12-15).
  'TransactionsController.createExpense':
    'PROJECT scope on his live project or his own MANAGER_SETTLEMENT, paid by himself or an active ADMIN — transaction-entry.manager-cash.unit.spec.ts + manager-cash-expense.rbac.integration.spec.ts + manager-finance-parity.rbac.integration.spec.ts',
  'TransactionsController.createAdminIncome':
    'his own project of his snapshot, himself or an active ADMIN as the receiver — manager-cash-income.rbac.integration.spec.ts + manager-finance-parity.rbac.integration.spec.ts',
  'FinanceSummaryController.declareUsdtProjectIncome':
    'a USDT project of his snapshot, himself or an active ADMIN as the receiver — manager-cash-income.rbac.integration.spec.ts + admin-income-manager-receiver.rbac.integration.spec.ts',
  'TransactionsController.createSalary':
    'a post-cutoff salary of any active JUNIOR or HR but himself — manager-any-employee-salary.rbac.integration.spec.ts',
  'TransactionsController.paySalary':
    'a post-cutoff salary row of his snapshot or of any active JUNIOR or HR but himself, paid by himself or an active ADMIN — manager-any-employee-salary.rbac.integration.spec.ts +manager-cash-salary.rbac.integration.spec.ts + manager-finance-parity.rbac.integration.spec.ts',
  'TransactionsController.confirmPayout':
    'a payout of his post-cutoff snapshot, landed with himself or an active ADMIN — manager-cash-payout.rbac.integration.spec.ts + manager-finance-parity.rbac.integration.spec.ts',
  'PendingSettlementController.settleAdminBySourceTransaction':
    'an IOU of his post-cutoff snapshot, paid by himself or an active ADMIN — pending-settlement.manager.unit.spec.ts + manager-cash-settle.rbac.integration.spec.ts + manager-finance-parity.rbac.integration.spec.ts',
  'TransactionsController.createAdminTransfer':
    'a PENDING handover from himself to an ADMIN — transaction-entry.handover.unit.spec.ts + manager-cash-transfer.rbac.integration.spec.ts',
  // PR 7b review round 1 (QA-MED-1): the duplicate-salary warning of his own salary form.
  'FinanceSummaryController.getSalaryParts':
    'every part of a receiver and month he may record a salary for, else the parts of his own list — salary-parts.manager.unit.spec.ts + manager-any-employee-salary.rbac.integration.spec.ts',
  'FinanceSummaryController.listSalaryRecipients':
    'active JUNIOR and HR, id + displayName + role only; other roles 403 in the service — salary-recipients.unit.spec.ts + manager-any-employee-salary.rbac.integration.spec.ts',
  // Manager-role plan PR 9a (AC 3, 5): his own partner account, never a company figure.
  'FinanceSummaryController.getSummary':
    'his own partner account only — summary.manager.spec.ts + partner-accounts.rbac.integration.spec.ts',
  'PartnerAccountsController.getOne':
    'his own id only, a foreign id is 403 — partner-accounts.service.spec.ts + partner-accounts.rbac.integration.spec.ts',
  // task-manager-finance-parity (D-API): the party picker list, active ADMINs' id + name only.
  'CashPartiesController.list':
    'active non-former ADMINs, id + displayName only; other roles 403 in the service — cash-parties.controller.unit.spec.ts',
  // Issue #1615 group 4: a live DROP team he manages, to a senior exclusively his.
  'TeamsController.rotateSenior':
    'his live DROP team, an exclusively-his senior — teams.drop.spec.ts + teams.manager-rotate-senior.rbac.integration.spec.ts',
}

describe('MANAGER default-deny — app-wide @Roles sweep (plan PR 2)', () => {
  it('reads a non-trivial handler set from the AppModule graph', () => {
    // A broken walk would make every assertion below vacuous.
    expect(handlers.length).toBeGreaterThan(250)
    expect(guarded.length).toBeGreaterThan(120)
  })

  it('the @Roles sets that grant MANAGER are exactly the PR 3 / PR 3b grants', () => {
    expect(
      guarded
        .filter((h) => rolesOf(h)!.includes('MANAGER'))
        .map((h) => h.key)
        .sort(),
    ).toEqual(Object.keys(ROLES_GRANTED).sort())
  })

  it('every @Roles set is enforced: RolesGuard is applied on the handler or its class', () => {
    expect(guarded.filter((h) => !rolesGuardApplied(h)).map((h) => h.key)).toEqual([])
  })

  it.each(guarded.filter((h) => !(h.key in ROLES_GRANTED)).map((h) => [h.key, h] as const))(
    '%s refuses a MANAGER with FORBIDDEN_INSUFFICIENT_ROLE',
    (_key, h) => {
      let thrown: unknown
      try {
        guard.canActivate(ctxFor(h))
      } catch (e) {
        thrown = e
      }
      expect(thrown).toMatchObject({
        status: 403,
        response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' },
      })
    },
  )

  it('every unguarded handler is classified, and the table lists no stale handler', () => {
    const live = unguarded.map((h) => h.key).sort()
    expect(live).toEqual(Object.keys(UNGUARDED).sort())
  })

  // Company-account removal S2 (AC 1): no route under /api/company-account is mounted any more.
  it('no controller is mounted under /company-account', () => {
    const paths = collectControllers().flatMap((ctor) => {
      const p = Reflect.getMetadata(PATH_METADATA, ctor) as string | string[] | undefined
      return Array.isArray(p) ? p : [p ?? '']
    })
    // Non-vacuity floor (50 controllers after S2), not a count.
    expect(paths.length).toBeGreaterThan(40)
    expect(paths.filter((p) => /^\/?company-account(\/|$)/.test(p))).toEqual([])
  })
})
