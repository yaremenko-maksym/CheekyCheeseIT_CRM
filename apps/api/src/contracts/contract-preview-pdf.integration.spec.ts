import { Module } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import cookie from '@fastify/cookie'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { type SessionUser } from '@crm/shared'

import { JwtAuthGuard } from '../auth/jwt.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { ZodExceptionFilter } from '../zod-exception.filter'
import { DatabaseService } from '../database/database.service'
import { ContractTemplatesController } from './contract-templates.controller'
import { ContractTemplatesService } from './contract-templates.service'
import { ContractPdfService } from './contract-pdf.service'
import { PdfGenerationService } from '../common/pdf/pdf-generation.service'

/**
 * Part 3 — POST /api/contracts/templates/preview-pdf.
 *
 * Stands up the REAL ContractTemplatesController behind the REAL
 * JwtAuthGuard + RolesGuard chain (green-wash lesson: mocked guards give false
 * confidence). The DatabaseService is mocked (the route makes no DB call since OD-7; the
 * `companyAccount.findFirst()` spy stays only to prove it is never read).
 * ContractPdfService + PdfGenerationService are REAL so a real PDF is produced.
 *
 * Asserts:
 *   - ADMIN → 200 + valid `%PDF` bytes (visible tokens, no requisites section).
 *   - every non-ADMIN role → 403.
 *   - invalid body (empty markdown) → 400 (Zod).
 *
 * No external DB required — runs anywhere.
 */

const JWT_SECRET = 'contract-preview-pdf-integration-secret-32c'
const REQUISITES = '## Реквизиты\n\nООО «Тест», IBAN UA00 0000'

const base: SessionUser = {
  id: 'c0111111-0000-4000-a000-000000000001',
  email: 'cp-admin@test.spec',
  displayName: 'CP Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  locale: 'uk',
  legalFullName: null,
}
const ADMIN = base
const SENIOR: SessionUser = {
  ...base,
  id: 'c0111111-0000-4000-a000-000000000003',
  email: 'cp-sen@test.spec',
  role: 'SENIOR',
}
const JUNIOR: SessionUser = {
  ...base,
  id: 'c0111111-0000-4000-a000-000000000004',
  email: 'cp-jun@test.spec',
  role: 'JUNIOR',
}
const HR: SessionUser = {
  ...base,
  id: 'c0111111-0000-4000-a000-000000000005',
  email: 'cp-hr@test.spec',
  role: 'HR',
}
const DROP: SessionUser = {
  ...base,
  id: 'c0111111-0000-4000-a000-000000000006',
  email: 'cp-drop@test.spec',
  role: 'DROP',
}
const MANAGER: SessionUser = {
  ...base,
  id: 'c0111111-0000-4000-a000-000000000007',
  email: 'cp-manager@test.spec',
  role: 'MANAGER',
}

// Mocked DatabaseService — a spy that the preview must never call (OD-7).
const dbMock = {
  db: {
    // No stored row: the preview reads the old company values.
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    query: {
      companyAccount: {
        findFirst: vi.fn().mockResolvedValue({ requisitesMarkdown: REQUISITES }),
      },
    },
  },
} as unknown as DatabaseService

@Module({
  imports: [JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '1h' } })],
  controllers: [ContractTemplatesController],
  providers: [
    Reflector,
    PdfGenerationService,
    // esbuild (vitest) omits `design:paramtypes`, so ContractPdfService's
    // constructor dep (PdfGenerationService) is wired explicitly via useFactory
    // — otherwise Nest injects `undefined` and generateContractPdf throws.
    {
      provide: ContractPdfService,
      useFactory: (pdfGen: PdfGenerationService) => new ContractPdfService(pdfGen),
      inject: [PdfGenerationService],
    },
    // ContractTemplatesService is a constructor dep of the controller but the
    // preview-pdf route never calls it — provide a no-op stub.
    { provide: ContractTemplatesService, useValue: {} },
    { provide: DatabaseService, useValue: dbMock },
    {
      provide: APP_GUARD,
      useFactory: (jwtSvc: JwtService, reflector: Reflector) => new JwtAuthGuard(jwtSvc, reflector),
      inject: [JwtService, Reflector],
    },
  ],
})
class PreviewPdfTestModule {}

describe('POST /contracts/templates/preview-pdf — ADMIN-only PDF preview (real controller + real PDF)', () => {
  let app: NestFastifyApplication
  let jwt: JwtService

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PreviewPdfTestModule] })
      .overrideGuard(RolesGuard)
      .useValue(new RolesGuard(new Reflector()))
      .compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.register(cookie, { secret: 'contract-preview-pdf-cookie-secret' })
    app.setGlobalPrefix('api')
    app.useGlobalFilters(new ZodExceptionFilter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    jwt = moduleRef.get(JwtService)
  }, 30_000)

  afterAll(async () => {
    await app.close()
  })

  const tokenFor = (u: SessionUser) => jwt.sign(u)

  const BODY_WITH_TOKENS = '# Контракт\n\nИмя: {{employeeName}}\nUSDT: {{walletUsdt}}'

  it('ADMIN → 200 with a valid %PDF document', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/contracts/templates/preview-pdf',
      cookies: { jwt: tokenFor(ADMIN) },
      payload: { bodyMarkdown: BODY_WITH_TOKENS, role: 'SENIOR' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('application/pdf')
    const buf = res.rawPayload
    expect(buf.length).toBeGreaterThan(1000)
    // PDF magic header.
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
  })

  it('never reads company requisites for the preview (OD-7)', async () => {
    ;(dbMock.db.query.companyAccount.findFirst as ReturnType<typeof vi.fn>).mockClear()
    await app.inject({
      method: 'POST',
      url: '/api/contracts/templates/preview-pdf',
      cookies: { jwt: tokenFor(ADMIN) },
      payload: { bodyMarkdown: BODY_WITH_TOKENS, role: 'SENIOR' },
    })
    expect(dbMock.db.query.companyAccount.findFirst).not.toHaveBeenCalled()
  })

  for (const persona of [SENIOR, JUNIOR, HR, DROP, MANAGER]) {
    it(`${persona.role} → 403`, async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/contracts/templates/preview-pdf',
        cookies: { jwt: tokenFor(persona) },
        payload: { bodyMarkdown: BODY_WITH_TOKENS, role: 'SENIOR' },
      })
      expect(res.statusCode).toBe(403)
    })
  }

  it('empty markdown → 400 (Zod)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/contracts/templates/preview-pdf',
      cookies: { jwt: tokenFor(ADMIN) },
      payload: { bodyMarkdown: '', role: 'SENIOR' },
    })
    expect(res.statusCode).toBe(400)
  })
})
