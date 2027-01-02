/**
 * The invoice list and detail state the amount of the document. An aggregate PAYOUT invoice is
 * printed and signed for the sum of the linked incomes, while the PAYOUT row holds the payable, a
 * different number in a different currency.
 *
 * Real Postgres: the amount comes from a join on the active signature and a query over the linked
 * incomes, which a mocked Drizzle layer cannot run. Run:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:<port>/<scratch-db> \
 *     pnpm --filter @crm/api exec vitest run invoice-document-amount.integration.spec
 */
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { InvoiceListFilters, SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  documents,
  invoiceSignatures,
  payoutRequests,
  transactions,
  users,
} from '../database/schema'
import { withPeriodMonth } from '../finance/period-month.util'
import { resolveTransactionDate } from '../finance/transaction-date.util'
import { hasDatabaseUrl } from '../test/require-real-db'
import { InvoiceQueryService } from './invoice-query.service'

type NewTransaction = Parameters<typeof withPeriodMonth>[0]
type Currency = schema.Transaction['currency']

describe.skipIf(!hasDatabaseUrl())('invoice list and detail: the amount of the document', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  let invoices: InvoiceQueryService
  const queries: string[] = []

  const SENIOR_ID = randomUUID()
  const senior = { id: SENIOR_ID, role: 'SENIOR' } as SessionUser

  async function removeMoney(): Promise<void> {
    const own = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.createdBy, SENIOR_ID))
    const ids = own.map((row) => row.id)
    if (ids.length > 0) {
      await db.delete(invoiceSignatures).where(inArray(invoiceSignatures.transactionId, ids))
      await db.delete(transactions).where(inArray(transactions.id, ids))
    }
    await db.delete(documents).where(eq(documents.ownerId, SENIOR_ID))
    await db.delete(payoutRequests).where(eq(payoutRequests.seniorId, SENIOR_ID))
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema, logger: { logQuery: (query) => queries.push(query) } })
    await db.insert(users).values({
      id: SENIOR_ID,
      email: `${SENIOR_ID}@document-amount.test`,
      displayName: 'Document amount senior',
      role: 'SENIOR',
    })
    invoices = new InvoiceQueryService({ db } as unknown as DatabaseService)
  })

  beforeEach(removeMoney)

  afterAll(async () => {
    await removeMoney()
    await db.delete(users).where(eq(users.id, SENIOR_ID))
    await pool.end()
  })

  async function addTransaction(over: Partial<NewTransaction>): Promise<string> {
    const id = randomUUID()
    await db.insert(transactions).values(
      withPeriodMonth({
        id,
        type: 'SENIOR_INCOME',
        status: 'PAID',
        amount: '1000',
        currency: 'USD',
        receiverId: SENIOR_ID,
        createdBy: SENIOR_ID,
        txDate: resolveTransactionDate(null),
        ...over,
      } as NewTransaction),
    )
    return id
  }

  async function addDocument(): Promise<string> {
    const id = randomUUID()
    await db.insert(documents).values({
      id,
      ownerId: SENIOR_ID,
      category: 'INVOICE',
      name: 'invoice.pdf',
      s3Key: `document-amount/${id}.pdf`,
      sizeBytes: 10,
      mimeType: 'application/pdf',
      uploadedBy: SENIOR_ID,
    })
    return id
  }

  /** A paid payout with an invoice: payable 740 USDT, whatever the incomes are. */
  async function addPayout(
    incomes: Array<{ amount: string; currency: Currency; type?: 'DROP_INCOME' }>,
  ): Promise<{ payoutId: string; incomeIds: string[] }> {
    const payoutRequestId = randomUUID()
    await db.insert(payoutRequests).values({
      id: payoutRequestId,
      seniorId: SENIOR_ID,
      incomeAmount: '1000',
      payableAmount: '740',
      contractAddress: `0x${'1'.repeat(40)}`,
      status: 'PAID',
    })
    const incomeIds: string[] = []
    for (const income of incomes)
      incomeIds.push(await addTransaction({ ...income, payoutRequestId }))
    const payoutId = await addTransaction({
      type: 'PAYOUT',
      amount: '740',
      currency: 'USDT',
      senderId: SENIOR_ID,
      receiverId: null,
      payoutRequestId,
      invoiceDocumentId: await addDocument(),
    })
    return { payoutId, incomeIds }
  }

  async function sign(
    transactionId: string,
    over: Partial<typeof invoiceSignatures.$inferInsert> = {},
  ): Promise<void> {
    await db.insert(invoiceSignatures).values({
      transactionId,
      signerRole: 'COUNTERPARTY',
      signerId: SENIOR_ID,
      pdfHash: 'a'.repeat(64),
      method: 'MANUAL_CLICK',
      ...over,
    })
  }

  /** What the list and the detail say about one invoice: they must say the same. */
  async function shown(transactionId: string, filters: InvoiceListFilters = {}) {
    const list = await invoices.listInvoices(senior, filters)
    const listed = list.filter((item) => item.transactionId === transactionId)
    expect(listed).toHaveLength(1)
    const { amount, currency, status } = await invoices.getInvoice(senior, transactionId)
    expect(listed[0]).toMatchObject({ amount, currency, status })
    return { amount, currency, status }
  }

  it('an unsigned payout invoice shows the sum of its linked incomes', async () => {
    const { payoutId } = await addPayout([
      { amount: '1000.123456', currency: 'USD' },
      { amount: '500', currency: 'USD', type: 'DROP_INCOME' },
    ])
    expect(await shown(payoutId, { status: 'PENDING', type: 'SENIOR_INCOME' })).toEqual({
      amount: '1500.123456',
      currency: 'USD',
      status: 'PENDING',
    })
  })

  it('a deleted income is not part of the sum', async () => {
    const { payoutId, incomeIds } = await addPayout([
      { amount: '1000', currency: 'USD' },
      { amount: '500', currency: 'USD' },
    ])
    await db
      .update(transactions)
      .set({ deletedAt: new Date() })
      .where(eq(transactions.id, incomeIds[1]!))
    expect(await shown(payoutId)).toMatchObject({ amount: '1000.000000', currency: 'USD' })
  })

  it('a signed payout invoice keeps the signed amount when a linked income changes', async () => {
    const { payoutId, incomeIds } = await addPayout([{ amount: '1000', currency: 'USD' }])
    await sign(payoutId, { amountSnapshot: '1000', currencySnapshot: 'USD' })
    await db
      .update(transactions)
      .set({ amount: '5', currency: 'EUR' })
      .where(eq(transactions.id, incomeIds[0]!))
    expect(await shown(payoutId, { status: 'SIGNED' })).toEqual({
      amount: '1000.000000',
      currency: 'USD',
      status: 'SIGNED',
    })
  })

  it('a signature without a stored amount falls back to the linked incomes', async () => {
    const { payoutId } = await addPayout([{ amount: '1000', currency: 'USD' }])
    await sign(payoutId)
    expect(await shown(payoutId)).toEqual({
      amount: '1000.000000',
      currency: 'USD',
      status: 'SIGNED',
    })
  })

  it('a voided signature and a company signature do not supply the amount', async () => {
    const { payoutId } = await addPayout([{ amount: '1000', currency: 'USD' }])
    await sign(payoutId, {
      amountSnapshot: '999',
      currencySnapshot: 'EUR',
      voidedAt: new Date(),
    })
    await sign(payoutId, {
      signerRole: 'COMPANY',
      method: 'AUTO_COMPANY',
      amountSnapshot: '888',
      currencySnapshot: 'UAH',
    })
    expect(await shown(payoutId)).toEqual({
      amount: '1000.000000',
      currency: 'USD',
      status: 'PENDING',
    })
  })

  it.each(['SALARY', 'SENIOR_INCOME'] as const)(
    'a %s invoice shows its own amount',
    async (type) => {
      const id = await addTransaction({
        type,
        amount: '1234.5',
        currency: 'UAH',
        invoiceDocumentId: await addDocument(),
      })
      expect(await shown(id, { type })).toEqual({
        amount: '1234.500000',
        currency: 'UAH',
        status: 'PENDING',
      })
    },
  )

  it('a payout with no linked income and no signature has no amount, never the payable', async () => {
    const { payoutId } = await addPayout([])
    expect(await shown(payoutId)).toEqual({ amount: null, currency: null, status: 'PENDING' })
  })

  it('a payout without a payout request has no amount', async () => {
    const id = await addTransaction({
      type: 'PAYOUT',
      amount: '740',
      currency: 'USDT',
      senderId: SENIOR_ID,
      receiverId: null,
      invoiceDocumentId: await addDocument(),
    })
    expect(await shown(id)).toMatchObject({ amount: null, currency: null })
  })

  it('the list runs the same number of queries for one payout and for five, each with its own sum', async () => {
    const countQueries = async () => {
      queries.length = 0
      const list = await invoices.listInvoices(senior, {})
      return { count: queries.length, amounts: list.map((item) => item.amount).sort() }
    }
    await addPayout([{ amount: '1', currency: 'USD' }])
    const one = await countQueries()
    for (const amount of ['2', '3', '4', '5']) await addPayout([{ amount, currency: 'USD' }])
    const five = await countQueries()

    expect(one.amounts).toEqual(['1.000000'])
    expect(five.amounts).toEqual(['1.000000', '2.000000', '3.000000', '4.000000', '5.000000'])
    expect(one.count).toBeGreaterThan(0)
    expect(five.count).toBe(one.count)
  })
})
