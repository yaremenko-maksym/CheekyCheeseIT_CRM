import '../test/__test-helpers__/stub-heavy-packages'
import type { FastifyRequest } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import type { SessionUser } from '@crm/shared'
import { SignedContractsController } from './signed-contracts.controller'

/**
 * task-680-fix-round-2 (SR-H-1). `sign()`'s ENTIRE прод-эффект держится на
 * одной строке — `impersonatorId: user.impersonatorId ?? null` — которая
 * прокидывает флаг «войти как» из `SessionUser` в `SignedContractsService`.
 * Ни `signed-contracts.service.spec.ts` (передаёт `impersonatorId` руками),
 * ни `onboarding-contract.integration.spec.ts` (зовёт сервис напрямую, минуя
 * контроллер — сам файл это документирует), ни sentinel-контроллеры в
 * соседних integration-спеках эту строку не касаются: удали её — и весь
 * набор тестов этого PR останется зелёным, а гвард молча перестанет
 * работать в проде. Этот файл — юнит-двойник (mutation-gate НЕ видит
 * `*.integration.spec.ts`, см. `mutation-gate-integration-specs.md`) ровно
 * для этой строки, без БД и без Nest testing module — тот же паттерн, что
 * `projects.controller.spec.ts` уже использует для thin-wrapper роутов.
 */

const mkReq = (ip = '127.0.0.1', ua = 'Mozilla/5.0'): FastifyRequest =>
  ({ ip, headers: { 'user-agent': ua } }) as unknown as FastifyRequest

function makeController(
  service: Record<string, ReturnType<typeof vi.fn>>,
): SignedContractsController {
  return new SignedContractsController(service as never, {} as never, {} as never)
}

const junior: SessionUser = {
  id: 'junior-1',
  role: 'JUNIOR',
  displayName: 'Junior One',
  email: 'j@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const impersonated: SessionUser = {
  ...junior,
  impersonating: true,
  impersonatorId: 'admin-1',
}

const OPENED_BY = '11111111-1111-4111-8111-111111111111'

describe('SignedContractsController.sign — impersonatorId propagation (SR-H-1)', () => {
  it('passes SessionUser.impersonatorId through to the service under impersonation', () => {
    const service = { sign: vi.fn().mockReturnValue('signed') }
    const controller = makeController(service)

    controller.sign({}, impersonated, mkReq())

    expect(service.sign).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'junior-1', impersonatorId: 'admin-1' }),
    )
  })

  it('a malformed body under impersonation still reaches the refusal that writes the audit row', async () => {
    const service = { sign: vi.fn().mockResolvedValue({}) }

    await makeController(service).sign({ userId: 'someone' }, impersonated, mkReq())

    expect(service.sign).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'junior-1', impersonatorId: 'admin-1' }),
    )
  })

  it.each([[{ userId: 'someone' }], [{}], [undefined]])(
    'body %j of the signer is refused before the service',
    async (body) => {
      const service = { sign: vi.fn() }

      await expect(makeController(service).sign(body, junior, mkReq())).rejects.toBeInstanceOf(
        ZodError,
      )
      expect(service.sign).not.toHaveBeenCalled()
    },
  )

  it('passes null when the session is not impersonated', () => {
    const service = { sign: vi.fn().mockReturnValue('signed') }
    const controller = makeController(service)

    controller.sign({ textHash: 'read', userId: OPENED_BY }, junior, mkReq())

    expect(service.sign).toHaveBeenCalledWith(
      expect.objectContaining({ impersonatorId: null, textHash: 'read' }),
    )
  })

  it('passes the account the wizard was opened for', () => {
    const service = { sign: vi.fn().mockResolvedValue({}) }
    const userId = '11111111-1111-4111-8111-111111111111'

    makeController(service).sign({ userId }, junior, mkReq())

    expect(service.sign).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'junior-1', openedByUserId: userId }),
    )
  })
})

describe('SignedContractsController — company values in responses', () => {
  const row = {
    id: 'signed-1',
    bodyMarkdownSnapshot: 'Signed text',
    variablesFilled: { employeeName: 'Junior One', companyBank: 'Test Bank', companyVat: '' },
  }
  const shown = { ...row, variablesFilled: { employeeName: 'Junior One' } }
  const admin: SessionUser = { ...junior, id: 'admin-1', role: 'ADMIN' }

  it('are left out for the signer: the text shows the ones the contract uses', async () => {
    const controller = makeController({
      sign: vi.fn().mockResolvedValue(row),
      findMine: vi.fn().mockResolvedValue([row]),
      findById: vi.fn().mockResolvedValue(row),
    })

    expect(await controller.sign({ userId: OPENED_BY }, junior, mkReq())).toEqual(shown)
    expect(await controller.findMine(junior)).toEqual([shown])
    expect(await controller.findOne(row.id, junior)).toEqual(shown)
  })

  it('stay for an ADMIN', async () => {
    const controller = makeController({ findById: vi.fn().mockResolvedValue(row) })
    expect(await controller.findOne(row.id, admin)).toEqual(row)
  })
})
