import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'
import { z } from 'zod'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import {
  adminUpdateTransactionSchema,
  attachReceiptSchema,
  cascadeEditPreviewQuerySchema,
  confirmPayoutSchema,
  createAdminIncomeSchema,
  createAdminTransferSchema,
  createManagerPayoutSchema,
  createDropIncomeSchema,
  createExpenseSchema,
  createPayoutRequestSchema,
  createSeniorIncomeSchema,
  createUsdtIncomeSchema,
  createSalarySchema,
  deleteTransactionSchema,
  dropIncomesQuerySchema,
  incomeComplianceQuerySchema,
  manualConfirmPayoutSchema,
  releaseOnChainHashSchema,
  payPayoutRequestSchema,
  managerPaySalarySchema,
  paySalarySchema,
  restoreTransactionSchema,
  salaryMonthGapQuerySchema,
  salaryPartsQuerySchema,
  salaryMonthBackfillSchema,
  updateProjectFinanceSettingsSchema,
  updateDropIncomeSchema,
  updateSeniorIncomeSchema,
  validateTransactionSchema,
} from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import {
  ONCHAIN_HASH_INSPECT_LIMIT,
  ONCHAIN_HASH_RELEASE_LIMIT,
  RelaxableThrottle,
} from '../config/throttle-decorators'
import { NbuCurrencyService } from './nbu-currency.service'
import { TransactionsService } from './transactions.service'

// A repeated parameter arrives as an array, and `seniorId[]` as an unknown name. Both must be a
// 400: a filter that is dropped or matches nothing looks like a real answer.
const transactionListQuerySchema = z.strictObject({
  type: z.string().optional(),
  status: z.string().optional(),
  projectId: z.string().optional(),
  seniorId: z.string().optional(),
  month: z.string().optional(),
  includeDeleted: z.string().optional(),
})

// Auth enforced by global JwtAuthGuard (see AppModule APP_GUARD) for all
// controllers in this file. RBAC is NOT global — RolesGuard must be attached
// explicitly. Audit 2026-06-27 (LOW): the financial write endpoints below
// previously had NO controller-level guard (only paySalary carried a method
// guard), so every @Roles was inert and these money endpoints relied solely on
// the service-side check. @UseGuards(RolesGuard) at the class level enforces
// every @Roles-decorated method at the guard layer (403 BEFORE the handler), in
// ADDITION to the service-side checks which are KEPT as defense-in-depth. Each
// per-method @Roles below matches its service-side `currentUser.role` check
// EXACTLY (verified against transactions.service.ts). Methods gated by OWNERSHIP
// rather than role (updateSeniorIncome: `tx.receiverId === currentUser.id`)
// carry NO @Roles — RolesGuard returns true when no metadata is present, leaving
// the service-side ownership check authoritative.
@Controller('transactions')
@UseGuards(RolesGuard)
export class TransactionsController {
  // Explicit @Inject so the REAL controller can be instantiated by Nest's DI
  // in the vitest/esbuild env (which omits `design:paramtypes`) — required by
  // the pay-salary RBAC integration spec. Mirrors PayoutRequestsController.
  constructor(@Inject(TransactionsService) private readonly svc: TransactionsService) {}

  @Get()
  findAll(
    @CurrentUser() user: SessionUser,
    // task-soft-delete-and-money-audit (AC3): `includeDeleted` («показать удалённые») — the
    // service enforces the RBAC gate (ADMIN only, and default
    // false for everyone) so a non-privileged caller passing this is a no-op.
    @Query() query: unknown,
  ) {
    const { type, status, projectId, seniorId, month, includeDeleted } =
      transactionListQuerySchema.parse(query)
    return this.svc.findAll(user, {
      ...(type !== undefined && { type }),
      ...(status !== undefined && { status }),
      ...(projectId !== undefined && { projectId }),
      ...(seniorId !== undefined && { seniorId }),
      ...(month !== undefined && { month }),
      ...(includeDeleted !== undefined && { includeDeleted: includeDeleted === 'true' }),
    })
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.svc.findOne(id, user)
  }

  // Manager-role plan PR 7b: a MANAGER reaches the service, which pins him to his own snapshot
  // and to himself as the receiver (`manager-cash-write.policy.ts`).
  @Post('admin-income')
  @Roles('ADMIN', 'MANAGER')
  createAdminIncome(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.createAdminIncome(
      createAdminIncomeSchema.parse(body) as Parameters<
        TransactionsService['createAdminIncome']
      >[0],
      user,
    )
  }

