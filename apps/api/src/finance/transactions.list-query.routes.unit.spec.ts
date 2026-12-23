import { Reflector } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RolesGuard } from '../common/guards/roles.guard'
import { ZodExceptionFilter } from '../zod-exception.filter'
import { TransactionsController } from './transactions.controller'
import { TransactionsService } from './transactions.service'

/** #1667: the list filters lower-case the ids, so a repeated parameter (an array) must not pass. */
describe('GET /api/transactions id filters over HTTP', () => {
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

  it.each(['seniorId', 'projectId'])('a repeated %s is a 400', async (name) => {
    expect((await list(`${name}=a&${name}=b`)).statusCode).toBe(400)
    expect(findAll).not.toHaveBeenCalled()
  })

  it('single ids reach the service, absent ones stay absent', async () => {
    expect((await list('seniorId=a&projectId=b')).statusCode).toBe(200)
    expect(findAll).toHaveBeenLastCalledWith(undefined, { seniorId: 'a', projectId: 'b' })
    expect((await list('')).statusCode).toBe(200)
    expect(findAll).toHaveBeenLastCalledWith(undefined, {})
  })
})
