import { Logger } from '@nestjs/common'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import { InvoiceRetryCronService } from './invoice-retry.cron'
import type { TransactionLifecycleService } from './transaction-lifecycle.service'

const NOW = new Date('2026-12-28T12:25:00.000Z')

function setUp(read: () => Promise<{ id: string; type: string }[]>) {
  const where = vi.fn<(condition: SQL) => ReturnType<typeof read>>(read)
  const safeAutoCreateInvoice = vi.fn().mockResolvedValue(undefined)
  const cron = new InvoiceRetryCronService(
    { db: { select: () => ({ from: () => ({ where }) }) } } as unknown as DatabaseService,
    { safeAutoCreateInvoice } as unknown as TransactionLifecycleService,
  )
  return { cron, where, safeAutoCreateInvoice }
}

describe('InvoiceRetryCronService', () => {
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    log.mockClear()
    error.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it('prints each found row by its own kind and logs the number', async () => {
    const { cron, safeAutoCreateInvoice } = setUp(() =>
      Promise.resolve([
        { id: 'payout-1', type: 'PAYOUT' },
        { id: 'salary-1', type: 'SALARY' },
      ]),
    )
    await cron.handleMissingInvoices()
    expect(safeAutoCreateInvoice.mock.calls).toEqual([
      ['PAYOUT', 'payout-1'],
      ['SALARY', 'salary-1'],
    ])
    expect(log).toHaveBeenCalledExactlyOnceWith('Tried again to print 2 missing invoice(s)')
    expect(error).not.toHaveBeenCalled()
  })

  it('looks at paid payouts and salaries changed between 3 days and 10 minutes ago', async () => {
    const { cron, where } = setUp(() => Promise.resolve([]))
    await cron.handleMissingInvoices()
    const query = new PgDialect().sqlToQuery(where.mock.calls[0]![0])
    const column = (name: string) => `"non_deleted_transactions"."${name}"`
    expect(query.sql).toBe(
      `(${column('status')} = $1 and ${column('invoice_document_id')} is null` +
        ` and ${column('updated_at')} >= $2 and ${column('updated_at')} <= $3` +
        ` and ((${column('type')} = $4 and ${column('payout_request_id')} is not null)` +
        ` or (${column('type')} = $5 and ${column('original_amount')} is not null)))`,
    )
    expect(query.params).toEqual([
      'PAID',
      '2026-12-25T12:25:00.000Z',
      '2026-12-28T12:15:00.000Z',
      'PAYOUT',
      'SALARY',
    ])
    expect(log).not.toHaveBeenCalled()
  })

  it('logs a failed read and does not throw', async () => {
    const { cron, safeAutoCreateInvoice } = setUp(() => Promise.reject(new Error('no connection')))
    await expect(cron.handleMissingInvoices()).resolves.toBeUndefined()
    expect(safeAutoCreateInvoice).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledOnce()
    expect(error.mock.calls[0]![0]).toContain('Cannot look for missing invoices')
  })
})