  @Post('senior-income')
  @Roles('SENIOR')
  createSeniorIncome(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.createSeniorIncome(
      createSeniorIncomeSchema.parse(body) as Parameters<
        TransactionsService['createSeniorIncome']
      >[0],
      user,
    )
  }

  // Drop role - phase 2. Parallel endpoint for DROP role only — service
  // enforces RBAC (DROP role + project.dropId === caller.id). The frontend
  // can call the same shape as senior-income.
  @Post('drop-income')
  @Roles('DROP')
  createDropIncome(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.createDropIncome(
      createDropIncomeSchema.parse(body) as Parameters<TransactionsService['createDropIncome']>[0],
      user,
    )
  }

  @Patch('senior-income/:id')
  updateSeniorIncome(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    return this.svc.updateSeniorIncome(
      id,
      updateSeniorIncomeSchema.parse(body) as Parameters<
        TransactionsService['updateSeniorIncome']
      >[1],
      user,
    )
  }

  // BIZ-17: DROP resubmit path for REJECTED DROP_INCOME. Two independent
  // checks in `TransactionsService.updateDropIncome`: `currentUser.role !==
  // 'DROP'` FIRST (an exact role check — the same shape `createDropIncome`
  // above already carries as `@Roles('DROP')`), THEN `tx.receiverId ===
  // currentUser.id` for ownership of THIS specific transaction. `@Roles`
  // expresses the first; it cannot express the second, which stays
  // service-side. Security-review round on #577 (MED-1): this route used to
  // carry no `@Roles` at all — the comment here claimed "ownership is the
  // gate, no @Roles needed" for BOTH checks, which was wrong for the role
  // check and would have misled the next person who read it instead of the
  // service. `@Roles('DROP')` below adds the guard layer for the role half;
  // the service's ownership check is unchanged.
  @Patch('drop-income/:id')
  @Roles('DROP')
  updateDropIncome(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    return this.svc.updateDropIncome(
      id,
      updateDropIncomeSchema.parse(body) as Parameters<TransactionsService['updateDropIncome']>[1],
      user,
    )
  }

  // Manager-role plan PR 7b + task-manager-finance-parity (D-EXP): a MANAGER reaches the service,
  // which allows a PROJECT expense of his own snapshot or his own MANAGER_SETTLEMENT.
  @Post('expense')
  @Roles('ADMIN', 'MANAGER')
  createExpense(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.createExpense(
      createExpenseSchema.parse(body) as Parameters<TransactionsService['createExpense']>[0],
      user,
    )
  }

  // A MANAGER reaches the service, which holds him to a post-cutoff salary of any active JUNIOR or HR
  // but himself, owner 2026-12-20 (`manager-cash-write.policy.ts`).
  @Post('salary')
  @Roles('ADMIN', 'MANAGER')
  createSalary(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.createSalary(
      createSalarySchema.parse(body) as Parameters<TransactionsService['createSalary']>[0],
      user,
    )
  }

  // Manager-role plan PR 7b: a MANAGER hands cash over to an ADMIN as himself; the row stays
  // PENDING until that ADMIN confirms it below (`manager-cash-write.policy.ts`).
  @Post('admin-transfer')
  @Roles('ADMIN', 'MANAGER')
  createAdminTransfer(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.createAdminTransfer(
      createAdminTransferSchema.parse(body) as Parameters<
        TransactionsService['createAdminTransfer']
      >[0],
      user,
    )
  }

  // Manager-role plan PR 7b part 3 (AC 7): an ADMIN pays a MANAGER. ADMIN only, here and in the
  // service body (`TransactionEntryService.createManagerPayout`).
  @Post('manager-payout')
  @Roles('ADMIN')
  createManagerPayout(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.createManagerPayout(createManagerPayoutSchema.parse(body), user)
  }

  @Patch(':id/confirm-handover')
  @Roles('ADMIN')
  confirmHandover(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.svc.confirmHandover(id, user)
  }

