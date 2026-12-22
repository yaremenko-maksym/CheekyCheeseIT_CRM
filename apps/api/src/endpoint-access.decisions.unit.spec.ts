/**
 * Audit hardening §D (D1, D2): every HTTP handler reachable from `AppModule` carries an access
 * decision. `RolesGuard` lets a request through when a handler has no `@Roles` metadata, so a
 * handler without a decision is open to every signed-in role. Each handler must be exactly one of:
 *  - role-gated: an effective non-empty `@Roles` AND `RolesGuard` bound on the handler or its class
 *    (`@Roles` alone is a no-op: `RolesGuard` is not an `APP_GUARD`);
 *  - public: `@Public()` (no session; a token guard may gate it instead);
 *  - an entry in `ACCESS_EXCEPTIONS` below naming the function that enforces access.
 * The role lists themselves are proven over HTTP by `endpoint-roles.matrix.rbac.integration.spec.ts`.
 */
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { RolesGuard } from './common/guards/roles.guard'
import { ROLES_KEY } from './common/decorators/roles.decorator'
import { IS_PUBLIC_KEY } from './auth/public.decorator'
import {
  ROLES_PIN_FILE,
  collectHandlers,
  guardsOf,
  metadataOf,
  readRolesPin,
  roleLists,
  writeRolesPin,
} from './test/__test-helpers__/app-handlers'

// `AppModule` validates env the moment it is evaluated (same reasoning as
// `manager-deny.roles-sweep.unit.spec.ts`). Nothing is instantiated, so nothing connects.
vi.hoisted(() => {
  process.env['DATABASE_URL'] ||= 'postgresql://test:test@localhost:5432/test'
  process.env['GOOGLE_CLIENT_ID'] ||= 'test-google-client-id'
  process.env['GOOGLE_CLIENT_SECRET'] ||= 'test-google-client-secret'
  process.env['GOOGLE_CALLBACK_URL'] ||= 'http://localhost:3001/api/auth/google/callback'
  process.env['JWT_SECRET'] ||= 'x'.repeat(40)
  process.env['SESSION_SECRET'] ||= 'x'.repeat(40)
})
import { AppModule } from './app.module'

const EXCEPTIONS_FILE = 'ACCESS_EXCEPTIONS in apps/api/src/endpoint-access.decisions.unit.spec.ts'

/**
 * `reason` says who may call the handler and what they get. `enforcedBy` is the function whose body
 * makes that decision (`Class.method`, or `module-file.function` for a free function).
 * `'under review'` marks a handler whose access is reviewed separately.
 */
type AccessException = { reason: string; enforcedBy: `${string}.${string}` } | 'under review'

