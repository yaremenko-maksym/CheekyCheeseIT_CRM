import { Controller, Get, Inject, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'

import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { PartnerAccountsService } from './partner-accounts.service'

/**
 * Manager-role plan PR 9a: `/api/finance/partner-accounts`. `@Roles` is the first layer; the
 * service re-checks every role and the MANAGER own-id rule (RolesGuard is not global, and it is
 * a no-op on a route without `@Roles`).
 */
@Controller('finance/partner-accounts')
@UseGuards(RolesGuard)
export class PartnerAccountsController {
  constructor(@Inject(PartnerAccountsService) private readonly svc: PartnerAccountsService) {}

  @Get()
  @Roles('ADMIN')
  list(@CurrentUser() user: SessionUser) {
    return this.svc.list(user)
  }

  @Get(':userId')
  @Roles('ADMIN', 'MANAGER')
  getOne(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() user: SessionUser) {
    return this.svc.getOne(user, userId)
  }
}
