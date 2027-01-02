/**
 * ContractsVerifyController: PUBLIC check of a signed contract.
 *
 *   GET /api/contracts/verify/:id
 *
 * The web page behind the QR code printed on a signed contract PDF calls it without a session, so
 * it is `@Public()`. `contractVerifyResponseSchema` is all that it may answer.
 */
import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common'
import { Public } from '../auth/public.decorator'
import { CONTRACT_VERIFY_LIMIT, RelaxableThrottle } from '../config/throttle-decorators'
import { ContractVerifyService } from './contract-verify.service'

@Controller('contracts')
export class ContractsVerifyController {
  constructor(private readonly svc: ContractVerifyService) {}

  @Get('verify/:id')
  @Public()
  @Header('Cache-Control', 'no-store') // the contract can be withdrawn at any time
  @RelaxableThrottle(CONTRACT_VERIFY_LIMIT)
  verify(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.verifyContract(id)
  }
}