const ACCESS_EXCEPTIONS: Readonly<Record<string, AccessException>> = {
  'AuthController.me': {
    reason: 'any signed-in role reads its own session row (session id)',
    enforcedBy: 'AuthController.me',
  },
  'AuthController.stopImpersonating': {
    reason:
      'only a session whose signed JWT carries impersonatorId, and only back to an origin that is still an ADMIN',
    enforcedBy: 'AuthController.stopImpersonating',
  },
  'BalanceController.getAdmin': {
    reason: 'an ADMIN reads only his own balance; every other caller 403',
    enforcedBy: 'BalanceService.assertCanReadAdminBalance',
  },
  'BalanceController.getSenior': {
    reason: 'ADMIN any senior, a SENIOR only himself; every other caller 403',
    enforcedBy: 'BalanceService.assertCanReadSeniorBalance',
  },
  'BalanceController.getTotalEarned': {
    reason: 'ADMIN only; every other caller 403',
    enforcedBy: 'BalanceService.assertCanReadTotalEarned',
  },
  'ContractTemplatesController.current': {
    reason: 'ADMIN any role, every other caller only the template of his own role (403 otherwise)',
    enforcedBy: 'ContractTemplatesController.current',
  },
  'CredentialsController.create': {
    reason:
      'project credentials: ADMIN, MANAGER of the live project, JUNIOR active member, HR whose scope covers it; else 403',
    enforcedBy: 'CredentialsService.assertAccess',
  },
  'CredentialsController.list': {
    reason:
      'project credentials: ADMIN, MANAGER of the live project, JUNIOR active member, HR whose scope covers it; else 403',
    enforcedBy: 'CredentialsService.assertAccess',
  },
  'CredentialsController.remove': {
    reason:
      'project credentials: ADMIN, MANAGER of the live project, JUNIOR active member, HR whose scope covers it; else 403',
    enforcedBy: 'CredentialsService.assertAccess',
  },
  'CredentialsController.reveal': {
    reason:
      'project credentials: ADMIN, MANAGER of the live project, JUNIOR active member, HR whose scope covers it; else 403',
    enforcedBy: 'CredentialsService.assertAccess',
  },
  'CredentialsController.update': {
    reason:
      'project credentials: ADMIN, MANAGER of the live project, JUNIOR active member, HR whose scope covers it; else 403',
    enforcedBy: 'CredentialsService.assertAccess',
  },
  'DocumentsController.download': {
    reason:
      "ADMIN, the owner, a teammate SENIOR/HR for RESUME/SCAN, an HR for his seniors' CONTRACT, HR/SENIOR for LOGO, a MANAGER in his document scope; else 404",
    enforcedBy: 'DocumentsService.findActiveOrThrow',
  },
  'DocumentsController.list': {
    reason:
      'ADMIN all; a DROP pinned to his own documents; other roles get the owner set their scope allows (empty when none)',
    enforcedBy: 'DocumentsService.list',
  },
  'DocumentsController.preview': {
    reason: 'same reader rule as download; else 404',
    enforcedBy: 'DocumentsService.findActiveOrThrow',
  },
  'DocumentsController.softDelete': {
    reason: 'ADMIN or the document owner; else 403',
    enforcedBy: 'DocumentsService.softDelete',
  },
  'DocumentsController.thumbnail': {
    reason: 'same reader rule as download; else 404',
    enforcedBy: 'DocumentsService.findActiveOrThrow',
  },
  'DocumentsController.upload': {
    reason:
      'per-role category and owner rules (a MANAGER also needs the owner, transaction or project in his scope); else 403',
    enforcedBy: 'DocumentsService.upload',
  },
  'EmployeeContractsController.get': {
    reason: 'ADMIN, the contract owner, or a MANAGER who reads that user; else 403',
    enforcedBy: 'manager-contract-access.assertMayReadUserContract',
  },
  'EmployeeContractsController.getPdf': {
    reason:
      'ADMIN, the contract owner, or a MANAGER who reads that user (never the signed snapshot); else 403',
    enforcedBy: 'manager-contract-access.assertMayReadUserContract',
  },
  'FinanceSummaryController.getDropSelfIncomes': {
    reason: 'DROP only (403 otherwise), his own incomes',
    enforcedBy: 'DropSelfService.getDropSelfIncomes',
  },
  'FinanceSummaryController.getDropSelfPayments': {
    reason: 'DROP only (403 otherwise), his own payments',
    enforcedBy: 'DropSelfService.getDropSelfPayments',
  },
  'FinanceSummaryController.getDropSelfSummary': {
    reason: 'DROP only (403 otherwise), his own summary',
    enforcedBy: 'DropSelfService.getDropSelfSummary',
  },
  'FinanceSummaryController.getExchangeRate': {
    reason: 'any signed-in role: public NBU exchange rates, no user data',
    enforcedBy: 'FinanceSummaryController.getExchangeRate',
  },
  'InvoicesController.detail': {
    reason: 'ADMIN, the counterparty, or a MANAGER for a row in his scope; else 403',
    enforcedBy: 'invoice-view-access.assertCanViewInvoice',
  },
  'InvoicesController.list': {
    reason:
      'ADMIN all; a MANAGER his counterparty rows plus his snapshot scope; every other role only invoices where he is the counterparty',
    enforcedBy: 'InvoiceQueryService.listInvoices',
  },
  'InvoicesController.sign': {
    reason: 'only the counterparty of the transaction (INVOICE_NOT_COUNTERPARTY 403 otherwise)',
    enforcedBy: 'InvoicesService.signInvoice',
  },
  'LegendsController.addEntry': {
    reason:
      'project legend: ADMIN, an HR covering the project, a JUNIOR member, the MANAGER of the live project; never its senior or drop; else 403 (MANAGER 404)',
    enforcedBy: 'LegendsService.canAccess',
  },
  'LegendsController.getLegend': {
    reason:
      'project legend: ADMIN, an HR covering the project, a JUNIOR member, the MANAGER of the live project; never its senior or drop; else 403 (MANAGER 404)',
    enforcedBy: 'LegendsService.canAccess',
  },
  'LegendsController.upsertLegend': {
    reason:
      'project legend: ADMIN, an HR covering the project, a JUNIOR member, the MANAGER of the live project; never its senior or drop; else 403 (MANAGER 404)',
    enforcedBy: 'LegendsService.canAccess',
  },
  'NotificationsController.delete': {
    reason: 'any signed-in role, keyed by the caller session id; a row of another user is refused',
    enforcedBy: 'NotificationsService.delete',
  },
  'NotificationsController.getPreferences': {
    reason: 'any signed-in role, keyed by the caller session id',
    enforcedBy: 'NotificationPreferencesService.listForUser',
  },
  'NotificationsController.list': {
    reason: 'any signed-in role, keyed by the caller session id',
    enforcedBy: 'NotificationsService.listForUser',
  },
  'NotificationsController.markAllRead': {
    reason: 'any signed-in role, keyed by the caller session id',
    enforcedBy: 'NotificationsService.markAllRead',
  },
  'NotificationsController.markRead': {
    reason: 'any signed-in role, keyed by the caller session id; a row of another user is refused',
    enforcedBy: 'NotificationsService.markRead',
  },
  'NotificationsController.updatePreferences': {
    reason: 'any signed-in role, keyed by the caller session id',
    enforcedBy: 'NotificationPreferencesService.updateForUser',
  },
  'OnboardingContractController.getForSigning': {
    reason: 'any signed-in role reads only his own READY_TO_SIGN contract (session id)',
    enforcedBy: 'EmployeeContractsService.getReadyForSigning',
  },
  'OnboardingContractController.getOwnPdf': {
    reason: 'any signed-in role renders only his own READY_TO_SIGN contract (session id)',
    enforcedBy: 'EmployeeContractsService.getReadyForSigning',
  },
  'OnboardingController.status': {
    reason: 'any signed-in role reads his own onboarding status (session id and role)',
    enforcedBy: 'OnboardingService.getStatus',
  },
  'PayoutRequestsController.findAll': {
    reason: 'ADMIN all; a SENIOR or DROP only his own rows; any other role reads nothing',
    enforcedBy: 'PayoutRequestReadService.findPayoutRequests',
  },
  'PendingController.getPending': {
    reason:
      'any signed-in role: the approvals where he is the approver and his own contract; the proposed-by-me list only for ADMIN',
    enforcedBy: 'PendingService.getPending',
  },
  'PendingObligationsController.list': {
    reason: 'ADMIN and SENIOR only (403 otherwise); a SENIOR is pinned to his own creditor id',
    enforcedBy: 'BalanceService.assertCanListPendingObligations',
  },
  'ProjectFinanceSettingsController.get': {
    reason: 'ADMIN any project, a MANAGER only his live project; else 403',
    enforcedBy: 'ProjectFinanceSettingsService.getProjectFinanceSettings',
  },
  'ProjectFinanceSettingsController.upsert': {
    reason: 'ADMIN only; else 403',
    enforcedBy: 'ProjectFinanceSettingsService.upsertProjectFinanceSettings',
  },
  'ProjectsController.addMember': {
    reason: 'ADMIN, HR or MANAGER only, then per-project scope.',
    enforcedBy: 'ProjectMembersService.addMember',
  },
  'ProjectsController.approveDraft': {
    reason: 'Only an invited approver with a live approval row can answer.',
    enforcedBy: 'ApprovalsService.assertRespondable',
  },
  'ProjectsController.approveSeniorShareChange': {
    reason:
      'Only an invited approver can answer; a manager cannot approve a change to his own share.',
    enforcedBy: 'ProjectShareChangeService.approveSeniorShareChange',
  },
  'ProjectsController.cancelSeniorShareChange': {
    reason: 'ADMIN, or a MANAGER on his own project.',
    enforcedBy: 'ProjectShareChangeService.cancelSeniorShareChange',
  },
  'ProjectsController.create': {
    reason:
      'ADMIN, HR or MANAGER only; finance fields and manager staffing checked in the service.',
    enforcedBy: 'ProjectsService.create',
  },
  'ProjectsController.findAll': {
    reason:
      'Every role lists projects; non-ADMIN/MANAGER callers are narrowed to their own projects in the service.',
    enforcedBy: 'ProjectsService.findAll',
  },
  'ProjectsController.findDropOwnProjects': {
    reason: 'DROP only; other roles get DROP_PROJECT_ACCESS_DENIED.',
    enforcedBy: 'ProjectScopedReadService.findDropOwnProjects',
  },
  'ProjectsController.findOne': {
    reason: 'Manager scope plus per-project membership check.',
    enforcedBy: 'ProjectAccessService.assertAccess',
  },
  'ProjectsController.getHrContact': {
    reason: 'ADMIN, a member of the project, or the HR who covers it.',
    enforcedBy: 'ProjectScopedReadService.getHrContact',
  },
  'ProjectsController.rejectDraft': {
    reason: 'Only an invited approver with a live approval row can answer.',
    enforcedBy: 'ApprovalsService.assertRespondable',
  },
  'ProjectsController.rejectSeniorShareChange': {
    reason:
      'Only an invited approver can answer; a manager cannot reject a change to his own share.',
    enforcedBy: 'ProjectShareChangeService.rejectSeniorShareChange',
  },
  'ProjectsController.removeMember': {
    reason: 'ADMIN, HR or MANAGER only, then per-project scope.',
    enforcedBy: 'ProjectMembersService.removeMember',
  },
  'ProjectsController.update': {
    reason: 'Role and per-project write checks live in the service.',
    enforcedBy: 'ProjectsService.update',
  },
  'SeniorResumesController.confirm': {
    reason: 'ADMIN or HR, or a MANAGER with exclusive scope over the senior; else 403.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.editStaged': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.get': {
    reason:
      'Per-target read check: ADMIN/HR, a SENIOR reading their own resume, or a MANAGER whose read scope holds the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.getPdf': {
    reason:
      'Per-target read check: ADMIN/HR, a SENIOR reading their own resume, or a MANAGER whose read scope holds the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.getSource': {
    reason:
      'Per-target read check: ADMIN/HR, a SENIOR reading their own resume, or a MANAGER whose read scope holds the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.getStagedPdf': {
    reason:
      'Per-target read check: ADMIN/HR, a SENIOR reading their own resume, or a MANAGER whose read scope holds the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.ingestText': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.regenerateStaged': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.remove': {
    reason: 'MANAGER refused, then the per-target write check.',
    enforcedBy: 'SeniorResumesService.deleteResume',
  },
  'SeniorResumesController.submit': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.update': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.updateFacts': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.updateHeader': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.updateLayout': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.updateTemplate': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SeniorResumesController.uploadSource': {
    reason:
      'Per-target write check: ADMIN and HR, or a MANAGER with exclusive scope over the senior.',
    enforcedBy: 'SeniorResumesService.assertAccess',
  },
  'SignedContractsController.downloadPdf': {
    reason: 'ADMIN or the row owner; else 403',
    enforcedBy: 'SignedContractsService.findById',
  },
  'SignedContractsController.findMine': {
    reason: 'any signed-in role lists his own signed contracts (session id)',
    enforcedBy: 'SignedContractsService.findMine',
  },
  'SignedContractsController.findOne': {
    reason: 'ADMIN or the row owner; else 403',
    enforcedBy: 'SignedContractsService.findById',
  },
  'SignedContractsController.getMyContractStatus': {
    reason: 'any signed-in role reads his own contract status (session id)',
    enforcedBy: 'EmployeeContractsService.getMyStatus',
  },
  'SignedContractsController.sign': {
    reason:
      'any signed-in role signs only his own contract (session id); refused under impersonation',
    enforcedBy: 'SignedContractsService.sign',
  },
  'TeamsController.addMember': {
    reason: 'ADMIN, HR of the team, or the owning MANAGER.',
    enforcedBy: 'team-membership.loadWritableTeam',
  },
  'TeamsController.create': { reason: 'ADMIN or MANAGER only.', enforcedBy: 'TeamsService.create' },
  'TeamsController.findAll': {
    reason:
      'ADMIN sees all; every other role is filtered to its own teams, unknown roles get none.',
    enforcedBy: 'TeamsService.findAll',
  },
  'TeamsController.findOne': {
    reason: 'ADMIN, a member, the HR or the owning MANAGER of the team.',
    enforcedBy: 'team-access.assertAccess',
  },
  'TeamsController.removeMember': {
    reason: 'ADMIN, HR of the team, or the owning MANAGER.',
    enforcedBy: 'team-membership.loadWritableTeam',
  },
  'TeamsController.update': {
    reason: 'ADMIN, HR or MANAGER only, then team scope.',
    enforcedBy: 'TeamsService.update',
  },
  'TelemetryController.reportError': {
    reason:
      'Any signed-in user reports an error; the row is stamped with the caller from the session and the body is schema-parsed and rate-limited.',
    enforcedBy: 'TelemetryController.reportError',
  },
  'TelemetryController.reportEvents': {
    reason:
      'Any signed-in user reports events; rows are stamped with the caller from the session, schema-parsed and rate-limited.',
    enforcedBy: 'TelemetryController.reportEvents',
  },
  'TosController.accept': {
    reason:
      'any signed-in role accepts the ToS for himself (session id); refused under impersonation',
    enforcedBy: 'TosService.accept',
  },
  'TosController.current': {
    reason:
      'any signed-in role reads the active Terms of Service text (onboarding step, no user data)',
    enforcedBy: 'TosService.getCurrent',
  },
  'TransactionsController.attachReceipt': {
    reason: 'ADMIN on any row, the author on their own; MANAGER held to his scope.',
    enforcedBy: 'IncomeReceiptService.attachOrReplaceReceipt',
  },
  'TransactionsController.findAll': {
    reason:
      'ADMIN sees all; MANAGER is held to his read scope; every other role sees only rows it sends or receives.',
    enforcedBy: 'TransactionsService.findAll',
  },
  'TransactionsController.findOne': {
    reason: 'Visibility, manager read scope and per-row read access.',
    enforcedBy: 'transaction-read.loadTransactionForViewer',
  },
  'TransactionsController.updateSeniorIncome': {
    reason: 'Only the receiver edits their own rejected SENIOR_INCOME row.',
    enforcedBy: 'IncomeReceiptService.updateSeniorIncome',
  },
  'UserCredentialsController.list': {
    reason:
      "a user's credentials across projects: ADMIN, HR or MANAGER narrowed to projects in his scope; other roles and an empty scope 403",
    enforcedBy: 'CredentialsService.assertUserCredentialsAccess',
  },
  'UserCredentialsController.reveal': {
    reason:
      "a user's credentials across projects: ADMIN, HR or MANAGER narrowed to projects in his scope; other roles and an empty scope 403",
    enforcedBy: 'CredentialsService.assertUserCredentialsAccess',
  },
  'UserCredentialsController.update': {
    reason:
      "a user's credentials across projects: ADMIN, HR or MANAGER narrowed to projects in his scope; other roles and an empty scope 403",
    enforcedBy: 'CredentialsService.assertUserCredentialsAccess',
  },
  'UsersController.approveSeniorShareChange': {
    reason: 'Only an invited approver with a live approval row can answer.',
    enforcedBy: 'ApprovalsService.assertRespondable',
  },
  'UsersController.cancelSeniorShareChange': {
    reason: 'ADMIN, or a MANAGER who may write this user.',
    enforcedBy: 'SeniorShareChangeService.cancelSeniorShareChange',
  },
  'UsersController.findAll': {
    reason: 'ADMIN, HR or MANAGER only; MANAGER narrowed to his own users.',
    enforcedBy: 'UsersController.findAll',
  },
  'UsersController.getMe': {
    reason: 'Self only: the profile of the session user.',
    enforcedBy: 'UsersController.getMe',
  },
  'UsersController.getProfile': {
    reason: 'Any role; 403 when the per-target view permissions grant the viewer no tab.',
    enforcedBy: 'UserProfileService.buildProfileView',
  },
  'UsersController.getSalaryMeta': {
    reason: 'Self only: salary meta of the session user.',
    enforcedBy: 'UsersController.getSalaryMeta',
  },
  'UsersController.getUserTeam': {
    reason: 'Per-target view permissions must include the team tab.',
    enforcedBy: 'UsersAccessService.getViewPermissions',
  },
  'UsersController.rejectSeniorShareChange': {
    reason: 'Only an invited approver with a live approval row can answer.',
    enforcedBy: 'ApprovalsService.assertRespondable',
  },
  'UsersController.rejoinTeam': {
    reason: 'SENIOR only, on their own account.',
    enforcedBy: 'UsersController.rejoinTeam',
  },
  'UsersController.updateMe': {
    reason: 'Self only: writes the session user.',
    enforcedBy: 'UsersController.updateMe',
  },
  'UsersController.updateMeRequisites': {
    reason: 'Self only; SENIOR and ADMIN limited to USDT requisites.',
    enforcedBy: 'UsersController.updateMeRequisites',
  },
  'VacanciesController.getResumePreviewUrl': {
    reason: 'Vacancy staff only; a MANAGER only on his own vacancy.',
    enforcedBy: 'ApplicationsService.getResumePreviewUrl',
  },
  // auth: the caller's own session
  // contract template text for the onboarding wizard
  // documents: owner, ADMIN, or a role-specific scope; anything else is a 404
  // DROP self finance: the service refuses every role but DROP, scoped to the caller
  // employee contracts read: `@Roles()` overrides the class list on purpose
  // finance balances
  // invoices: every role reads its own; the service narrows the rest
  // legends
  // notifications: keyed by the caller's id
  // onboarding and own contracts: every id comes from the session, never the client
  // project credentials: ADMIN, the MANAGER of a live project, a JUNIOR active member, an HR covering it; else 403
}

const handlers = collectHandlers(AppModule)
const rolesOf = (h: (typeof handlers)[number]) => metadataOf<string[]>(ROLES_KEY, h) ?? []
const isPublic = (h: (typeof handlers)[number]) => metadataOf<boolean>(IS_PUBLIC_KEY, h) === true
const hasRolesGuard = (h: (typeof handlers)[number]) => guardsOf(h).includes(RolesGuard)

const roleGated = handlers.filter((h) => rolesOf(h).length > 0 && hasRolesGuard(h))
const publicOnes = handlers.filter((h) => isPublic(h))
const excepted = handlers.filter((h) => h.key in ACCESS_EXCEPTIONS)

describe('endpoint access decisions (audit §D1, §D2)', () => {
  it(`reads a non-empty handler set from the AppModule graph (handlers=${handlers.length} role-gated=${roleGated.length} public=${publicOnes.length} exceptions=${excepted.length})`, () => {
    // A broken walk would make every assertion below vacuous. The counts are in the title.
    expect(handlers.length).toBeGreaterThan(250)
    expect(roleGated.length).toBeGreaterThan(0)
  })

  it('every handler has @Roles, @Public, or an ACCESS_EXCEPTIONS entry', () => {
    const missing = handlers
      .filter((h) => rolesOf(h).length === 0 && !isPublic(h) && !(h.key in ACCESS_EXCEPTIONS))
      .map(
        (h) =>
          `${h.key}: add @Roles(...) with @UseGuards(RolesGuard), or @Public(), or an entry ` +
          `'${h.key}': { reason: '<who may call it and why>', enforcedBy: '<Service.method>' } ` +
          `in ${EXCEPTIONS_FILE}`,
      )
    expect(missing).toEqual([])
  })

  it('every @Roles set is enforced: RolesGuard is bound on the handler or its class', () => {
    const unbound = handlers
      .filter((h) => rolesOf(h).length > 0 && !hasRolesGuard(h))
      .map((h) => `${h.key}: add @UseGuards(RolesGuard) — @Roles alone is a no-op`)
    expect(unbound).toEqual([])
  })

  it('no handler is both @Public and @Roles (a public route has no session to check)', () => {
    expect(handlers.filter((h) => isPublic(h) && rolesOf(h).length > 0).map((h) => h.key)).toEqual(
      [],
    )
  })

  it('every ACCESS_EXCEPTIONS entry names a live handler that has no decorator decision', () => {
    const live = new Map(handlers.map((h) => [h.key, h]))
    const stale = Object.keys(ACCESS_EXCEPTIONS).flatMap((key) => {
      const h = live.get(key)
      if (!h) return [`${key}: no such handler any more — remove it from ${EXCEPTIONS_FILE}`]
      if (rolesOf(h).length > 0 || isPublic(h))
        return [`${key}: now has @Roles or @Public — remove it from ${EXCEPTIONS_FILE}`]
      return []
    })
    expect(stale).toEqual([])
  })

  it('every enforced @Roles list matches the reviewed pin', () => {
    const live = roleLists(handlers, RolesGuard)
    if (process.env['UPDATE_ENDPOINT_ROLES_PIN'] === '1') writeRolesPin(live)
    const pin = readRolesPin()
    const drift = [...new Set([...Object.keys(live), ...Object.keys(pin)])]
      .sort()
      .filter((key) => live[key] !== pin[key])
      .map(
        (key) => `${key}: code has [${live[key] ?? 'no @Roles'}], pin has [${pin[key] ?? 'none'}]`,
      )
    expect(
      drift,
      `role lists drifted from ${ROLES_PIN_FILE}; if the change is intended, rerun with ` +
        'UPDATE_ENDPOINT_ROLES_PIN=1 and commit the pin diff for review',
    ).toEqual([])
    expect(Object.keys(pin)).toHaveLength(roleGated.length)
  })
})