  @Patch(':id/validate')
  @Roles('ADMIN')
  validate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const data = validateTransactionSchema.parse(body)
    return this.svc.validateTransaction(id, data.action, data.rejectionReason, user)
  }

  // Drop role - phase 3 (manual payout confirmation, spec §8.4). ADMIN
  // selects which admin partner actually received the off-platform
  // PAYOUT and the backend records both halves in one transaction (PAYOUT →
  // PAID + new PAYOUT_CONFIRMED row crediting the chosen admin). See
  // `confirmPayout` in transactions.service.ts for the full contract.
  // Manager-role plan PR 7b: a MANAGER confirms a payout of his own post-cutoff snapshot as landed
  // with himself only (`manager-cash-write.policy.ts`).
  @Post(':id/confirm-payout')
  @Roles('ADMIN', 'MANAGER')
  confirmPayout(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const data = confirmPayoutSchema.parse(body)
    return this.svc.confirmPayout(id, data.recipientAdminId, user, {
      method: data.method,
      ...(data.txHash !== undefined && data.txHash !== null ? { txHash: data.txHash } : {}),
      ...(data.txDate !== undefined && data.txDate !== null ? { txDate: data.txDate } : {}),
      // SR-809-H-1 / D-2: the reason travels with the date. Same conditional
      // spread shape as its neighbours — exactOptionalPropertyTypes refuses an
      // explicit `undefined` on an optional property.
      ...(data.backdateReason !== undefined && data.backdateReason !== null
        ? { backdateReason: data.backdateReason }
        : {}),
    })
  }

  // Defense-in-depth: the service-side `if (currentUser.role !== 'ADMIN')` guard
  // is KEPT; the class-level RolesGuard now enforces this @Roles (the previous
  // method-level @UseGuards(RolesGuard) is redundant and was removed — audit
  // 2026-06-27).
  // A MANAGER reaches the service, which holds him to a post-cutoff salary of his own snapshot or of
  // any active JUNIOR or HR but himself, owner 2026-12-20 (`manager-cash-write.policy.ts`).
  @Patch(':id/pay')
  @Roles('ADMIN', 'MANAGER')
  paySalary(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    // Owner decision 2026-12-08: a MANAGER may omit the receipt when his pay keeps one he did not
    // bind; the service re-applies the mandatory rule to every other pay.
    const schema = user.role === 'MANAGER' ? managerPaySalarySchema : paySalarySchema
    return this.svc.paySalary(id, schema.parse(body), user)
  }

  // SR-L-3 (security-review): `ParseUUIDPipe`, matching its two immediate
  // neighbours (`:id/edit-preview`, `:id/receipt`). Without it a malformed id
  // reached the service and blew up as a 500 on the underlying Postgres uuid
  // cast instead of the 400 the pipe gives. Pre-existing; fixed here because
  // this route is now reachable from a screen that composes ids into requests.
  @Patch(':id/admin-edit')
  @Roles('ADMIN')
  adminEdit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    return this.svc.adminUpdateTransaction(id, adminUpdateTransactionSchema.parse(body), user)
  }

  // task-cascade-resolver-preview (task 2 of the paid-transaction-edit-cascade
  // decomposition). Read-only preview of what editing `amount` on this row
  // would cascade to — same RBAC as `adminEdit` above (ADMIN only), writes
  // nothing. `:id/edit-preview` never collides with `:id` (line 99): a
  // Nest `:id` route segment (this app runs on `@nestjs/platform-fastify`,
  // not Express — see version-pins.md) matches exactly one path component,
  // so it never matches a two-segment path regardless of declaration order.
  @Get(':id/edit-preview')
  @Roles('ADMIN')
  getEditCascadePreview(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const { amount } = cascadeEditPreviewQuerySchema.parse(query)
    return this.svc.getEditCascadePreview(id, amount, user)
  }

  // task-receipts-backend (pm-brief §6): generic attach/replace of a receipt on
  // an existing transaction. NO @Roles — RBAC is ownership+role-based and lives
  // in the service (ADMIN → any; author → own; replace after PAID →
  // only ADMIN). Body validated via attachReceiptSchema (XOR, one of
  // doc/url mandatory); the USDT explorer-only rule is applied in the service
  // (the effective currency comes from the existing transaction).
  // LOW (review round 1): ParseUUIDPipe on `:id` — a malformed id (non-uuid)
  // now 400s at the pipe instead of reaching the service and blowing up as a
  // 500 on the underlying Postgres uuid-cast error.
  @Patch(':id/receipt')
  attachReceipt(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    return this.svc.attachOrReplaceReceipt(id, attachReceiptSchema.parse(body), user)
  }

  // MED-G (security-review PR #438): release a mis-claimed on-chain hash so the
  // transfer can be settled again. ADMIN only (RolesGuard + a service-side
  // re-check) and always journaled with a reason — the counterweight to a
  // registry whose claims are otherwise permanent. Deliberately NOT a route on
  // `:id`: the subject is the HASH, which may outlive every row referencing it.
  // MED-M (round 5): the most destructive handle in this module — it makes a
  // spent transfer spendable again. Rate-limited like the other rare ADMIN
  // writes, so a scripted mistake or an
  // abused session cannot walk the registry.
  @Post('onchain-hash/release')
  @Roles('ADMIN')
  @RelaxableThrottle(ONCHAIN_HASH_RELEASE_LIMIT)
  @HttpCode(200)
  releaseOnChainHash(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    const data = releaseOnChainHashSchema.parse(body)
    return this.svc.releaseOnChainHash(data.txHash, data.reason, user)
  }

  // MED-K (round 5): LOOK before you release. Without this the only way to
  // learn who owns a claim was to call the release — which destroyed it, so a
  // typo silently freed somebody else's legitimate claim. Read-only, and it
  // reports what releasing would mean for the referent.
  //
  // LOW (round 6): the hash arrives as a QUERY parameter, not a path segment.
  // The whole point of the shared extractor is that an explorer LINK is valid
  // input — and a link contains slashes, so as `:txHash` it never matched the
  // route and the operator got a bare 404 instead of the 400 that explains the
  // problem. Also throttled: it is a read, but it is a read of the money path.
  @Get('onchain-hash')
  @Roles('ADMIN')
  @RelaxableThrottle(ONCHAIN_HASH_INSPECT_LIMIT)
  inspectOnChainHash(@Query('txHash') txHash: unknown, @CurrentUser() user: SessionUser) {
    // MED-S (round 7): `?txHash=a&txHash=b` arrives as an ARRAY, and anything
    // non-string crashed the handler on `.trim()` — a 500 on the money path,
    // introduced by moving the hash into a query parameter. Narrow here and let
    // the service answer with its normal 400.
    if (typeof txHash !== 'string') {
      throw apiError('FINANCE_TX_HASH_PARAM_REQUIRED', HttpStatus.BAD_REQUEST)
    }
    return this.svc.inspectOnChainHash(txHash, user)
  }

  // task-soft-delete-and-money-audit (security-audit finding 3, 27.07). Now a
  // SOFT delete (marks deletedAt/deletedBy/deletionReason — the row is never
  // physically removed). `reason` is mandatory (Zod `min(3)`); a DELETE with
  // a body is intentional here (Fastify/axios both support it) — see
  // `financeApi.deleteTransaction`.
  @Delete(':id')
  @Roles('ADMIN')
  @HttpCode(200)
  adminDelete(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const data = deleteTransactionSchema.parse(body)
    return this.svc.adminDeleteTransaction(id, data.reason, user)
  }

  // task-soft-delete-and-money-audit. Reverses a soft delete — ADMIN only
  // (no other role can see a deleted row via `?includeDeleted=true` / a direct
  // GET; RolesGuard + a service-side re-check).
  // Reason is mandatory for the same audit-trail reason as delete.
  @Patch(':id/restore')
  @Roles('ADMIN')
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const data = restoreTransactionSchema.parse(body)
    return this.svc.restoreTransaction(id, data.reason, user)
  }

  // security-review PR #456 (MED-3): read side of `transaction_audit_log` —
  // ADMIN only. See TransactionsService.getTransactionAuditLog's doc for why.
  @Get(':id/audit-log')
  @Roles('ADMIN')
  getAuditLog(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.svc.getTransactionAuditLog(id, user)
  }
}

