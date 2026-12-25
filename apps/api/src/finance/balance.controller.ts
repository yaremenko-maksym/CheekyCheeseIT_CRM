/**
 * Drop role - phase 4 (refactor — task-drop-phase4-refactor-remove-tov.md).
 * Read-only endpoints for personal balance lookups (admin / senior) and the
 * pending-obligations list.
 *
 *   GET /api/balances/admin/:adminId
 *   GET /api/balances/senior/:seniorId
 *   GET /api/pending-obligations
 *
 * Removed in the refactor (AC3): GET /api/balances/tov. The corporate ТОВ
 * balance has no place in the post-refactor model.
 *
 * Mounted alongside the legacy `FinanceSummaryController` in `FinanceModule`.
 */
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common'
import { z } from 'zod'
import type { SessionUser } from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import {
  BalanceService,
  type BalanceCurrency,
  type PendingObligationsFilter,
} from './balance.service'

const SUPPORTED_CURRENCIES: ReadonlyArray<BalanceCurrency> = ['USDT', 'USD', 'EUR', 'UAH']

// A repeated parameter arrives as an array, and `creditorUserId[]` as an unknown name. Both must be
// a 400: a filter that is dropped or matches nothing looks like a real answer.
const pendingObligationsQuerySchema = z.strictObject({
  status: z.string().optional(),
  creditorUserId: z.string().uuid().optional(),
})

function parseCurrency(input: unknown): BalanceCurrency {
  const currency = z.string().optional().parse(input)
  if (!currency) return 'USD'
  const normalised = currency.toUpperCase() as BalanceCurrency
  return SUPPORTED_CURRENCIES.includes(normalised) ? normalised : 'USD'
}

// Auth enforced by global JwtAuthGuard (see AppModule APP_GUARD).
@Controller('balances')
export class BalanceController {
  constructor(private readonly balance: BalanceService) {}

  @Get('admin/:adminId')
  async getAdmin(
    @Param('adminId', ParseUUIDPipe) adminId: string,
    @CurrentUser() user: SessionUser,
    @Query('currency') currency: unknown,
  ) {
    this.balance.assertCanReadAdminBalance(user, adminId)
    return this.balance.getAdminBalance(adminId, parseCurrency(currency))
  }

  @Get('senior/:seniorId')
  async getSenior(
    @Param('seniorId', ParseUUIDPipe) seniorId: string,
    @CurrentUser() user: SessionUser,
    @Query('currency') currency: unknown,
  ) {
    this.balance.assertCanReadSeniorBalance(user, seniorId)
    return this.balance.getSeniorBalance(seniorId, parseCurrency(currency))
  }

  /**
   * GET /api/balances/total-earned/:userId — lifetime «всего заработано с нами».
   * RBAC: ADMIN only (assertCanReadTotalEarned). Returns a
   * TotalEarnedDto for any target user (SENIOR / DROP / JUNIOR / HR / …),
   * computed by SQL aggregation of PAID rows mapped to the target's role.
   */
  @Get('total-earned/:userId')
  async getTotalEarned(
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: SessionUser,
    @Query('currency') currency: unknown,
  ) {
    this.balance.assertCanReadTotalEarned(user)
    return this.balance.getTotalEarned(userId, parseCurrency(currency))
  }
}

/**
 * `/api/pending-obligations` lives on its own controller (sibling to
 * BalanceController) so URL grouping reads naturally — balances are an
 * aggregate, pending obligations are an entity list with its own lifecycle.
 */
// Auth enforced by global JwtAuthGuard (see AppModule APP_GUARD).
@Controller('pending-obligations')
export class PendingObligationsController {
  constructor(private readonly balance: BalanceService) {}

  @Get()
  async list(@CurrentUser() user: SessionUser, @Query() query: unknown) {
    this.balance.assertCanListPendingObligations(user)
    const { status, creditorUserId } = pendingObligationsQuerySchema.parse(query)

    const filter: PendingObligationsFilter = {}
    if (status === 'PENDING' || status === 'PAID' || status === 'CANCELLED') {
      filter.status = status
    }

    // SENIOR can only see their own obligations regardless of the query
    // string. ADMIN may filter by an explicit creditorUserId or
    // omit it for the full list.
    if (user.role === 'SENIOR') {
      filter.creditorUserId = user.id
    } else if (creditorUserId) {
      filter.creditorUserId = creditorUserId
    }

    return this.balance.getPendingObligations(filter)
  }
}
