import '../test/__test-helpers__/stub-heavy-packages'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import type { InvoiceQueryService } from './invoice-query.service'
import { InvoiceVerifyService } from './invoice-verify.service'

it('the linked incomes of a payout are read in one fixed order, also for equal times', async () => {
  const orderBy = vi.fn(async (..._order: SQL[]) => [])
  const db = { db: { select: () => ({ from: () => ({ where: () => ({ orderBy }) }) }) } }
  const service = new InvoiceVerifyService(
    db as unknown as DatabaseService,
    {} as InvoiceQueryService,
  )
  await expect(service.resolvePayoutAggregateAmount('request-1')).resolves.toBeNull()
  expect(orderBy.mock.calls[0]!.map((o) => new PgDialect().sqlToQuery(o).sql)).toEqual([
    '"non_deleted_transactions"."created_at" asc',
    '"non_deleted_transactions"."id" asc',
  ])
})
