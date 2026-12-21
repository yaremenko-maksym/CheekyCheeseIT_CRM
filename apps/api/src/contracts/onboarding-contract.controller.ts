import { Controller, Get, Header, HttpStatus, Res } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { Throttle } from '@nestjs/throttler'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { CurrentUser } from '../auth/current-user.decorator'
import { DatabaseService } from '../database/database.service'
import type { User } from '../database/schema'
import { companyDetailsForContract, withoutCompanySnapshot } from './company-details.store'
import { ContractPdfService } from './contract-pdf.service'
import { safeContractFilename } from './contract-filename.util'
import { EmployeeContractsService } from './employee-contracts.service'
import { renderContractSnapshot } from './contract-rendering'

/**
 * A3-1 — Self-service onboarding contract endpoints.
 *
 * These endpoints are bypass-listed in OnboardingGuard so un-onboarded users
 * can view their contract before signing it.
 *
 * RBAC: any authenticated non-ADMIN user (self-access only).
 *
 * Controller prefix `onboarding` (global prefix `api` set in main.ts) — real paths:
 *   GET /api/onboarding/contract       — return own READY_TO_SIGN contract
 *   GET /api/onboarding/contract/pdf   — render READY_TO_SIGN contract as PDF
 *
 * Note: signing itself remains at POST /api/contracts/sign (unchanged, A1).
 */
@Controller('onboarding')
export class OnboardingContractController {
  constructor(
    private readonly service: EmployeeContractsService,
    private readonly contractPdf: ContractPdfService,
    private readonly db: DatabaseService,
  ) {}

  /**
   * GET /api/onboarding/contract
   * Returns the caller's READY_TO_SIGN employee_contract.
   * 409 CONTRACT_NOT_READY if none is in READY_TO_SIGN state.
   */
  @Get('contract')
  async getForSigning(@CurrentUser() user: SessionUser) {
    return withoutCompanySnapshot(await this.service.getReadyForSigning(user.id))
  }

  /**
   * GET /api/onboarding/contract/pdf
   * Renders the caller's READY_TO_SIGN employee_contract as an unsigned PDF
   * preview (signature block shows "Потрібен підпис учасника").
   *
   * Cache: private, max-age=60 — own contract, so page reloads reuse the
   * browser cache instead of re-rendering the (expensive) PDF. Prevents the
   * 429 that rapid reloads hit under no-store. `private` keeps it out of any
   * shared/CDN cache; 60s bounds staleness (Refresh button + admin edits show
   * within a minute).
   * Throttle: 20 req/min (covers hard-refreshes that bypass the browser cache).
   * Returns: application/pdf stream.
   */
  @Get('contract/pdf')
  @Header('Cache-Control', 'private, max-age=60')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async getOwnPdf(@CurrentUser() user: SessionUser, @Res() reply: FastifyReply): Promise<void> {
    const contract = await this.service.getReadyForSigning(user.id)

    const userRow = (await this.db.db.query.users.findFirst({
      where: (tbl, { eq }) => eq(tbl.id, user.id),
    })) as User | undefined
    if (!userRow) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)

    // CR-L-4 (owner 2026-11-30): the preview is exactly the text `sign` will snapshot —
    // saved custom values included, never a literal `{{key}}`.
    const company = await companyDetailsForContract(this.db.db, contract)
    const { snapshot } = renderContractSnapshot(
      contract.bodyMarkdown,
      userRow,
      company,
      new Date(),
      (contract.customValues as Record<string, string> | null) ?? {},
    )

    const { pdfBuffer } = await this.contractPdf.generateContractPdf({
      contractNumber: '',
      bodyMarkdown: snapshot,
      signedTypedName: '',
      signedAt: null,
      verifyUrl: '',
      company,
    })

    const { contentDisposition } = safeContractFilename(userRow.displayName, 'READY_TO_SIGN')

    await reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', contentDisposition)
      .send(pdfBuffer)
  }
}