// backlog item 128 (security-review #566): this controller carried NO
// class-level guard — only `manual-confirm` brought its own method-level
// `@UseGuards(RolesGuard)`. `create` and `pay` therefore held BOTH money-out
// routes on the service-side check alone (`currentUser.role !== 'SENIOR' &&
// currentUser.role !== 'DROP'` in transactions.service.ts). Severity note
// (do not re-inflate on a future pass): the binding constraint on both
// routes is OWNERSHIP, not role — `createPayoutRequest` locks rows with
// `eq(transactions.receiverId, currentUser.id)`, `payPayoutRequest` checks
// `req.seniorId === currentUser.id` — so a stray SENIOR/DROP/other role
// simply has no matching rows to act on. This is defense-in-depth (a second,
// independent layer that rejects BEFORE the handler runs), not the closing
// of a live hole. `@UseGuards(RolesGuard)` at the class level below mirrors
// `TransactionsController` / `FinanceSummaryController` above; the
// per-method `@UseGuards(RolesGuard)` that used to sit on `manual-confirm`
// is now redundant and removed (same cleanup `paySalary` got in the audit
// this comment block quotes elsewhere in this file) — @Roles alone is
// enough once the class carries the guard. The service-side checks are KEPT
// on every route — never remove them, @Roles cannot express "and it must be
// MY row".
@Controller('payout-requests')
@UseGuards(RolesGuard)
export class PayoutRequestsController {
  // Explicit @Inject so this REAL controller can be instantiated by Nest's DI in
  // the vitest/esbuild env (which omits `design:paramtypes`) — required by the
  // real-controller RBAC integration spec (payout-manual-confirm.rbac.integration
  // .spec.ts, M2 green-wash fix). Dropping
  // @Roles/@UseGuards from the manual-confirm route turns THAT spec red.
  constructor(@Inject(TransactionsService) private readonly svc: TransactionsService) {}

