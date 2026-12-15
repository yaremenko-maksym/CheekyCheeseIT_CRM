import { Controller, Get, Inject, UseGuards } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'

import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { CashPartiesService } from './cash-parties.service'

/**
 * Manager finance parity (D-API): `/api/finance/cash-parties`. `@Roles` is the first layer; the
 * service re-checks the role (RolesGuard is not global).
 */
@Controller('finance/cash-parties')
@UseGuards(RolesGuard)
export class CashPartiesController {
  constructor(@Inject(CashPartiesService) private readonly svc: CashPartiesService) {}

  @Get()
  @Roles('ADMIN', 'MANAGER')
  list(@CurrentUser() user: SessionUser) {
    return this.svc.list(user)
  }
}
