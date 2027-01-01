import 'reflect-metadata'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JwtAuthGuard } from '../auth/jwt.guard'
import { OnboardingGuard } from '../auth/onboarding.guard'
import { IS_PUBLIC_KEY } from '../auth/public.decorator'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { PdfGenerationService } from '../common/pdf/pdf-generation.service'
import { LEGACY_COMPANY_DETAILS } from './company-details.store'
import { ContractPdfService } from './contract-pdf.service'
import { ContractVerifyService } from './contract-verify.service'
import { ContractsVerifyController } from './contracts-verify.controller'
import { SignedContractsController } from './signed-contracts.controller'

const ID = '3f0f7c52-5d0a-4f0e-9a51-0d5f3f1f7a10'
const URL = `/api/contracts/verify/${ID}`
/** 22:30 UTC on 31 December: already 1 January in Kyiv, still 31 December on the PDF. */
const ROW = ['CHK-7F3A9C', '2026-12-31 22:30:00+00']

const verify = ContractsVerifyController.prototype.verify
const throttle = (kind: 'LIMIT' | 'TTL'): unknown =>
  (Reflect.getMetadata(`THROTTLER:${kind}default`, verify) as () => number)()

/** The real service over a real query builder; only the wire to Postgres is replaced. */
function serviceOver(rows: unknown[][]) {
  const wire = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows }))
  const db = drizzle(wire, { schema })
  return { wire, service: new ContractVerifyService({ db } as unknown as DatabaseService) }
}

let app: NestFastifyApplication | undefined

/** Both controllers of `/contracts` behind the real guards, in the order of `AppModule`. */
async function boot(rows: unknown[][]) {
  const { wire, service } = serviceOver(rows)
  const findById = vi.fn()
  const getStatus = vi.fn().mockResolvedValue({ requiresContract: true, requiresTos: true })
  const moduleRef = await Test.createTestingModule({
    imports: [
      JwtModule.register({ secret: 'contract-verify-spec-secret-32-chars' }),
      ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 1000 }]),
    ],
    controllers: [SignedContractsController, ContractsVerifyController],
    providers: [
      {
        provide: APP_GUARD,
        useFactory: (jwt: JwtService, reflector: Reflector) =>
          new JwtAuthGuard(jwt, reflector, { findById: vi.fn() } as never),
        inject: [JwtService, Reflector],
      },
      { provide: APP_GUARD, useFactory: () => new OnboardingGuard({ getStatus } as never) },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
  })
    .useMocker(() => ({}))
    .compile()
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  app.setGlobalPrefix('api')
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  // esbuild keeps no constructor types, so the services are put in by hand.
  Object.assign(app.get(ContractsVerifyController), { svc: service })
  Object.assign(app.get(SignedContractsController), { service: { findById } })
  return { app, wire, findById, getStatus }
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await app?.close()
  app = undefined
})

describe('GET /contracts/verify/:id', () => {
  it('answers without a session with the three facts and nothing else', async () => {
    // the row carries more than was asked for
    const { app, findById, getStatus } = await boot([[...ROW, 'Test Person', '203.0.113.7']])

    const res = await app.inject({ method: 'GET', url: URL })

    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.json()).toEqual({
      signed: true,
      contractNumber: 'CHK-7F3A9C',
      signedOn: '2026-12-31',
    })
    expect(findById).not.toHaveBeenCalled()
    expect(getStatus).not.toHaveBeenCalled()
  })

  it('answers 404 for an id that no valid contract has', async () => {
    const { app } = await boot([])
    const res = await app.inject({ method: 'GET', url: URL })
    expect(res.statusCode).toBe(404)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.json()).toMatchObject({ code: 'SIGNED_CONTRACT_NOT_FOUND' })
  })

  it('answers 400 for a malformed id and asks the database nothing', async () => {
    const { app, wire } = await boot([ROW])
    const res = await app.inject({ method: 'GET', url: '/api/contracts/verify/not-a-uuid' })
    expect(res.statusCode).toBe(400)
    expect(wire).not.toHaveBeenCalled()
  })

  it('leaves the other contract routes behind the session', async () => {
    const { app } = await boot([ROW])
    const res = await app.inject({ method: 'GET', url: `/api/contracts/${ID}` })
    expect(res.statusCode).toBe(401)
  })

  it('answers 429 after 30 requests in a minute', async () => {
    const { app } = await boot([ROW])
    for (let i = 0; i < 30; i++) {
      expect((await app.inject({ method: 'GET', url: URL })).statusCode).toBe(200)
    }
    expect((await app.inject({ method: 'GET', url: URL })).statusCode).toBe(429)
  })

  it('is public, with a limit of its own that no env value lowers or lifts in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('THROTTLE_RELAXED', 'true')
    vi.stubEnv('THROTTLER_LIMIT', '1000')

    expect(Reflect.getMetadata(IS_PUBLIC_KEY, verify)).toBe(true)
    expect(throttle('LIMIT')).toBe(30)
    expect(throttle('TTL')).toBe(60_000)
  })
})

describe('ContractVerifyService', () => {
  it('reads two columns of a contract in force and no other', async () => {
    const { service, wire } = serviceOver([ROW])

    await service.verifyContract(ID)

    expect(wire).toHaveBeenCalledOnce()
    const [sql, params] = wire.mock.calls[0]!
    expect(sql).toMatch(
      /^select "signed_contracts"."contract_number", "signed_contracts"."signed_at" from/,
    )
    expect(sql).toContain('"employee_contracts"."signed_contract_id" = "signed_contracts"."id"')
    expect(sql).toContain('"users"."id" = "signed_contracts"."user_id"')
    expect(sql).toMatch(
      /where \("signed_contracts"."id" = \$1 and "employee_contracts"."status" = \$2 and "users"."archived_at" is null\)/,
    )
    expect(params).toEqual([ID, 'SIGNED', 1])
  })

  // The reader compares the page with the paper in hand.
  it.each(['2026-12-31T22:30:00.000Z', '2026-07-01T00:00:00.000Z', '2026-06-30T23:59:59.999Z'])(
    'names the day that the PDF prints for a signature at %s',
    async (signedAt) => {
      const pdfGen = new PdfGenerationService()
      const drawText = vi.spyOn(pdfGen, 'drawText')
      await new ContractPdfService(pdfGen).generateContractPdf({
        contractNumber: 'CHK-7F3A9C',
        bodyMarkdown: 'body',
        signedTypedName: 'Test Person',
        signedAt: new Date(signedAt),
        verifyUrl: URL,
        company: LEGACY_COMPANY_DETAILS,
      })
      const printed = drawText.mock.calls.flatMap(
        ([, text]) => text.match(/\d\d\.\d\d\.\d{4}/) ?? [],
      )

      const { service } = serviceOver([['CHK-7F3A9C', signedAt]])
      const { signedOn } = await service.verifyContract(ID)

      expect(printed.length).toBeGreaterThan(0)
      expect([...new Set(printed)]).toEqual([signedOn.split('-').reverse().join('.')])
    },
  )
})