  // `findPayoutRequests` never throws for a non-eligible role — HR/JUNIOR
  // get an empty array (200), not a 403, so there is no "unconditional
  // superset" of allowed roles to lift into `@Roles` here the way #566 did
  // for `getSummary` (a plain guard would turn that 200-empty into a 403,
  // changing the contract). Left as-is; service-side filtering is the gate.
  @Get()
  findAll(@CurrentUser() user: SessionUser) {
    return this.svc.findPayoutRequests(user)
  }

  // security-review round on #577 (LOW-1): `TransactionsService.
  // findPayoutRequest` throws `ForbiddenException` UNCONDITIONALLY for any
  // role outside `{ADMIN} ∪ {SENIOR, DROP who own the row}` —
  // unlike `findAll` above, HR/JUNIOR (and any future role) can NEVER
  // succeed here, ownership or not. That superset — the roles that can EVER
  // pass the service check — is exactly what `@Roles` below expresses,
  // mirroring the backlog-121 pattern (`getSummary` et al.): the guard
  // rejects the categorically-ineligible roles BEFORE the handler runs; the
  // service's `isPrivileged`/`isOwner` check is UNCHANGED and still does the
  // per-row ownership narrowing `@Roles` cannot express.
  @Get(':id')
  @Roles('ADMIN', 'SENIOR', 'DROP')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.svc.findPayoutRequest(id, user)
  }

  @Post()
  @Roles('SENIOR', 'DROP')
  create(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    const data = createPayoutRequestSchema.parse(body)
    return this.svc.createPayoutRequest(data.transactionIds, user, data.txDate)
  }

  @Patch(':id/pay')
  @Roles('SENIOR', 'DROP')
  pay(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const data = payPayoutRequestSchema.parse(body)
    // simulateResult is a DEV-only escape hatch: forwarded only when the
    // client opted in, so production builds (which can't render the toggle)
    // call the original 3-arg overload. The service ignores it outside of
    // NODE_ENV !== 'production' regardless. txHash is optional in simulate
    // mode — service synthesizes a stub when absent.
    return this.svc.payPayoutRequest(id, data.txHash, user, data.simulateResult, data.txDate)
  }

  // Phase 8 v2 — manual payout confirmation. ADMIN mark a payout PAID
  // when it was settled OFF the on-chain happy path (ADMIN_USDT to a partner's
  // personal wallet, or CASH); company-account removal S2: nothing credits a
  // company balance any more. RolesGuard enforces RBAC via the class-level
  // @UseGuards above (the @Roles metadata is inert without it — RolesGuard is
  // NOT a global APP_GUARD); the service re-checks the role for
  // defense-in-depth.
  @Post(':id/manual-confirm')
  @Roles('ADMIN')
  manualConfirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    const data = manualConfirmPayoutSchema.parse(body)
    return this.svc.manualConfirmPayout(id, data.method, user, {
      ...(data.note !== undefined && data.note !== null ? { note: data.note } : {}),
      ...(data.txHash !== undefined && data.txHash !== null ? { txHash: data.txHash } : {}),
      ...(data.txDate !== undefined && data.txDate !== null ? { txDate: data.txDate } : {}),
      // SR-809-H-1 / D-2: the reason travels with the date. Same conditional
      // spread shape as its neighbours — exactOptionalPropertyTypes refuses an
      // explicit `undefined` on an optional property.
      ...(data.backdateReason !== undefined && data.backdateReason !== null
        ? { backdateReason: data.backdateReason }
        : {}),
    })
  }
}

