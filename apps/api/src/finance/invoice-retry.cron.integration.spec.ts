import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { documents, payoutRequests, transactions, users } from '../database/schema'
import type { InvoicesService } from '../invoices/invoices.service'
import type { NotificationsService } from '../notifications/notifications.service'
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
        description: 'invoice retry spec',
        txDate: new Date(),
        periodMonth: '2026-12',
        createdBy: RECEIVER_ID,
        updatedAt: new Date(Date.now() - HOUR_MS),
        ...row,
      })
      .returning({ id: transactions.id })
    return added!.id
  }

  const addPayout = (row: NewRow = {}) =>
    addRow({ type: 'PAYOUT', originalAmount: null, payoutRequestId: REQUEST_ID, ...row })

  /** The job reads the whole table, so another spec's rows may be asked for too. */
  const asked = (print: typeof autoCreateForPayout, id: string) =>
    print.mock.calls.filter(([calledId]) => calledId === id).length

  async function cleanup(): Promise<void> {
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
      { autoCreateForPayout, autoCreateForSalary } as unknown as InvoicesService,
    )
    cron = new InvoiceRetryCronService(dbService, lifecycle)
  })

  beforeEach(async () => {
    autoCreateForPayout.mockReset().mockResolvedValue(undefined)
    autoCreateForSalary.mockReset().mockResolvedValue(undefined)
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

  it('prints the missing invoice of a paid payout and of a paid salary', async () => {
    const payout = await addPayout()
    const salary = await addRow({})

    await cron.handleMissingInvoices()

    expect(asked(autoCreateForPayout, payout)).toBe(1)
    expect(asked(autoCreateForSalary, salary)).toBe(1)
    expect(asked(autoCreateForSalary, payout)).toBe(0)
    expect(asked(autoCreateForPayout, salary)).toBe(0)
  })

  it('goes on with the next row when one print fails again', async () => {
    const first = await addRow({})
    const second = await addRow({})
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
    const salaries = {
      printed: await addRow({ invoiceDocumentId: DOCUMENT_ID }),
      unpaid: await addRow({ status: 'PENDING' }),
      deleted: await addRow({ deletedAt: new Date() }),
      imported: await addRow({ originalAmount: null }),
      justPaid: await addRow({ updatedAt: new Date() }),
      old: await addRow({ updatedAt: new Date(Date.now() - 73 * HOUR_MS) }),
      expense: await addRow({ type: 'EXPENSE' }),
    }
    const payoutWithoutRequest = await addPayout({ payoutRequestId: null })

    await cron.handleMissingInvoices()

    const askedFor = Object.entries(salaries)
      .filter(([, id]) => asked(autoCreateForSalary, id) > 0)
      .map(([name]) => name)
    expect(askedFor).toEqual([])
    expect(asked(autoCreateForPayout, payoutWithoutRequest)).toBe(0)
  })
})
