import { Reflector } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RolesGuard } from '../common/guards/roles.guard'
import { ZodExceptionFilter } from '../zod-exception.filter'
import { TransactionsController } from './transactions.controller'
import { TransactionsService } from './transactions.service'

/** #1667: a repeated parameter arrives as an array and must not reach the list filters. */
describe('GET /api/transactions filters over HTTP', () => {
  let app: NestFastifyApplication
  const findAll = vi.fn(async () => [])

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [{ provide: TransactionsService, useValue: { findAll } }],
    })
      .overrideGuard(RolesGuard)
      .useValue(new RolesGuard(new Reflector()))
      .compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    app.setGlobalPrefix('api')
    app.useGlobalFilters(new ZodExceptionFilter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => findAll.mockClear())

  const list = (query: string) => app.inject({ method: 'GET', url: `/api/transactions?${query}` })

  const NAMES = ['type', 'status', 'projectId', 'seniorId', 'month', 'includeDeleted']

  it.each(NAMES)('a repeated %s is a 400', async (name) => {
    expect((await list(`${name}=a&${name}=b`)).statusCode).toBe(400)
    expect(findAll).not.toHaveBeenCalled()
  })

  it.each(NAMES)('%s[] is a 400', async (name) => {
    expect((await list(`${name}[]=a`)).statusCode).toBe(400)
    expect(findAll).not.toHaveBeenCalled()
  })

  it('single values reach the service, absent ones stay absent', async () => {
    const query = 'type=SALARY&status=PAID&projectId=b&seniorId=a&month=2026-12&includeDeleted=true'
    expect((await list(query)).statusCode).toBe(200)
    expect(findAll).toHaveBeenLastCalledWith(undefined, {
      type: 'SALARY',
      status: 'PAID',
      projectId: 'b',
      seniorId: 'a',
      month: '2026-12',
      includeDeleted: true,
    })
    expect((await list('includeDeleted=false')).statusCode).toBe(200)
    expect(findAll).toHaveBeenLastCalledWith(undefined, { includeDeleted: false })
    expect((await list('')).statusCode).toBe(200)
    // Strict: `toHaveBeenLastCalledWith` takes `{ projectId: undefined }` for `{}`.
    expect(findAll.mock.lastCall).toStrictEqual([undefined, {}])
  })
})