// RolesGuard is NOT a global APP_GUARD (AppModule registers only JwtAuthGuard /
// OnboardingGuard / ThrottlerGuard) — so @Roles(...) is inert unless the guard
// is attached here. @UseGuards(RolesGuard) at the class level enforces every
// @Roles-decorated method below; methods WITHOUT @Roles stay open to any
// authenticated user (RolesGuard returns true when no metadata is present), so
// `drop/me/*` / `exchange-rate` keep their existing
// service-side RBAC untouched. This closes the recurring "front-only /
// service-only gating" gap flagged in the #234 review for the live
// senior-summary route (the service-side ForbiddenException is KEPT —
// defense-in-depth, never replaced).
@Controller('finance')
@UseGuards(RolesGuard)
export class FinanceSummaryController {
  // Explicit @Inject so the REAL controller can be instantiated by Nest's DI
  // in the vitest/esbuild env (which omits `design:paramtypes`) — required by
  // transactions.summary.roles-guard.spec.ts, which mounts this exact class to
  // prove the @Roles guard layer on `getSummary`. Mirrors TransactionsController
  // / PendingSettlementController above.
  constructor(
    @Inject(TransactionsService) private readonly svc: TransactionsService,
    @Inject(NbuCurrencyService) private readonly nbu: NbuCurrencyService,
  ) {}

  // BACKLOG item 121 (security-review on #560): this route used to carry NO
  // @Roles, which made the class-level RolesGuard a NO-OP for it (returns
  // `true` when no @Roles metadata is present — see roles.guard.ts) — the
  // ONLY gate was the ForbiddenException at the top of
  // `TransactionsService.getSummary`. A single accidental deletion of that
  // one `if` would have opened company-wide financial data to every
  // authenticated role with nothing left to catch it but one integration
  // spec. @Roles('ADMIN') below adds the guard as a SECOND,
  // independent layer — it matches `getSummary`'s own role check exactly
  // (verify against the service if you change either side). The service
  // check is DEFENSE-IN-DEPTH, not a duplicate: do NOT remove it under the
  // impression that the guard now makes it redundant — see the class-level
  // comment above for why RolesGuard has to be told about routes explicitly,
  // and transactions.summary.roles-guard.spec.ts for a test that proves the
  // guard alone (not the service) rejects a forbidden role.
  // Manager-role plan PR 9 (AC 5): a MANAGER is admitted too — the service returns him his own
  // partner account only, never a company figure (summary.manager.spec.ts).
  @Get('summary')
  @Roles('ADMIN', 'MANAGER')
  getSummary(@CurrentUser() user: SessionUser) {
    return this.svc.getSummary(user)
  }

  // task-drop-share-override-and-receiver (D3). ADMIN declares USDT project income
  // on a USDT-payment project. POST /api/finance/usdt-income — ADMIN ONLY (Q4).
  // The @Roles('ADMIN') gate runs BEFORE the handler
  // (RolesGuard via class-level @UseGuards) — 403 for SENIOR/DROP/HR/JUNIOR
  // at the guard layer — in ADDITION to the service-side role check.
  // Body validated via createUsdtIncomeSchema (receiverId = an ADMIN uuid). The
  // gross lands on the receiver; atomic obligations to the senior (unless ADMIN)
  // and drop (if bound) are booked with the sole ADMIN as debtor.
  // Manager-role plan PR 7b: a MANAGER reaches the service, which pins him to his own snapshot
  // and to himself as the receiver (`manager-cash-write.policy.ts`).
  @Post('usdt-income')
  @Roles('ADMIN', 'MANAGER')
  declareUsdtProjectIncome(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    return this.svc.declareUsdtProjectIncome(
      createUsdtIncomeSchema.parse(body) as Parameters<
        TransactionsService['declareUsdtProjectIncome']
      >[0],
      user,
    )
  }

