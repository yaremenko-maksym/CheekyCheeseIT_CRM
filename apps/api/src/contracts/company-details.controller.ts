import { Body, Controller, Get, Inject, Put, UseGuards } from '@nestjs/common'
import {
  updateCompanyDetailsSchema,
  type CompanyDetailsResponse,
  type JwtPayload,
} from '@crm/shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { AdminWriteThrottle } from '../config/throttle-decorators'
import { CompanyDetailsService } from './company-details.service'

/**
 * Company details printed in contracts. ADMIN only: every handler carries `@Roles('ADMIN')`,
 * because `RolesGuard` lets everyone through without it.
 */
@Controller('company-details')
@UseGuards(RolesGuard)
export class CompanyDetailsController {
  constructor(@Inject(CompanyDetailsService) private readonly service: CompanyDetailsService) {}

  @Get()
  @Roles('ADMIN')
  get(): Promise<CompanyDetailsResponse> {
    return this.service.get()
  }

  @Put()
  @Roles('ADMIN')
  @AdminWriteThrottle()
  update(@Body() body: unknown, @CurrentUser() user: JwtPayload): Promise<CompanyDetailsResponse> {
    return this.service.update(updateCompanyDetailsSchema.parse(body), user)
  }
}
