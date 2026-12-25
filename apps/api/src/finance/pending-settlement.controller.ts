/**
 * Pending senior settlement endpoints.
 *
 * task-drop-company-debt-and-invoices:
 *
 *   GET  /api/pending-settlements/senior            — list pending senior
 *                                                     IOUs visible to the caller.
 *   GET  /api/pending-settlements/admin           — pending admin obligations
 *                                                     (former company obligations;
 *                                                     ADMIN only).
 *   POST /api/pending-settlements/by-source-transaction/:sourceTransactionId/settle-admin
 *                                                   — close an admin obligation by
 *                                                     its source (SENIOR_PENDING_PAYOUT)
 *                                                     transaction id; body {}.
 *                                                     Used by the finance-page
 *                                                     transactions list «Выплатить»
 *                                                     button (task-senior-settle-in-tx-row).
 *
 * Removed in this refactor: `GET /api/pending-settlements/drop` and
 * `POST /api/pending-settlements/:id/settle-drop`. The DROP role no longer
 * holds debts to seniors — the senior share is owed by the admin (formerly
 * the company) and closed by ADMIN only.
 *
 * task-receipts-backend (review round 1, MED-1): the legacy 2-segment
 * `POST /api/pending-settlements/:id/settle-company` (obligation-id) route was
 * REMOVED. It ignored its request body entirely (`@Body() _body: unknown`),
 * so it settled a COMPANY debt with NO funding selection and NO mandatory
 * receipt — a privileged (ADMIN-only) bypass of the mandatory-
 * receipt invariant this feature introduces everywhere else. Verified dead
 * from the product surface: `apps/web` has ZERO callers of this route (only
 * the 3-segment by-source-transaction variant below is wired to the finance
 * page). The underlying `PendingSettlementService.settleByAdmin` method is
 * UNCHANGED and still used internally by `settleByAdminSourceTransaction`
 * plus every existing unit/integration spec (all of which call the service
 * method directly, never this HTTP route — grep confirmed apps/api has no
 * supertest-style HTTP-level spec for it). KNOWN FOLLOW-UP: apps/e2e/tests/
 * pending-settlement.spec.ts (`ADMIN settles COMPANY debt …` test) and
 * apps/e2e/tests/rbac-matrix-smoke.spec.ts (the `:id/settle-company` RBAC
 * block) call this route directly via raw HTTP and will 404 until AutoTest
 * removes/updates them in the next commit on this branch (frontend/e2e are
 * already sequenced as follow-up commits per the task's own plan).
 */
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common'
import {
  managerSettleSeniorPayoutSchema,
  settleBySourceTransactionParamSchema,
  settleSeniorPayoutSchema,
} from '@crm/shared'
import type { SessionUser } from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { PendingSettlementService } from './pending-settlement.service'

// Auth enforced by global JwtAuthGuard (see AppModule APP_GUARD). RBAC, however,
// is NOT global — RolesGuard must be attached explicitly per controller, else
// the @Roles metadata is inert. Audit 2026-06-27 (MED/LOW): the read endpoints
// (listSenior/listAdmin) and the obligation-id settle endpoint previously had
// NO controller-level guard, so @Roles never ran and these money-adjacent routes
// relied SOLELY on the service-side check. Attaching @UseGuards(RolesGuard) at
// the class level enforces every @Roles-decorated method below at the guard
// layer (403 BEFORE the handler), in ADDITION to the service-side checks which
// are KEPT as defense-in-depth (never replaced).
@Controller('pending-settlements')
@UseGuards(RolesGuard)
export class PendingSettlementController {
  // Explicit @Inject so the REAL controller can be instantiated by Nest's DI in
  // the vitest/esbuild env (which omits `design:paramtypes`) — required by the
  // finance-controller-guards RBAC integration spec. Mirrors TransactionsController
  // / PayoutRequestsController.
  constructor(@Inject(PendingSettlementService) private readonly svc: PendingSettlementService) {}

  // Senior IOU list: SENIOR (own) + ADMIN (all). Matches
  // PendingSettlementService.listSeniorObligations.
  @Get('senior')
  @Roles('ADMIN', 'SENIOR')
  listSenior(@CurrentUser() user: SessionUser) {
    return this.svc.listSeniorObligations(user)
  }

  // Pending admin obligations (former company obligations): ADMIN only.
  // Matches listAdminObligations.
  @Get('admin')
  @Roles('ADMIN')
  listAdmin(@CurrentUser() user: SessionUser) {
    return this.svc.listAdminObligations(user)
  }

  // task-senior-settle-in-tx-row / task-senior-settle-owner: settle from the
  // finance-page transactions list, where the row carries the
  // SENIOR_PENDING_PAYOUT transaction id (not the obligation id). 3-segment path
  // → no overlap with the removed 2-segment `:id/settle-company` route.
  //
  // The body mirrors the SALARY pay flow: since the company account was removed
  // (S2) the only funding source is ADMIN_PERSONAL; the ADMIN selects the paying
  // admin and the currency. RBAC is
  // enforced HERE (RolesGuard — @Roles is inert without it since RolesGuard is
  // NOT a global APP_GUARD) AND re-checked in the service (defense in depth); the
  // money gate / idempotency live in the service.
  // RolesGuard is now attached at the class level — the method-level
  // @UseGuards(RolesGuard) is redundant and was removed (the class guard already
  // enforces this @Roles). Audit 2026-06-27.
  @Post('by-source-transaction/:sourceTransactionId/settle-admin')
  // PR 7b: a MANAGER settles an IOU of his own snapshot from his own pocket (service-scoped).
  @Roles('ADMIN', 'MANAGER')
  settleAdminBySourceTransaction(
    @Param('sourceTransactionId', ParseUUIDPipe) sourceTransactionId: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const { sourceTransactionId: id } = settleBySourceTransactionParamSchema.parse({
      sourceTransactionId,
    })
    // Owner decision 2026-12-08: a MANAGER may omit the receipt when his settle keeps one he did
    // not bind; the service re-applies the mandatory rule to every other settle.
    const schema =
      user.role === 'MANAGER' ? managerSettleSeniorPayoutSchema : settleSeniorPayoutSchema
    const funding = schema.parse(body)
    return this.svc.settleByAdminSourceTransaction(id, user, funding)
  }
}
