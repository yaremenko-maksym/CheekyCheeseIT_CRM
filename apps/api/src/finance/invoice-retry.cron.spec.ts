import { Logger } from '@nestjs/common'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import type { TelemetryErrorsService } from '../telemetry/telemetry-errors.service'
import { InvoiceRetryCronService } from './invoice-retry.cron'
import type { TransactionLifecycleService } from './transaction-lifecycle.service'

const NOW = new Date('2026-12-28T12:25:00.000Z')
const MINUTE_MS = 60_000
const WINDOW_MS = 3 * 24 * 60 * MINUTE_MS

const paid = (type: string, ageMs: number) => ({
  id: `${type.toLowerCase()}-1`,
  type,
  paidAt: new Date(NOW.getTime() - ageMs),
})

function setUp(read: () => Promise<ReturnType<typeof paid>[]>) {
  const where = vi.fn<(condition: SQL) => { groupBy: typeof read }>(() => ({ groupBy: read }))
  const innerJoin = vi.fn((_view: unknown, _on: SQL) => ({ where }))
  const select = vi.fn((_columns: Record<string, unknown>) => ({ from: () => ({ innerJoin }) }))
  const safeAutoCreateInvoice = vi.fn().mockResolvedValue(undefined)
  const recordError = vi.fn().mockResolvedValue(undefined)
  const cron = new InvoiceRetryCronService(
    { db: { select } } as unknown as DatabaseService,
    { safeAutoCreateInvoice } as unknown as TransactionLifecycleService,
    { recordError } as unknown as TelemetryErrorsService,
  )
  return { cron, select, innerJoin, where, safeAutoCreateInvoice, recordError }
}

describe('InvoiceRetryCronService', () => {
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    error.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it('prints each kind of payment that has an invoice, and no other', async () => {
    const { cron, safeAutoCreateInvoice, recordError } = setUp(() =>
      Promise.resolve([
        paid('PAYOUT', 60 * MINUTE_MS),
        paid('SALARY', 60 * MINUTE_MS),
        paid('SENIOR_INCOME', 60 * MINUTE_MS),
        paid('DROP_INCOME', 60 * MINUTE_MS),
        paid('DROP_INCOME', WINDOW_MS),
      ]),
    )
    await cron.handleMissingInvoices()
    expect(safeAutoCreateInvoice.mock.calls).toEqual([
      ['PAYOUT', 'payout-1'],
      ['SALARY', 'salary-1'],
      ['SENIOR_INCOME', 'senior_income-1'],
    ])
    expect(error).not.toHaveBeenCalled()
    expect(recordError).not.toHaveBeenCalled()
  })

  it.each([
    { age: 10 * MINUTE_MS - 1, prints: 0 },
    { age: 10 * MINUTE_MS, prints: 1 },
    { age: WINDOW_MS - 1, prints: 1 },
  ])('a payment $age ms old is printed $prints times', async ({ age, prints }) => {
    const { cron, safeAutoCreateInvoice, recordError } = setUp(() =>
      Promise.resolve([paid('SALARY', age)]),
    )
    await cron.handleMissingInvoices()
    expect(safeAutoCreateInvoice).toHaveBeenCalledTimes(prints)
    expect(recordError).not.toHaveBeenCalled()
  })

  it('after 3 days it stops and says so in the log and in telemetry', async () => {
    const { cron, safeAutoCreateInvoice, recordError } = setUp(() =>
      Promise.resolve([paid('SALARY', WINDOW_MS)]),
    )
    await cron.handleMissingInvoices()
    expect(safeAutoCreateInvoice).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'No invoice 3 days after the payment, no more tries: SALARY tx=salary-1',
    )
    expect(recordError).toHaveBeenCalledExactlyOnceWith({
      source: 'API',
      message: 'No invoice 3 days after the payment, no more tries',
      route: '/api/invoices',
      meta: { type: 'SALARY' },
    })
  })

  it('a refused telemetry record is logged by the name of its error', async () => {
    const { cron, recordError } = setUp(() => Promise.resolve([paid('SALARY', WINDOW_MS)]))
    recordError.mockRejectedValue(new TypeError('text that may quote a row'))
    await cron.handleMissingInvoices()
    await vi.waitFor(() =>
      expect(error).toHaveBeenLastCalledWith('Telemetry rejected a missing invoice (TypeError)'),
    )
  })

  it('reads the journal of the payment, back to one run past the 3 days', async () => {
    const { cron, select, innerJoin, where } = setUp(() => Promise.resolve([]))
    await cron.handleMissingInvoices()
    expect(Object.keys(select.mock.calls[0]![0])).toEqual(['id', 'type', 'paidAt'])
    const dialect = new PgDialect()
    const row = (name: string) => `"non_deleted_transactions"."${name}"`
    const journal = (name: string) => `"transaction_audit_log"."${name}"`
    expect(dialect.sqlToQuery(innerJoin.mock.calls[0]![1]).sql).toBe(
      `${row('id')} = ${journal('target_id')}`,
    )
    const query = dialect.sqlToQuery(where.mock.calls[0]![0])
    expect(query.sql).toBe(
      `(${journal('action')} in ($1, $2) and ${journal('created_at')} >= $3` +
        ` and ${row('status')} = $4 and ${row('invoice_document_id')} is null)`,
    )
    expect(query.params).toEqual(['PAY', 'PAYOUT_SETTLED', '2026-12-25T09:25:00.000Z', 'PAID'])
  })

  it('logs a failed read and does not throw', async () => {
    const { cron, safeAutoCreateInvoice } = setUp(() => Promise.reject(new Error('no connection')))
    await expect(cron.handleMissingInvoices()).resolves.toBeUndefined()
    expect(safeAutoCreateInvoice).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledOnce()
    expect(error.mock.calls[0]![0]).toContain('Cannot look for missing invoices')
  })
})
