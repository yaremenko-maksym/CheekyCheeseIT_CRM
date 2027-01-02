import { Logger } from '@nestjs/common'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  documents,
  payoutRequests,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import type { InvoicesService } from '../invoices/invoices.service'
import type { NotificationsService } from '../notifications/notifications.service'
import type { TelemetryErrorsService } from '../telemetry/telemetry-errors.service'
import { hasDatabaseUrl } from '../test/require-real-db'
import { InvoiceRetryCronService } from './invoice-retry.cron'
import { TransactionLifecycleService } from './transaction-lifecycle.service'

const RECEIVER_ID = 'fc620000-0000-4000-aa00-000000000001'
const REQUEST_ID = 'fc620000-0000-4000-aa00-000000000002'
const DOCUMENT_ID = 'fc620000-0000-4000-aa00-000000000003'
const HOUR_MS = 3_600_000

type NewRow = Partial<typeof transactions.$inferInsert>

describe.skipIf(!hasDatabaseUrl())('invoice retry job (real DB)', () => {
  let pool: Pool
  let db: DatabaseService['db']
  let cron: InvoiceRetryCronService
  const autoCreateForPayout = vi.fn<(id: string) => Promise<void>>()
  const autoCreateForSalary = vi.fn<(id: string) => Promise<void>>()
  const autoCreateForSeniorPayout = vi.fn<(id: string) => Promise<void>>()
  const recordError = vi.fn<TelemetryErrorsService['recordError']>()

  async function addRow(row: NewRow): Promise<string> {
    const [added] = await db
      .insert(transactions)
      .values({
        type: 'SALARY',
        status: 'PAID',
        amount: '100',
        currency: 'USD',
        originalAmount: '100',
        receiverId: RECEIVER_ID,
        notes: 'invoice retry spec',
        txDate: new Date(),
        periodMonth: '2026-12',
        createdBy: RECEIVER_ID,
        ...row,
      })
      .returning({ id: transactions.id })
    return added!.id
  }

  const addPayout = () =>
    addRow({ type: 'PAYOUT', originalAmount: null, payoutRequestId: REQUEST_ID })

  /** The row's journal entry of its payment, `hoursAgo` old. */
  async function journal(targetId: string, action = 'PAY', hoursAgo = 1): Promise<string> {
    await db.insert(transactionAuditLog).values({
      targetId,
      action,
      actorId: RECEIVER_ID,
      createdAt: new Date(Date.now() - hoursAgo * HOUR_MS),
    })
    return targetId
  }

  /** The job reads the whole table, so another spec's rows may be asked for too. */
  const asked = (print: typeof autoCreateForPayout, id: string) =>
    print.mock.calls.filter(([calledId]) => calledId === id).length

  async function cleanup(): Promise<void> {
    await db.delete(transactionAuditLog).where(eq(transactionAuditLog.actorId, RECEIVER_ID))
    await db.delete(transactions).where(eq(transactions.receiverId, RECEIVER_ID))
    await db.delete(payoutRequests).where(eq(payoutRequests.id, REQUEST_ID))
    await db.delete(documents).where(eq(documents.id, DOCUMENT_ID))
    await db.delete(users).where(inArray(users.id, [RECEIVER_ID]))
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 4 })
    db = drizzle(pool, { schema }) as unknown as DatabaseService['db']
    const dbService = { db, pool } as unknown as DatabaseService
    const lifecycle = new TransactionLifecycleService(
      {} as unknown as NotificationsService,
      dbService,
      {
        autoCreateForPayout,
        autoCreateForSalary,
        autoCreateForSeniorPayout,
      } as unknown as InvoicesService,
    )
    cron = new InvoiceRetryCronService(dbService, lifecycle, {
      recordError,
    } as unknown as TelemetryErrorsService)
  })

  beforeEach(async () => {
    autoCreateForPayout.mockReset().mockResolvedValue(undefined)
    autoCreateForSalary.mockReset().mockResolvedValue(undefined)
    autoCreateForSeniorPayout.mockReset().mockResolvedValue(undefined)
    recordError.mockReset().mockResolvedValue(undefined)
    await cleanup()
    await db.insert(users).values({
      id: RECEIVER_ID,
      email: 'invoice-retry@test.spec',
      displayName: 'Invoice Retry',
      role: 'SENIOR',
    })
    await db.insert(payoutRequests).values({
      id: REQUEST_ID,
      seniorId: RECEIVER_ID,
      incomeAmount: '100',
      payableAmount: '60',
      contractAddress: '',
      status: 'PAID',
    })
  })

  afterEach(cleanup)
  afterAll(() => pool.end())

  it('prints the missing invoice of a paid payout, salary and senior share', async () => {
    const payout = await journal(await addPayout(), 'PAYOUT_SETTLED')
    const salary = await journal(await addRow({}))
    const share = await journal(await addRow({ type: 'SENIOR_INCOME' }))

    await cron.handleMissingInvoices()

    expect(asked(autoCreateForPayout, payout)).toBe(1)
    expect(asked(autoCreateForSalary, salary)).toBe(1)
    expect(asked(autoCreateForSeniorPayout, share)).toBe(1)
    expect(asked(autoCreateForSalary, payout)).toBe(0)
    expect(asked(autoCreateForPayout, salary)).toBe(0)
  })

  it('goes on with the next row when one print fails again', async () => {
    const first = await journal(await addRow({}))
    const second = await journal(await addRow({}))
    autoCreateForSalary.mockRejectedValue(new Error('storage is down'))

    await cron.handleMissingInvoices()

    expect(asked(autoCreateForSalary, first)).toBe(1)
    expect(asked(autoCreateForSalary, second)).toBe(1)
  })

  it('leaves every other row alone', async () => {
    await db.insert(documents).values({
      id: DOCUMENT_ID,
      ownerId: RECEIVER_ID,
      category: 'INVOICE',
      name: 'invoice-retry.pdf',
      s3Key: 'invoice-retry-spec/invoice.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1,
      uploadedBy: RECEIVER_ID,
    })
    const rows = {
      printed: await journal(await addRow({ invoiceDocumentId: DOCUMENT_ID })),
      reopened: await journal(await addRow({ status: 'PENDING' })),
      deleted: await journal(await addRow({ deletedAt: new Date() })),
      justPaid: await journal(await addRow({}), 'PAY', 0),
      expense: await journal(await addRow({ type: 'EXPENSE' })),
      imported: await addRow({}),
      plainIncome: await addRow({ type: 'SENIOR_INCOME' }),
      shareClosedByAPayout: await journal(await addRow({ type: 'SENIOR_INCOME' }), 'CASCADE_CLOSE'),
      paidLongAgoAndEditedNow: await journal(
        await journal(await addRow({ updatedAt: new Date() }), 'PAY', 80),
        'TX_DATE_BACKDATED',
        0,
      ),
    }

    await cron.handleMissingInvoices()

    const askedFor = Object.entries(rows)
      .filter(([, id]) =>
        [autoCreateForPayout, autoCreateForSalary, autoCreateForSeniorPayout].some(
          (print) => asked(print, id) > 0,
        ),
      )
      .map(([name]) => name)
    expect(askedFor).toEqual([])
  })

  it.each([
    { hours: 72.1, lines: 1 },
    { hours: 75.1, lines: 1 },
    { hours: 95.9, lines: 1 },
    { hours: 96.1, lines: 0 },
  ])(
    'a row paid $hours hours ago is not printed and reported $lines times',
    async ({ hours, lines }) => {
      const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined)
      const id = await journal(await addRow({}), 'PAY', hours)

      await cron.handleMissingInvoices()

      expect(asked(autoCreateForSalary, id)).toBe(0)
      expect(error.mock.calls.filter(([line]) => String(line).includes(id))).toHaveLength(lines)
      expect(recordError.mock.calls.length).toBeGreaterThanOrEqual(lines)
      error.mockRestore()
    },
  )
})
