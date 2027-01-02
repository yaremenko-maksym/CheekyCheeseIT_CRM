/**
 * Audit hardening §D (D1, D2): every HTTP handler reachable from `AppModule` carries an access
 * decision. `RolesGuard` lets a request through when a handler has no `@Roles` metadata, so a
 * handler without a decision passes the guard layer for every signed-in role and only its own code
 * can still refuse. Each handler must be exactly one of:
 *  - role-gated: an effective non-empty `@Roles` AND `RolesGuard` bound on the handler or its class
 *    (`@Roles` alone is a no-op: `RolesGuard` is not an `APP_GUARD`);
 *  - public: `@Public()` (no session; a token guard may gate it instead), listed in
 *    `PUBLIC_HANDLERS` below with a reason;
 *  - an entry in `ACCESS_EXCEPTIONS` below naming the function that enforces access, which must
 *    exist.
 * The role lists themselves are proven over HTTP by `endpoint-roles.matrix.rbac.integration.spec.ts`.
 */
import 'reflect-metadata'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RolesGuard } from './common/guards/roles.guard'
import { ROLES_KEY } from './common/decorators/roles.decorator'
import { IS_PUBLIC_KEY } from './auth/public.decorator'
import {
  ROLES_PIN_FILE,
  ROLES_PIN_UPDATE_COMMAND,
  collectControllers,
  collectHandlers,
  collectProviderClasses,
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
import { SeniorShareChangeService } from './users/senior-share-change.service'
import { UserProfileService } from './users/user-profile.service'

const EXCEPTIONS_FILE = 'ACCESS_EXCEPTIONS in apps/api/src/endpoint-access.decisions.unit.spec.ts'
const PUBLIC_FILE = 'PUBLIC_HANDLERS in apps/api/src/endpoint-access.decisions.unit.spec.ts'

/**
 * Every `@Public()` handler, reviewed: a new one fails the spec until it is added here. `@Public`
 * is only for a route that has no session; what gates it instead goes in the reason.
 */
const PUBLIC_HANDLERS: Readonly<Record<string, string>> = {
  'AuthController.initiateGoogleAuth': 'sign-in entry: redirects to Google, no session yet',
  'AuthController.startInviteAccept': 'sign-in entry for an invite link, no session yet',
  'AuthController.googleCallback': 'OAuth callback: Google state and code checked, no session yet',
  'AuthController.googleOneTap':
    'sign-in with a Google ID token, verified before a session is made',
  'AuthController.logout':
    'clears the session cookie; must work with an expired or missing session',
  'AuthController.devLogin': 'development sign-in; refuses in production (401)',
  'ContactController.submit': 'public landing contact form; throttled',
  'ContractsVerifyController.verify':
    'QR check printed on a signed contract: anyone holding it may verify it',
  'CspReportsController.report': 'browser CSP violation reports carry no session',
  'HealthController.check': 'liveness probe',
  'HealthController.ready': 'readiness probe',
  'RecordingMediaController.create':
    'recorder extension API: RecordingMediaAuthenticationGuard checks the bearer token',
  'RecordingMediaController.status':
    'recorder extension API: RecordingMediaAuthenticationGuard checks the bearer token',
  'RecordingMediaController.part':
    'recorder extension API: RecordingMediaAuthenticationGuard checks the bearer token',
  'RecordingMediaController.complete':
    'recorder extension API: RecordingMediaAuthenticationGuard checks the bearer token',
  'RecordingMediaController.playback':
    'recorder extension API: RecordingMediaAuthenticationGuard checks the bearer token',
  'MeetingRecorderWebhookController.receiveWebhook':
    "provider webhook: the handler verifies the signature with the connection's secret (401 otherwise)",
  'InvoicesVerifyController.verify':
    'QR check printed on an invoice: anyone holding it may verify it',
  'TelemetryDigestController.getDigest': 'ops digest: TelemetryDigestTokenGuard checks the token',
  'PublicVacanciesController.listPublic': 'published vacancies on the public landing',
  'PublicVacanciesController.getPublicBySlug': 'one published vacancy on the public landing',
  'PublicVacanciesController.apply': 'candidate application from the public landing; throttled',
}

/**
 * `reason` says who may call the handler and what they get. `enforcedBy` is the function whose body
 * makes that decision: `Class.method` on a class in the AppModule graph, or `file.function` for a
 * module-level function, `file` being the source basename without `.ts` (`team-access.util`).
 * `provenBy` is a spec under `apps/api/src` that already proves the refusal; it is required when
 * `enforcedBy` is the handler itself, since then no other function backs the reason.
 * `openToAnySignedIn` marks a handler that refuses no signed-in caller by design: it serves public
 * data, or only the caller's own rows keyed by the session id, with no role or identity branch.
 */
type AccessException =
  | { reason: string; enforcedBy: `${string}.${string}`; provenBy?: string }
  | { reason: string; openToAnySignedIn: true }

const CREDENTIALS_REASON =
  'project credentials: ADMIN, the MANAGER of the live project, a JUNIOR active member, an HR whose scope covers it; else 403 (404 for a missing project, or for a non-ACTIVE one unless ADMIN or the MANAGER whose live project it is)'

const ACCESS_EXCEPTIONS: Readonly<Record<string, AccessException>> = {
  'AuthController.me': {
    reason: 'any signed-in role reads its own session row (session id)',
    openToAnySignedIn: true,
  },
  'AuthController.stopImpersonating': {
    reason:
      'only a session whose signed JWT carries impersonatorId (400 otherwise), and only back to an origin that is still an ADMIN (401 otherwise)',
    enforcedBy: 'AuthController.stopImpersonating',
    provenBy: 'endpoint-access.handler-refusals.unit.spec.ts',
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
    reason:
      'ADMIN any role, every other caller only the template of his own role (403 otherwise); an unknown role 400',
    enforcedBy: 'ContractTemplatesController.current',
    provenBy: 'endpoint-access.handler-refusals.unit.spec.ts',
  },
  'CredentialsController.create': {
    reason: CREDENTIALS_REASON,
    enforcedBy: 'CredentialsService.assertAccess',
    provenBy: 'credentials/credentials.rbac.integration.spec.ts',
  },
  'CredentialsController.list': {
    reason: CREDENTIALS_REASON,
    enforcedBy: 'CredentialsService.assertAccess',
    provenBy: 'credentials/credentials.rbac.integration.spec.ts',
  },
  'CredentialsController.remove': {
    reason: CREDENTIALS_REASON,
    enforcedBy: 'CredentialsService.assertAccess',
    provenBy: 'credentials/credentials.rbac.integration.spec.ts',
  },
  'CredentialsController.reveal': {
    reason: CREDENTIALS_REASON,
    enforcedBy: 'CredentialsService.assertAccess',
    provenBy: 'credentials/credentials.rbac.integration.spec.ts',
  },
  'CredentialsController.update': {
    reason: CREDENTIALS_REASON,
    enforcedBy: 'CredentialsService.assertAccess',
    provenBy: 'credentials/credentials.rbac.integration.spec.ts',
  },
  'DocumentsController.download': {
    reason:
      "ADMIN, the owner, a teammate SENIOR/HR for RESUME/SCAN, an HR for their seniors' CONTRACT, HR/SENIOR for LOGO, a MANAGER in their document scope, or a former partner reading by id the RECEIPT of a live pre-cutoff transaction (formerPartnerReadsReceipt); else 404",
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
      'assertCanUpload decides by role, category and owner; a MANAGER goes through assertManagerMayUpload instead (owner, transaction or project in their scope); else 403',
    enforcedBy: 'DocumentsService.upload',
  },
  'EmployeeContractsController.get': {
    reason:
      'ADMIN, the contract owner, or a MANAGER who reads that user; else 403. The handler-level empty @Roles() overrides the class role list on purpose',
    enforcedBy: 'manager-contract-access.assertMayReadUserContract',
    provenBy: 'contracts/manager-contract-access.spec.ts',
  },
  'EmployeeContractsController.getPdf': {
    reason:
      'ADMIN, the contract owner, or a MANAGER who reads that user (never the signed snapshot); else 403. The handler-level empty @Roles() overrides the class role list on purpose',
    enforcedBy: 'manager-contract-access.assertMayReadUserContract',
    provenBy: 'contracts/manager-contract-access.spec.ts',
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
    openToAnySignedIn: true,
  },
  'InvoicesController.detail': {
    reason: 'ADMIN, the counterparty, or a MANAGER for a row in his scope; else 403',
    enforcedBy: 'invoice-view-access.util.assertCanViewInvoice',
  },
  'InvoicesController.list': {
    reason:
      'ADMIN all; a MANAGER his counterparty rows plus his snapshot scope; every other role only invoices where he is the counterparty',
    enforcedBy: 'InvoiceQueryService.listInvoices',
  },
  'InvoicesController.sign': {
    reason:
      'only the counterparty of the transaction (INVOICE_NOT_COUNTERPARTY 403 otherwise); refused under impersonation',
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
    reason:
      "any signed-in role, keyed by the caller session id; another user's row answers 404 NOTIFICATION_NOT_FOUND",
    enforcedBy: 'NotificationsService.delete',
    provenBy: 'notifications/notifications.service.spec.ts',
  },
  'NotificationsController.getPreferences': {
    reason: 'any signed-in role, keyed by the caller session id',
    openToAnySignedIn: true,
  },
  'NotificationsController.list': {
    reason: 'any signed-in role, keyed by the caller session id',
    openToAnySignedIn: true,
  },
  'NotificationsController.markAllRead': {
    reason: 'any signed-in role, keyed by the caller session id',
    openToAnySignedIn: true,
  },
  'NotificationsController.markRead': {
    reason:
      "any signed-in role, keyed by the caller session id; another user's row answers 404 NOTIFICATION_NOT_FOUND",
    enforcedBy: 'NotificationsService.markRead',
    provenBy: 'notifications/notifications.service.spec.ts',
  },
  'NotificationsController.updatePreferences': {
    reason: 'any signed-in role, keyed by the caller session id; refused under impersonation',
    enforcedBy: 'NotificationsController.updatePreferences',
    provenBy: 'notifications/notifications.controller.spec.ts',
  },
  'OnboardingContractController.getForSigning': {
    reason: 'any signed-in role reads only his own READY_TO_SIGN contract (session id)',
    openToAnySignedIn: true,
  },
  'OnboardingContractController.getOwnPdf': {
    reason: 'any signed-in role renders only his own READY_TO_SIGN contract (session id)',
    openToAnySignedIn: true,
  },
  'OnboardingController.status': {
    reason: 'any signed-in role reads his own onboarding status (session id and role)',
    openToAnySignedIn: true,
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
    reason:
      'ADMIN and SENIOR only (403 otherwise, BalanceService.assertCanListPendingObligations); a SENIOR is pinned to their own creditor id whatever the query says',
    enforcedBy: 'PendingObligationsController.list',
    provenBy: 'finance/pending-obligations.spec.ts',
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
    reason:
      'Only an invited approver with a live approval row can answer; the decision is bound to the session user; refused under impersonation.',
    enforcedBy: 'ProjectDraftService.approveDraft',
  },
  'ProjectsController.approveSeniorShareChange': {
    reason:
      'Only an invited approver can answer; a manager cannot approve a change to his own share; refused under impersonation.',
    enforcedBy: 'ProjectShareChangeService.approveSeniorShareChange',
  },
  'ProjectsController.cancelSeniorShareChange': {
    reason: 'ADMIN, or a MANAGER on his own project.',
    enforcedBy: 'ProjectShareChangeService.cancelSeniorShareChange',
  },
  'ProjectsController.create': {
    reason:
      "ADMIN, HR or MANAGER only (403 otherwise); finance fields by role; an HR held to his teams' seniors; a MANAGER's staffing checked.",
    enforcedBy: 'ProjectsService.create',
  },
  'ProjectsController.findAll': {
    reason:
      'ADMIN sees all; a MANAGER the projects they manage; HR their scope; SENIOR, JUNIOR and DROP their own; any other role none. Callers other than ADMIN and MANAGER see only ACTIVE projects or ones they are invited to approve.',
    enforcedBy: 'ProjectsService.findAll',
  },
  'ProjectsController.findDropOwnProjects': {
    reason: 'DROP only; other roles get DROP_PROJECT_ACCESS_DENIED.',
    enforcedBy: 'ProjectScopedReadService.findDropOwnProjects',
  },
  'ProjectsController.findOne': {
    reason:
      "ADMIN, the project's SENIOR or DROP, its MANAGER, an HR covering it, or a JUNIOR member; else 403. A non-ACTIVE project is visible only to ADMIN, its MANAGER or an invited approver; else 404.",
    enforcedBy: 'ProjectAccessService.assertAccess',
  },
  'ProjectsController.getHrContact': {
    reason:
      'ADMIN, a JUNIOR active member, or an HR covering the project; else 403 NO_HR_CONTACT_ACCESS.',
    enforcedBy: 'ProjectScopedReadService.getHrContact',
  },
  'ProjectsController.rejectDraft': {
    reason:
      'Only an invited approver with a live approval row can answer; the decision is bound to the session user; refused under impersonation.',
    enforcedBy: 'ProjectDraftService.rejectDraft',
  },
  'ProjectsController.rejectSeniorShareChange': {
    reason:
      'Only an invited approver can answer; a manager cannot reject a change to his own share; refused under impersonation.',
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
    openToAnySignedIn: true,
  },
  'SignedContractsController.findOne': {
    reason: 'ADMIN or the row owner; else 403',
    enforcedBy: 'SignedContractsService.findById',
  },
  'SignedContractsController.getMyContractStatus': {
    reason: 'any signed-in role reads his own contract status (session id)',
    openToAnySignedIn: true,
  },
  'SignedContractsController.sign': {
    reason:
      'any signed-in role signs only his own contract (session id); refused under impersonation',
    enforcedBy: 'SignedContractsService.sign',
  },
  'TeamsController.addMember': {
    reason: 'ADMIN, HR of the team, or the owning MANAGER.',
    enforcedBy: 'team-membership.util.loadWritableTeam',
  },
  'TeamsController.create': { reason: 'ADMIN or MANAGER only.', enforcedBy: 'TeamsService.create' },
  'TeamsController.findAll': {
    reason:
      'ADMIN sees all; a MANAGER the teams they own; every other role the teams it is a current member of, plus, for a JUNIOR, the teams of the seniors whose projects it works on; unknown roles get none.',
    enforcedBy: 'TeamsService.findAll',
  },
  'TeamsController.findOne': {
    reason:
      "ADMIN, the owning MANAGER, a current member (SENIOR, JUNIOR, HR or DROP), or a JUNIOR on a project of the team's current senior; else 403.",
    enforcedBy: 'team-access.util.assertAccess',
  },
  'TeamsController.removeMember': {
    reason: 'ADMIN, HR of the team, or the owning MANAGER.',
    enforcedBy: 'team-membership.util.loadWritableTeam',
  },
  'TeamsController.update': {
    reason: 'ADMIN, HR or MANAGER only, then team scope.',
    enforcedBy: 'TeamsService.update',
  },
  'TelemetryController.reportError': {
    reason:
      'Any signed-in user reports an error; the row is stamped with the caller from the session and the body is schema-parsed and rate-limited.',
    openToAnySignedIn: true,
  },
  'TelemetryController.reportEvents': {
    reason:
      'Any signed-in user reports events; rows carry a salted hash of the caller id and the role, are schema-parsed and rate-limited, and a failed write is swallowed.',
    openToAnySignedIn: true,
  },
  'TosController.accept': {
    reason:
      'any signed-in role accepts the ToS for himself (session id); refused under impersonation',
    enforcedBy: 'TosService.accept',
  },
  'TosController.current': {
    reason:
      'any signed-in role reads the active Terms of Service text (onboarding step, no user data)',
    openToAnySignedIn: true,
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
    enforcedBy: 'transaction-read.util.loadTransactionForViewer',
    provenBy: 'finance/transaction-read.util.spec.ts',
  },
  'TransactionsController.updateSeniorIncome': {
    reason: 'Only the receiver edits their own rejected SENIOR_INCOME row.',
    enforcedBy: 'IncomeReceiptService.updateSeniorIncome',
  },
  'UserCredentialsController.list': {
    reason:
      "a user's credentials across projects: ADMIN, HR or MANAGER narrowed to projects in his scope; other roles and an empty scope 403",
    enforcedBy: 'CredentialsService.assertUserCredentialsAccess',
    provenBy: 'credentials/user-credentials.rbac.integration.spec.ts',
  },
  'UserCredentialsController.reveal': {
    reason:
      "a user's credentials across projects: ADMIN, HR or MANAGER narrowed to projects in his scope; other roles and an empty scope 403",
    enforcedBy: 'CredentialsService.assertUserCredentialsAccess',
    provenBy: 'credentials/user-credentials.rbac.integration.spec.ts',
  },
  'UserCredentialsController.update': {
    reason:
      "a user's credentials across projects: ADMIN, HR or MANAGER narrowed to projects in his scope; other roles and an empty scope 403",
    enforcedBy: 'CredentialsService.assertUserCredentialsAccess',
    provenBy: 'credentials/user-credentials.rbac.integration.spec.ts',
  },
  'UsersController.approveSeniorShareChange': {
    reason:
      'Only an invited approver with a live approval row can answer; the decision is bound to the session user; refused under impersonation.',
    enforcedBy: 'SeniorShareChangeService.approveSeniorShareChange',
  },
  'UsersController.cancelSeniorShareChange': {
    reason: 'ADMIN, or a MANAGER who may write this user.',
    enforcedBy: 'SeniorShareChangeService.cancelSeniorShareChange',
  },
  'UsersController.findAll': {
    reason: 'ADMIN, HR or MANAGER only (403 otherwise); MANAGER narrowed to his own users.',
    enforcedBy: 'UsersController.findAll',
    provenBy: 'users/users-list-rbac.spec.ts',
  },
  'UsersController.getMe': {
    reason: 'Self only: the profile of the session user.',
    openToAnySignedIn: true,
  },
  'UsersController.getProfile': {
    reason: 'Any role; 403 when the per-target view permissions grant the viewer no tab.',
    enforcedBy: 'UserProfileService.buildProfileView',
  },
  'UsersController.getSalaryMeta': {
    reason: 'Self only: salary meta of the session user.',
    openToAnySignedIn: true,
  },
  'UsersController.getUserTeam': {
    reason:
      "403 unless the viewer and the target exist and the viewer's view permissions on the target (UsersAccessService.getViewPermissions) include the team tab",
    enforcedBy: 'UsersController.getUserTeam',
    provenBy: 'users/users.controller.spec.ts',
  },
  'UsersController.rejectSeniorShareChange': {
    reason:
      'Only an invited approver with a live approval row can answer; the decision is bound to the session user; refused under impersonation.',
    enforcedBy: 'SeniorShareChangeService.rejectSeniorShareChange',
  },
  'UsersController.rejoinTeam': {
    reason: 'SENIOR only (403 otherwise), on their own account.',
    enforcedBy: 'UsersController.rejoinTeam',
    provenBy: 'endpoint-access.handler-refusals.unit.spec.ts',
  },
  'UsersController.updateMe': {
    reason:
      'Self only: writes the session user; technical roles only for a SENIOR (400 otherwise).',
    enforcedBy: 'UsersService.updateProfile',
  },
  'UsersController.updateMeRequisites': {
    reason: 'Self only; SENIOR and ADMIN limited to USDT requisites (403 otherwise).',
    enforcedBy: 'UsersController.updateMeRequisites',
    provenBy: 'endpoint-access.handler-refusals.unit.spec.ts',
  },
  'VacanciesController.getResumePreviewUrl': {
    reason: 'Vacancy staff only; a MANAGER only on his own vacancy.',
    enforcedBy: 'ApplicationsService.getResumePreviewUrl',
  },
}

const ENFORCED = Object.entries(ACCESS_EXCEPTIONS).flatMap(([key, e]) =>
  'enforcedBy' in e ? [[key, e] as const] : [],
)

const handlers = collectHandlers(AppModule)
type H = (typeof handlers)[number]
const rolesOf = (h: H) => metadataOf<string[]>(ROLES_KEY, h) ?? []
const isPublic = (h: H) => metadataOf<boolean>(IS_PUBLIC_KEY, h) === true
const hasRolesGuard = (h: H) => guardsOf(h).includes(RolesGuard)

const roleGated = handlers.filter((h) => rolesOf(h).length > 0 && hasRolesGuard(h))

// `UsersService` builds these with `new`, so they are not in the DI graph; their methods still decide.
const BUILT_BY_HAND = [SeniorShareChangeService, UserProfileService]
const liveClasses = new Map(
  [...collectControllers(AppModule), ...collectProviderClasses(AppModule), ...BUILT_BY_HAND].map(
    (c) => [c.name, c],
  ),
)
const sourceFiles = (readdirSync(__dirname, { recursive: true }) as string[]).filter(
  (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.includes('__test-helpers__'),
)

/** Why `enforcedBy` does not resolve, or `null` when it names a real function. Fails closed. */
function unresolved(enforcedBy: string): string | null {
  const dot = enforcedBy.lastIndexOf('.')
  const owner = enforcedBy.slice(0, dot)
  const fn = enforcedBy.slice(dot + 1)
  if (!/^[A-Za-z_$][\w$]*$/.test(fn) || fn === 'constructor')
    return `'${fn}' is not a function name`
  if (/^[A-Z][A-Za-z0-9]*$/.test(owner)) {
    const ctor = liveClasses.get(owner)
    if (!ctor) return `no controller or provider class ${owner} in the AppModule graph`
    const own = Object.getOwnPropertyDescriptor(ctor.prototype, fn)
    return typeof own?.value === 'function' ? null : `${owner} has no method ${fn} of its own`
  }
  const files = sourceFiles.filter((f) => basename(f) === `${owner}.ts`)
  if (files.length !== 1)
    return `${files.length} files named ${owner}.ts under apps/api/src, exactly one is needed`
  const source = readFileSync(join(__dirname, files[0]!), 'utf8')
  return new RegExp(`^(export )?(async )?function ${fn}\\b`, 'm').test(source)
    ? null
    : `${files[0]} declares no module-level function ${fn}`
}

describe('endpoint access decisions (audit §D1, §D2)', () => {
  it('reads a non-empty handler set from the AppModule graph', () => {
    // A broken walk would make every assertion below vacuous.
    expect(handlers.length, 'handlers walked from AppModule').toBeGreaterThan(250)
    expect(roleGated.length, 'role-gated handlers').toBeGreaterThan(0)
  })

  it('every handler has @Roles, @Public, or an ACCESS_EXCEPTIONS entry', () => {
    const missing = handlers
      .filter((h) => rolesOf(h).length === 0 && !isPublic(h) && !(h.key in ACCESS_EXCEPTIONS))
      .map(
        (h) =>
          `${h.key}: add @Roles(...) with @UseGuards(RolesGuard), or an entry ` +
          `'${h.key}': { reason: '<who may call it and why>', enforcedBy: '<Class.method>' } ` +
          `in ${EXCEPTIONS_FILE}. @Public() is only for a route that has no session.`,
      )
    expect(missing, 'handlers with no access decision').toEqual([])
  })

  it('every @Roles set is enforced: RolesGuard is bound on the handler or its class', () => {
    const unbound = handlers
      .filter((h) => rolesOf(h).length > 0 && !hasRolesGuard(h))
      .map((h) => `${h.key}: add @UseGuards(RolesGuard) — @Roles alone is a no-op`)
    expect(unbound, 'handlers whose @Roles nothing enforces').toEqual([])
  })

  it('no handler is both @Public and @Roles (a public route has no session to check)', () => {
    expect(
      handlers.filter((h) => isPublic(h) && rolesOf(h).length > 0).map((h) => h.key),
      'handlers that are both @Public and @Roles',
    ).toEqual([])
  })

  it('the @Public handlers are exactly the reviewed PUBLIC_HANDLERS', () => {
    const live = handlers.filter(isPublic).map((h) => h.key)
    const unreviewed = live
      .filter((key) => !(key in PUBLIC_HANDLERS))
      .map(
        (key) =>
          `${key}: new @Public() handler — review it and add it with a reason to ${PUBLIC_FILE}`,
      )
    const stale = Object.keys(PUBLIC_HANDLERS)
      .filter((key) => !live.includes(key))
      .map((key) => `${key}: no longer a @Public() handler — remove it from ${PUBLIC_FILE}`)
    expect([...unreviewed, ...stale], 'drift between @Public() and PUBLIC_HANDLERS').toEqual([])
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
    expect(stale, 'stale ACCESS_EXCEPTIONS entries').toEqual([])
  })

  it('every enforcedBy names a function that exists', () => {
    const broken = ENFORCED.flatMap(([key, e]) => {
      const why = unresolved(e.enforcedBy)
      return why ? [`${key}: enforcedBy '${e.enforcedBy}' — ${why}`] : []
    })
    expect(broken, `enforcedBy values in ${EXCEPTIONS_FILE} that resolve to nothing`).toEqual([])
  })

  it('every provenBy points at a spec file that exists', () => {
    const missing = ENFORCED.filter(([, e]) => e.provenBy !== undefined)
      .filter(
        ([, e]) => !/\.spec\.ts$/.test(e.provenBy!) || !existsSync(join(__dirname, e.provenBy!)),
      )
      .map(([key, e]) => `${key}: provenBy '${e.provenBy}' is not a spec under apps/api/src`)
    expect(missing, `provenBy values in ${EXCEPTIONS_FILE}`).toEqual([])
  })

  it('an entry that names its own handler as enforcedBy also names a provenBy spec', () => {
    const unproven = ENFORCED.filter(([key, e]) => e.enforcedBy === key && !e.provenBy).map(
      ([key]) => `${key}: enforcedBy is the handler itself; add provenBy or openToAnySignedIn`,
    )
    expect(unproven, `self-named entries in ${EXCEPTIONS_FILE} without a proof`).toEqual([])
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
      `role lists drifted from ${ROLES_PIN_FILE}; if the change is intended, run ` +
        `\`${ROLES_PIN_UPDATE_COMMAND}\` and commit the pin diff for review`,
    ).toEqual([])
    expect(Object.keys(pin), 'pinned handlers vs role-gated handlers').toHaveLength(
      roleGated.length,
    )
  })
})