  // «Контроль приходов» (task-income-compliance). Company-wide overview of which
  // income receivers (SENIOR / ADMIN-as-senior / DROP) have / have NOT registered
  // a counted (VALIDATED|PAID) income per active project this month. GET
  // /api/finance/income-compliance?month=YYYY-MM — ADMIN ONLY.
  //
  // This is an AGGREGATE over MANY receivers (NOT self-scoped), so it must never
  // leak to a non-privileged caller. The @Roles('ADMIN') gate runs
  // BEFORE the handler (RolesGuard via the class-level @UseGuards), giving 403 to
  // every other role (SENIOR / JUNIOR / HR / DROP) at the guard layer, IN ADDITION
  // to the service-side ForbiddenException (defense-in-depth — kept intentionally,
  // never replaced). income-compliance.integration.spec.ts pins this against the
  // REAL route. `month` is validated/coerced via incomeComplianceQuerySchema.
  @Get('income-compliance')
  @Roles('ADMIN')
  getIncomeCompliance(@CurrentUser() user: SessionUser, @Query() query: unknown) {
    const { month } = incomeComplianceQuerySchema.parse(query ?? {})
    return this.svc.getIncomeComplianceOverview(user, month)
  }

  // task-salary-month-gap-and-status (E-5). Company-wide visibility into who
  // the monthly SALARY cron was SUPPOSED to accrue for `month` and didn't
  // (HR with `monthlySalary` set, JUNIOR on an active project) —
  // making a missed/failed cron run OBSERVABLE instead of silently losing a
  // month. GET /api/finance/salary-month-gap?month=YYYY-MM — ADMIN
  // ONLY (same gate as income-compliance: company-wide aggregate, not
  // self-scoped). `month` defaults to the PREVIOUS calendar month when
  // omitted — the one the cron itself last targeted (security-review
  // HIGH-2: NOT the current month, which the cron never touches).
  @Get('salary-month-gap')
  @Roles('ADMIN')
  getSalaryMonthGap(@CurrentUser() user: SessionUser, @Query() query: unknown) {
    const { month } = salaryMonthGapQuerySchema.parse(query ?? {})
    return this.svc.getSalaryMonthGapReport(user, month)
  }

  // task-salary-month-gap-and-status (E-5/AC4). Explicit «дозаполнить месяц X»
  // — re-runs the SAME idempotent `createMonthlySalaries` the cron calls, for
  // an explicit past (or any) month, then reports what (if anything) is still
  // missing. ADMIN ONLY, deliberately narrower than the read-only gap report
  // above — same
  // requirement `paySalary` in this controller already enforces for the
  // adjacent "move money on a SALARY row" action.
  // SR-795-M-1 / owner decision D-3. What an operator could not see is half of
  // why the double-salary defect was reachable: nothing told them another part
  // for this person and month already existed. GET
  // /api/finance/salary-parts?receiverId=…&month=YYYY-MM — ADMIN and MANAGER,
  // the same pair `createSalary` admits, with the role check also in the service
  // body (the project's standing pattern: `@Roles` is the guard layer, never the
  // only layer). Read-only and narrow. Owner 2026-12-20: a MANAGER sees every part
  // of a receiver and month he may record a salary for, and only the parts his
  // finance table shows for any other receiver.
  @Get('salary-parts')
  @Roles('ADMIN', 'MANAGER')
  getSalaryParts(@CurrentUser() user: SessionUser, @Query() query: unknown) {
    return this.svc.getSalaryParts(user, salaryPartsQuerySchema.parse(query ?? {}))
  }

  // Owner 2026-12-20: the people a MANAGER may record a salary for (active JUNIOR and HR; id, name
  // and role only). The role check is also in the service body.
  @Get('salary-recipients')
  @Roles('ADMIN', 'MANAGER')
  listSalaryRecipients(@CurrentUser() user: SessionUser) {
    return this.svc.listSalaryRecipients(user)
  }

  @Post('salary-month-backfill')
  @Roles('ADMIN')
  backfillSalaryMonth(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    const { month } = salaryMonthBackfillSchema.parse(body)
    return this.svc.backfillSalaryMonth(user, month)
  }

  // SENIOR dashboard (task-senior-dashboard). Self-scoped KPI snapshot for the
  // senior ролевой дашборд (SeniorDashboard). GET /api/finance/senior-summary —
  // SENIOR + ADMIN ONLY; the service throws ForbiddenException for every other
  // role (JUNIOR / HR / DROP). STRICTLY scoped to currentUser.id —
  // there is NO target-user param, so one senior can NEVER read another senior's
  // projects / income / payouts. Returns `seniorSummarySchema` shape
  // ({ activeProjects, seniorShareIncome, pendingPayouts, earningsStats }).
  //
  // #234 review MED (defense-in-depth): the @Roles('SENIOR','ADMIN') gate runs
  // BEFORE the handler, so every other role (JUNIOR / HR / DROP)
  // gets 403 at the guard layer in addition to the service-side
  // ForbiddenException (kept intentionally — never replaced).
  // senior-summary.integration.spec.ts pins this against the REAL route (the
  // production controller, not a sentinel mirror).
  @Get('senior-summary')
  @Roles('SENIOR', 'ADMIN')
  async getSeniorSummary(@CurrentUser() user: SessionUser) {
    return {
      ...(await this.svc.getSeniorSummary(user)),
      // shortcut: no screen shows these two, but a tab opened before this release
      // still requires both keys and would lose its whole dashboard without them;
      // delete both lines in any later release.
      mySalaryStatus: null,
      mySalaryState: { state: 'NOT_CONFIGURED' as const },
    }
  }

