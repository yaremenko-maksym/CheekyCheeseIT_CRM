import { Body, Controller, Param, ParseUUIDPipe, Patch, UseGuards } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { AdminWriteThrottle } from '../config/throttle-decorators'
import { ManagerShareSettingsService } from './manager-share-settings.service'
import { TransactionManagerAttributionService } from './transaction-manager-attribution.service'

/**
 * Manager-role plan PR 5a, item 5: ADMIN-only setters of the manager share levels. Every route
 * carries `@Roles('ADMIN')` (a `RolesGuard` without `@Roles` protects nothing); the service checks
 * the role again. Body: `managerSharePercentBodySchema` (0-100 or null).
 */
@Controller()
@UseGuards(RolesGuard)
export class ManagerShareSettingsController {
  constructor(
    private readonly service: ManagerShareSettingsService,
    private readonly attribution: TransactionManagerAttributionService,
  ) {}

  @Patch('users/:id/manager-share')
  @Roles('ADMIN')
  @AdminWriteThrottle()
  setUserDefault(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.service.setUserDefault(currentUser, id, body)
  }

  @Patch('teams/:id/manager-share')
  @Roles('ADMIN')
  @AdminWriteThrottle()
  setTeamOverride(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.service.setTeamOverride(currentUser, id, body)
  }

  @Patch('projects/:id/manager-share')
  @Roles('ADMIN')
  @AdminWriteThrottle()
  setProjectOverride(
    @CurrentUser() currentUser: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.service.setProjectOverride(currentUser, id, body)
  }

  /**
   * Manager-role plan PR 5c: the manager attribution of one junior SALARY or MANAGER_SETTLEMENT
   * expense row. Body: `transactionManagerAttributionBodySchema`.
   */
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
