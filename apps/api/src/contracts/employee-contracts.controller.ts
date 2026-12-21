import {
  Body,
  Controller,
  Get,
  Header,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { Throttle } from '@nestjs/throttler'
import type { Locale, SessionUser } from '@crm/shared'
import {
  revertContractSchema,
  updateCustomValuesSchema,
  updateEmployeeContractSchema,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { DatabaseService } from '../database/database.service'
import type { User } from '../database/schema'
import { RequestLocale } from '../i18n/request-locale'
import {
  companyDetailsForContract,
  signedContractCompany,
  withoutCompanySnapshot,
} from './company-details.store'
import { ContractPdfService } from './contract-pdf.service'
import { safeContractFilename } from './contract-filename.util'
import { renderContractSnapshot } from './contract-rendering'
import { EmployeeContractsService } from './employee-contracts.service'
import {
  assertMayReadUserContract,
  assertMayWriteUserContract,
  assertNotManagerOnSignedSnapshot,
  contractUserFor,
  managerWritesUser,
} from './manager-contract-access'
import { SignedContractsService } from './signed-contracts.service'

/**
 * A3-1 — ADMIN (and, in scope, MANAGER) management of per-employee contracts.
 *
 * All endpoints require ADMIN or MANAGER (enforced by @Roles + RolesGuard). Manager-role plan PR 3b:
 * a MANAGER reads the contract of a user in his read scope and writes the contract of a user who is
 * exclusively his (`manager-contract-access.ts`; the service re-checks every write).
 * Controller prefix `users` (global prefix `api` set in main.ts) — real paths:
 *
 *   GET    /api/users/:id/contract       — lazy-create or get active contract
 *   PATCH  /api/users/:id/contract       — update body markdown (DRAFT | READY_TO_SIGN)
 *   POST   /api/users/:id/contract/ready — DRAFT → READY_TO_SIGN
 *   POST   /api/users/:id/contract/revert — READY_TO_SIGN | SIGNED → DRAFT
 *   POST   /api/users/:id/contract/reset  — re-derive body from active template (DRAFT only)
 *   GET    /api/users/:id/contract/pdf   — render PDF from employee_contract
 */
@Controller('users')
@UseGuards(RolesGuard)
@Roles('ADMIN', 'MANAGER')
export class EmployeeContractsController {
  constructor(
    private readonly service: EmployeeContractsService,
    private readonly contractPdf: ContractPdfService,
    private readonly db: DatabaseService,
    private readonly signedContracts: SignedContractsService,
  ) {}

  /**
   * GET /api/users/:id/contract
   * - ADMIN, or a MANAGER for an exclusively-his user: lazy-create a DRAFT if none exists, or
   *   return the active one.
   * - A MANAGER for another user in his read scope: read-only, as the owner below.
   * - Owner self (e.g. DROP viewing their own contract): read-only — returns the
   *   active contract without lazy-create. 404 if no active contract yet.
   *
   * @Roles() — override the class roles — owner, ADMIN or MANAGER-in-scope enforced in handler.
   * This mirrors the pattern used by GET :id/contract/pdf.
   */
  @Get(':id/contract')
  @Roles() // override the class roles — owner, ADMIN or MANAGER-in-scope enforced below
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() viewer: SessionUser) {
    await assertMayReadUserContract(this.db, viewer, id)
    // ADMIN (or a MANAGER for an exclusively-his user): lazy-create DRAFT if needed.
    if (viewer.role === 'ADMIN' || (await managerWritesUser(this.db, viewer, id))) {
      return withoutCompanySnapshot(await this.service.getOrCreateForUser(id, viewer))
    }
    // Owner self or a MANAGER reading: no lazy-create (ADMIN or his exclusive MANAGER creates it).
    return withoutCompanySnapshot(await this.service.getActiveForUser(id))
  }

  /**
   * PATCH /api/users/:id/contract
   * Update the body markdown. Only allowed in DRAFT (MED#2).
   * To edit in READY_TO_SIGN: first POST /revert, then PATCH.
   */
  @Patch(':id/contract')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() viewer: SessionUser,
  ) {
    await assertMayWriteUserContract(this.db, viewer, id)
    const { bodyMarkdown } = updateEmployeeContractSchema.parse(body)
    return withoutCompanySnapshot(await this.service.updateBody(id, bodyMarkdown, viewer))
  }

  /**
   * POST /api/users/:id/contract/ready
   * Transition DRAFT → READY_TO_SIGN.
   */
  @Post(':id/contract/ready')
  async markReady(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() viewer: SessionUser,
    @RequestLocale() locale: Locale,
  ) {
    await assertMayWriteUserContract(this.db, viewer, id)
    return withoutCompanySnapshot(await this.service.markReady(id, viewer, locale))
  }

  /**
   * POST /api/users/:id/contract/revert
   * Revert READY_TO_SIGN | SIGNED → DRAFT.
   * If reverting from SIGNED: also deletes tos_acceptances (forces re-onboarding).
   * Body `{ expectedStatus }` — the status the viewer confirmed; 409 CONTRACT_STATUS_CHANGED
   * when the contract moved meanwhile (QA-M-1, fail-closed).
   * Write gate: ADMIN, or MANAGER for his exclusive user (`assertMayWriteUserContract`).
   */
  @Post(':id/contract/revert')
  async revert(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() viewer: SessionUser,
  ) {
    await assertMayWriteUserContract(this.db, viewer, id)
    const { expectedStatus } = revertContractSchema.parse(body)
    return withoutCompanySnapshot(await this.service.revert(id, expectedStatus, viewer))
  }

  /**
   * POST /api/users/:id/contract/reset
   * Re-derive body from the currently active template. DRAFT only.
   */
  @Post(':id/contract/reset')
  async reset(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() viewer: SessionUser) {
    await assertMayWriteUserContract(this.db, viewer, id)
    return withoutCompanySnapshot(await this.service.resetToTemplate(id, viewer))
  }

  /**
   * PATCH /api/users/:id/contract/custom-values
   * Save values for custom template variables (Screen 2): ADMIN, or MANAGER for his exclusive user.
   * DRAFT only — 409 CONTRACT_NOT_EDITABLE otherwise.
   */
  @Patch(':id/contract/custom-values')
  async updateCustomValues(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() viewer: SessionUser,
  ) {
    await assertMayWriteUserContract(this.db, viewer, id)
    const { customValues } = updateCustomValuesSchema.parse(body)
    return withoutCompanySnapshot(await this.service.updateCustomValues(id, customValues, viewer))
  }

  /**
   * GET /api/users/:id/contract/variables
   * Resolve all {{token}} occurrences in the contract body with metadata.
   * Used by the Screen 2 "fill variables" form before marking ready-to-sign.
   *
   * Fix-round 1 (COPY-H-3/CR-H-1): variable descriptions render on the
   * requesting viewer's own locale (`@RequestLocale()`) — this whole
   * controller is `@Roles('ADMIN', 'MANAGER')`, so the reader is the admin or a manager with the
   * user in his read scope, never the employee. A MANAGER gets the payout requisites and the salary
   * withheld (`contractUserFor`), as on his profile view.
   */
  @Get(':id/contract/variables')
  async getVariables(
    @Param('id', ParseUUIDPipe) id: string,
    @RequestLocale() locale: Locale,
    @CurrentUser() viewer: SessionUser,
  ) {
    await assertMayReadUserContract(this.db, viewer, id)
    return this.service.getContractVariables(id, viewer, locale)
  }

  /**
   * GET /api/users/:id/contract/pdf
   * Render the employee_contract as a PDF.
   * - If status=SIGNED: fetches signed_contract for real signedTypedName/date/QR.
   * - Otherwise: renders unsigned preview (signedTypedName='').
   *
   * Access: ADMIN (any user), the contract owner themselves, or a MANAGER with the owner in his
   * read scope (`assertMayReadUserContract`): the unsigned preview only, requisites and salary
   * withheld; a SIGNED snapshot is refused to him (`assertNotManagerOnSignedSnapshot`).
   * @Roles() — override the class roles — the owner may read his own; access enforced below.
   *
   * Cache: private, max-age=60 — lets reloads reuse the browser cache instead
   * of re-rendering the (expensive) PDF, preventing the 429 that rapid reloads
   * hit under no-store. `private` keeps it per-browser; 60s bounds staleness.
   * Throttle: 20 req/min (covers hard-refreshes that bypass the browser cache).
   */
  @Get(':id/contract/pdf')
  @Roles() // override the class roles — owner, ADMIN or MANAGER-in-scope enforced below
  @Header('Cache-Control', 'private, max-age=60')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async getPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() requester: SessionUser,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await assertMayReadUserContract(this.db, requester, id)

    const contract = await this.service.getActiveForUser(id)

    const userRow = (await this.db.db.query.users.findFirst({
      where: (tbl, { eq }) => eq(tbl.id, id),
    })) as User | undefined
    if (!userRow) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)

    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000'

    let pdfParams: Parameters<typeof this.contractPdf.generateContractPdf>[0]
    // task-junior-ut-round2 §7: when this is a SIGNED contract, remember its
    // signed_contract id so we can lazily persist the real PDF size below.
    let signedContractIdForSize: string | null = null

    if (contract.status === 'SIGNED' && contract.signedContractId) {
      assertNotManagerOnSignedSnapshot(requester, id)
      // Fetch signed_contract for real signature data
      const signed = await this.db.db.query.signedContracts.findFirst({
        where: (tbl, { eq }) => eq(tbl.id, contract.signedContractId!),
      })
      if (!signed) throw apiError('SIGNED_CONTRACT_NOT_FOUND', HttpStatus.NOT_FOUND)

      pdfParams = {
        contractNumber: signed.contractNumber ?? '',
        // CR-L-4: a signed contract renders from its stored snapshot — the text that was
        // signed — never re-rendered from live data.
        bodyMarkdown: signed.bodyMarkdownSnapshot,
        signedTypedName: signed.signedTypedName ?? '',
        signedAt: new Date(signed.signedAt),
        verifyUrl: `${frontendUrl}/contract/v/${signed.id}`,
        company: signedContractCompany(signed.variablesFilled),
      }
      signedContractIdForSize = signed.id
    } else {
      // DRAFT or READY_TO_SIGN — unsigned preview.
      // Pass customValues so the PDF preview reflects variables filled by the ADMIN or MANAGER.
      // CR-L-4: the same text `sign` will snapshot — the owner reaches this route for his own
      // contract too.
      const customValues = (contract.customValues as Record<string, string> | null) ?? {}
      const company = await companyDetailsForContract(this.db.db, contract)
      const { snapshot } = renderContractSnapshot(
        contract.bodyMarkdown,
        contractUserFor(userRow, requester),
        company,
        new Date(),
        customValues,
      )

      pdfParams = {
        contractNumber: '',
        bodyMarkdown: snapshot,
        signedTypedName: '',
        signedAt: null,
        verifyUrl: '',
        company,
      }
    }

    const { pdfBuffer } = await this.contractPdf.generateContractPdf(pdfParams)

    // task-junior-ut-round2 §7: lazily persist the real PDF size for SIGNED
    // contracts so the documents list shows it instead of 0 B. Best-effort.
    if (signedContractIdForSize) {
      void this.signedContracts
        .recordPdfSizeIfAbsent(signedContractIdForSize, pdfBuffer.length)
        .catch(() => {})
    }

    const { contentDisposition } = safeContractFilename(userRow.displayName, contract.status)

    await reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', contentDisposition)
      .send(pdfBuffer)
  }
}