  // Drop role - phase 1 (task-drop-1-backend). Self-only DROP summary.
  // GET /api/finance/drop/me/summary — DROP role ONLY; the service throws
  // ForbiddenException for every other role (SENIOR / JUNIOR / HR
  // / ADMIN), so this never leaks the full `dropBalances` aggregate nor any
  // other drop's figures. Returns `dropSelfSummarySchema` shape
  // ({ balance, dropSharePercent, pendingIncomesCount, debtToCompany }).
  // Declared BEFORE `:id`-style routes is not a concern here — this controller
  // has no param routes — but the explicit `drop/me/summary` literal segment
  // also keeps it unambiguous.
  @Get('drop/me/summary')
  getDropSelfSummary(@CurrentUser() user: SessionUser) {
    return this.svc.getDropSelfSummary(user)
  }

  // Drop role - phase 2 (task-drop-2-backend). Self-only DROP income feed.
  // GET /api/finance/drop/me/incomes — DROP role ONLY (service throws 403 for
  // every other role). Scoped to the caller's own DROP_INCOME rows, so no
  // other drop's incomes can leak. Query params (status/type/from/to/page/
  // limit) are validated + coerced through `dropIncomesQuerySchema` (page/limit
  // arrive as strings on the query string → z.coerce). Returns a paginated
  // envelope (`paginatedDropIncomesSchema`). This literal `drop/me/incomes`
  // segment is unambiguous — the controller has no `:id` param routes.
  @Get('drop/me/incomes')
  getDropSelfIncomes(@CurrentUser() user: SessionUser, @Query() query: unknown) {
    return this.svc.getDropSelfIncomes(user, dropIncomesQuerySchema.parse(query ?? {}))
  }

  // Drop role - phase 2 (task-drop-2-backend). Self-only DROP outgoing payments
  // (drop → company). GET /api/finance/drop/me/payments — DROP role ONLY.
  // Scoped to the caller's own PAYOUT rows (senderId = self), so no other
  // drop's payments can leak. Returns `dropPaymentDtoSchema[]`.
  @Get('drop/me/payments')
  getDropSelfPayments(@CurrentUser() user: SessionUser) {
    return this.svc.getDropSelfPayments(user)
  }

  // ?date=YYYYMMDD — optional, defaults to today
  //
  // security-review PR #521 round 3 (LOW-1): the handle existed before this
  // task, but only server-side callers (always a clean, internally-computed
  // date) ever exercised it. The date-of-record feature is the FIRST thing
  // that puts a client-suppliable value on this path (both the settle
  // dialog's own preview fetch and — indirectly — whatever `?date=` a
  // caller of THIS route sends). Not SSRF (the NBU host is hardcoded), but
  // a malformed value still reaches the upstream URL unvalidated, and a
  // malformed/mistargeted request produces the exact same
  // cache-poisoning-shaped risk the MED fix above closes for the trusted
  // internal path — cheaper to reject the shape here than to reason about
  // every downstream consequence of an arbitrary string.
  @Get('exchange-rate')
  getExchangeRate(@Query('date') date: string | undefined) {
    if (date !== undefined && !/^\d{8}$/.test(date)) {
      throw apiError('FINANCE_DATE_FORMAT_INVALID', HttpStatus.BAD_REQUEST)
    }
    return this.nbu.getRates(date)
  }
}

@Controller('projects/:projectId/finance-settings')
export class ProjectFinanceSettingsController {
  constructor(private readonly svc: TransactionsService) {}

  @Get()
  get(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentUser() user: SessionUser) {
    return this.svc.getProjectFinanceSettings(projectId, user)
  }

  @Patch()
  upsert(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
  ) {
    return this.svc.upsertProjectFinanceSettings(
      projectId,
      updateProjectFinanceSettingsSchema.parse(body),
      user,
    )
  }
}
