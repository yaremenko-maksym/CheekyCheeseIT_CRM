import '../test/__test-helpers__/stub-heavy-packages'
import { describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import type { SessionUser } from '@crm/shared'
import { EmployeeContractsController } from './employee-contracts.controller'

/**
 * SO7-L-2: the revert body is the whole fail-closed contract of QA-M-1 — the ADMIN confirms
 * the status the page showed, and a contract that moved meanwhile must never be reverted by a
 * stale confirmation. The controller integration spec stubs `revert`, so only this unit double
 * pins the HTTP-boundary parse: missing / invalid `expectedStatus` never reaches the service
 * (the ZodExceptionFilter turns the ZodError into a 400), and a valid one is passed through
 * exactly as confirmed.
 */

const viewer: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@test.com',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const contractId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

const contractRow = { id: contractId, status: 'DRAFT', companyDetailsSnapshot: { companyVat: 'X' } }

function makeController(service: Record<string, ReturnType<typeof vi.fn>>) {
  return new EmployeeContractsController(service as never, {} as never, {} as never, {} as never)
}

describe('EmployeeContractsController.revert — required expectedStatus body (SO7-L-2)', () => {
  it('rejects a missing body before the service is called', async () => {
    const service = { revert: vi.fn() }
    const controller = makeController(service)

    await expect(controller.revert(contractId, {}, viewer)).rejects.toThrow(ZodError)
    expect(service.revert).not.toHaveBeenCalled()
  })

  it.each([['DRAFT'], ['CANCELLED'], ['not-a-status']])(
    'rejects expectedStatus "%s" (only a status that can actually be reverted is accepted)',
    async (expectedStatus) => {
      const service = { revert: vi.fn() }
      const controller = makeController(service)

      await expect(controller.revert(contractId, { expectedStatus }, viewer)).rejects.toThrow(
        ZodError,
      )
      expect(service.revert).not.toHaveBeenCalled()
    },
  )

  it.each([['READY_TO_SIGN'], ['SIGNED']])(
    'passes expectedStatus "%s" to the service exactly as confirmed',
    async (expectedStatus) => {
      const service = { revert: vi.fn().mockResolvedValue(contractRow) }
      const controller = makeController(service)

      // The frozen company details are ADMIN-only data: never part of the response.
      await expect(controller.revert(contractId, { expectedStatus }, viewer)).resolves.toEqual({
        id: contractId,
        status: 'DRAFT',
      })
      expect(service.revert).toHaveBeenCalledWith(contractId, expectedStatus, viewer)
    },
  )
})
