import { Body, Controller, Param, ParseUUIDPipe, Patch, UseGuards } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { AdminWriteThrottle } from '../config/throttle-decorators'
import { TransactionManagerAttributionService } from './transaction-manager-attribution.service'

/**
 * Manager-role plan PR 5c: the manager attribution of one junior SALARY or MANAGER_SETTLEMENT
 * expense row. It writes `transactions`, so it lives in finance (contracts.md §2.1 domain split).
 * Body: `transactionManagerAttributionBodySchema`.
 */
@Controller()
@UseGuards(RolesGuard)
export class TransactionManagerAttributionController {
  constructor(private readonly attribution: TransactionManagerAttributionService) {}

  @Patch('transactions/:id/manager-attribution')
  @Roles('ADMIN')
  @AdminWriteThrottle()
  setTransactionAttribution(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.attribution.setAttribution(currentUser, id, body)
  }
}
