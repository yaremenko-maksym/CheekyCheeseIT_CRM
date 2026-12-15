import { HttpException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import { AdminIncomeService } from './admin-income.service'
import { CompanyAccountService } from './company-account.service'
import { TransactionEntryService } from './transaction-entry.service'

// The advisory lock and the ledger SUM need Postgres; an empty pool refuses every company debit.
vi.mock('./company-account-balance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./company-account-balance')>()),
  lockCompanyAccount: vi.fn(async () => undefined),
  computeCompanyAccountBalanceFromLedger: vi.fn(async () => 0),
}))

const paramsOf = (where: unknown) => new PgDialect().sqlToQuery(where as never).params

/**
 * SR-M-3 (owner decision 2026-12-12): what each create route compares when its key comes back.
 * The services run with the real `findTransactionCreateReplay`; only the database is a double.
 * The same rules against real Postgres: `transactions.create.rbac.integration.spec.ts` and
 * `company-account.rbac.integration.spec.ts`.
 */
const KEY = 'a0000000-0000-4000-8000-000000000001'
const ADMIN = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const SENIOR = { id: 'senior-1', role: 'SENIOR', displayName: 'S' } as SessionUser
const HASH = `0x${'a'.repeat(64)}`
const LINK = `https://etherscan.io/tx/${HASH}`
const FILE = 'https://example.com/receipt/1'
const DAY = '2026-12-09'
const AT = new Date(`${DAY}T00:00:00.000Z`)

// The routes bound the submitted date by today, so the clock stands still next to `DAY`.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${DAY}T10:00:00.000Z`) })
})
afterEach(() => {
  vi.useRealTimers()
})

/** Every lookup by key answers with the next entry; the last one repeats. */
function make(lookups: unknown[], writeError?: Error, runTransaction = false) {
  const queue = [...lookups]
  const write = vi.fn(async () => {
    throw writeError ?? new Error('unexpected write')
  })
  const lookup = vi.fn(async (_query: { where: unknown }) =>
    queue.length > 1 ? queue.shift() : queue[0],
  )
  const consumedHash = vi.fn(async (): Promise<unknown> => undefined)
  const db = {
    query: {
      transactions: { findFirst: lookup },
      users: {
        findFirst: vi.fn(async () => ({ id: 'admin-2', role: 'ADMIN', archivedAt: null })),
      },
      projects: {
        findFirst: vi.fn(async () => ({
          id: 'p-1',
          seniorId: ADMIN.id,
          status: 'ACTIVE',
          paymentType: 'FOP',
          dropId: null,
          managerId: null,
        })),
      },
      documents: {
        findFirst: vi.fn(async () => ({ id: 'doc', category: 'RECEIPT', ownerId: ADMIN.id })),
      },
      companyAccount: {
        findFirst: vi.fn(async () => ({
          id: 'acc-1',
          walletAddress: `0x${'1'.repeat(40)}`,
          confirmationThreshold: 12,
          updatedAt: AT,
        })),
      },
      consumedTxHashes: { findFirst: consumedHash },
    },
    transaction: runTransaction ? async (cb: (tx: unknown) => unknown) => cb(db) : write,
    insert: () => ({ values: () => ({ returning: write }) }),
  }
  const service = { db } as never
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) } as never
  const etherscan = {
    verifyDeposit: vi.fn(async () => ({ toMatches: true, confirmed: false, confirmations: 1 })),
  } as never
  return {
    write,
    lookup,
    consumedHash,
    entry: new TransactionEntryService(service, lifecycle),
    income: new AdminIncomeService(service, {} as never, lifecycle),
    account: new CompanyAccountService(service, etherscan),
  }
}

type Make = ReturnType<typeof make>
type Data = Record<string, unknown>
const STORED = {
  id: 'tx-1',
  createdBy: ADMIN.id,
  deletedAt: null,
  // numeric(18,6) comes back as text: the submitted `10` equals it.
  amount: '10.000000',
  currency: 'USD',
  notes: null,
  receiptDocumentId: null,
  receiptExternalUrl: FILE,
  projectId: null,
  managerId: null,
  fundingSource: null,
  txDate: AT,
}
const SENT = {
  idempotencyKey: KEY,
  amount: 10,
  currency: 'USD',
  receiptExternalUrl: FILE,
  txDate: DAY,
}

// `beforeWrite`: what the reads before the write find (the deposit also looks its hash up).
// `otherWinner`: how the row that won a race differs from what the loser sent.
const ROUTES = [
  {
    route: 'expense',
    type: 'EXPENSE',
    noWinner: { message: 'duplicate key' },
    constraint: 'uq_transactions_expense_idempotency_key',
    beforeWrite: [undefined],
    otherWinner: { amount: '15.000000' },
    create: (h: Make, d: Data) => h.entry.createExpense(d as never, ADMIN),
    sent: { ...SENT, category: 'Hosting' },
    stored: {
      ...STORED,
      senderId: ADMIN.id,
      receiverLabel: 'Hosting',
      expenseCategory: 'OTHER',
      expenseScope: 'GENERAL',
    },
    other: {
      amount: 10.01,
      currency: 'EUR',
      category: 'Taxi',
      notes: 'other',
      receiptExternalUrl: 'https://example.com/receipt/2',
      txDate: '2026-12-08',
      expenseCategory: 'TAX',
      expenseScope: 'PROJECT',
      projectId: 'p-2',
      managerId: 'm-2',
    },
  },
  {
    route: 'admin income',
    type: 'ADMIN_INCOME',
    noWinner: { status: 400, response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } },
    constraint: 'uq_transactions_admin_income_idempotency_key',
    beforeWrite: [undefined],
    otherWinner: { amount: '15.000000' },
    create: (h: Make, d: Data) => h.income.createAdminIncome(d as never, ADMIN),
    sent: { ...SENT, projectId: 'p-1' },
    stored: { ...STORED, projectId: 'p-1', receiverId: ADMIN.id },
    other: {
      amount: 10.01,
      currency: 'EUR',
      projectId: 'p-2',
      receiverId: 'admin-2',
      notes: 'other',
      receiptExternalUrl: 'https://example.com/receipt/2',
      txDate: '2026-12-08',
    },
  },
  {
    route: 'admin transfer',
    type: 'ADMIN_TRANSFER',
    noWinner: { message: 'duplicate key' },
    constraint: 'uq_transactions_admin_transfer_idempotency_key',
    beforeWrite: [undefined],
    otherWinner: { amount: '15.000000' },
    create: (h: Make, d: Data) => h.entry.createAdminTransfer(d as never, ADMIN),
    sent: { ...SENT, receiverId: 'admin-2' },
    stored: { ...STORED, receiverId: 'admin-2' },
    other: {
      amount: 10.01,
      currency: 'EUR',
      receiverId: 'admin-3',
      notes: 'other',
      receiptExternalUrl: 'https://example.com/receipt/2',
      txDate: '2026-12-08',
    },
  },
  {
    route: 'company deposit',
    type: 'COMPANY_DEPOSIT',
    noWinner: { status: 400, response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } },
    constraint: 'uq_transactions_company_deposit_idempotency_key',
    beforeWrite: [undefined, undefined],
    otherWinner: { txHash: `0x${'c'.repeat(64)}` },
    create: (h: Make, d: Data) => h.account.submitDeposit(d as never, SENIOR),
    sent: { idempotencyKey: KEY, txHashOrLink: HASH, txDate: DAY },
    stored: {
      ...STORED,
      createdBy: SENIOR.id,
      currency: 'USDT',
      txHash: HASH,
      status: 'PENDING',
      createdAt: AT,
    },
    other: { txHashOrLink: `0x${'b'.repeat(64)}`, txDate: '2026-12-08' },
  },
]

async function expectMismatch(run: () => Promise<unknown>) {
  const err = await captureRejection(run)
  expect(err).toBeInstanceOf(HttpException)
  expect((err as HttpException).getStatus()).toBe(409)
  expect((err as HttpException).getResponse()).toMatchObject({
    code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
    reason: 'INTENT_MISMATCH',
    params: { reason: 'INTENT_MISMATCH' },
    existingTransactionId: 'tx-1',
  })
}

describe.each(ROUTES)('$route: a key that comes back', (r) => {
  const uniqueViolation = (constraint = r.constraint) =>
    Object.assign(new Error('duplicate key'), { code: '23505', constraint })

  it('replays the row for the same data and writes nothing', async () => {
    // One lookup, by the type and the key; anything read after it finds nothing.
    const h = make([r.stored, undefined])
    expect(await r.create(h, r.sent)).toMatchObject({ id: 'tx-1' })
    expect(h.write).not.toHaveBeenCalled()
    expect(h.lookup).toHaveBeenCalledTimes(1)
    expect(paramsOf(h.lookup.mock.calls[0]![0].where)).toEqual([r.type, KEY])
  })

  it('goes on to the write when no row holds the key', async () => {
    const h = make([undefined], new Error('write reached'))
    await expect(r.create(h, r.sent)).rejects.toThrow('write reached')
  })

  it('a unique violation with no row under the key is not answered as a replay', async () => {
    const h = make([undefined], uniqueViolation())
    const err = await captureRejection(() => r.create(h, r.sent))
    expect(err).toMatchObject(r.noWinner)
  })

  it('does not compare a date the caller did not submit', async () => {
    const h = make([{ ...r.stored, txDate: new Date('2026-12-01T10:00:00.000Z') }])
    expect(await r.create(h, { ...r.sent, txDate: null })).toMatchObject({ id: 'tx-1' })
  })

  it.each(Object.entries(r.other))('refuses another %s with 409', async (field, value) => {
    const h = make([r.stored])
    await expectMismatch(() => r.create(h, { ...r.sent, [field]: value }))
    expect(h.write).not.toHaveBeenCalled()
  })

  it('the loser of a race replays the winner only for the same data', async () => {
    const same = make([...r.beforeWrite, r.stored, undefined], uniqueViolation())
    expect(await r.create(same, r.sent)).toMatchObject({ id: 'tx-1' })

    const other = make([...r.beforeWrite, { ...r.stored, ...r.otherWinner }], uniqueViolation())
    await expectMismatch(() => r.create(other, r.sent))
    expect(other.write).toHaveBeenCalledTimes(1)
  })
})

describe.each(ROUTES.slice(0, 3))('$route: which unique index refused the insert', (r) => {
  const violation = (constraint: string) =>
    Object.assign(new Error('duplicate key'), { code: '23505', constraint })

  it('the receipt index: the winner of the same key is replayed', async () => {
    const h = make([undefined, r.stored], violation('uq_transactions_receipt_document_id'))
    expect(await r.create(h, r.sent)).toMatchObject({ id: 'tx-1' })
  })

  it('any other index is not a replay, even with a row under the key', async () => {
    const h = make([undefined, r.stored], violation('uq_something_else'))
    expect(await captureRejection(() => r.create(h, r.sent))).toMatchObject(r.noWinner)
    expect(h.lookup).toHaveBeenCalledTimes(1)
  })

  it('the receipt index with no row under the key: the receipt is bound elsewhere, 409', async () => {
    const h = make([undefined], violation('uq_transactions_receipt_document_id'))
    const err = await captureRejection(() => r.create(h, r.sent))
    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(409)
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND',
    })
    // The second lookup ran: a winner under the same key would have been replayed instead.
    expect(h.lookup).toHaveBeenCalledTimes(2)
  })
})

describe('admin income without a receiver', () => {
  const r = ROUTES[1]!

  // The project owner is credited, and the owner is the caller: that is what is compared.
  it('replays its own row, booked to the caller', async () => {
    const h = make([r.stored])
    expect(await r.create(h, r.sent)).toMatchObject({ id: 'tx-1' })
  })

  it('refuses a row under the key booked to another receiver with 409', async () => {
    const h = make([{ ...r.stored, receiverId: 'admin-2' }])
    await expectMismatch(() => r.create(h, r.sent))
    expect(h.write).not.toHaveBeenCalled()
  })
})

describe('a deposit whose row committed between the key lookup and the hash lookup', () => {
  const r = ROUTES[3]!

  it('replays the row under its own key', async () => {
    const h = make([undefined, r.stored, r.stored])
    expect(await r.create(h, r.sent)).toMatchObject({ id: 'tx-1' })
    expect(paramsOf(h.lookup.mock.calls[2]![0].where)).toEqual([r.type, KEY])
  })

  it('refuses another date with 409', async () => {
    const h = make([undefined, r.stored, r.stored])
    await expectMismatch(() => r.create(h, { ...r.sent, txDate: '2026-12-08' }))
  })

  it("refuses another creator's key with 403", async () => {
    const foreign = { ...r.stored, createdBy: 'senior-2' }
    const h = make([undefined, foreign, foreign])
    expect(await captureRejection(() => r.create(h, r.sent))).toMatchObject({ status: 403 })
  })

  it('a row that holds another key keeps the replay by hash', async () => {
    const h = make([undefined, { ...r.stored, id: 'tx-other' }, undefined])
    expect(await r.create(h, r.sent)).toMatchObject({ id: 'tx-other' })
    expect(h.write).not.toHaveBeenCalled()
  })
})

describe('a deposit whose hash got consumed after the first lookup', () => {
  const r = ROUTES[3]!

  it('replays the deposit that consumed it under the same key', async () => {
    const h = make([undefined, undefined, r.stored])
    h.consumedHash.mockResolvedValue({ id: 'claim-1' })
    expect(await r.create(h, r.sent)).toMatchObject({ id: 'tx-1' })
    expect(h.write).not.toHaveBeenCalled()
  })

  it('refuses the hash when another operation consumed it', async () => {
    const h = make([undefined])
    h.consumedHash.mockResolvedValue({ id: 'claim-1' })
    expect(await captureRejection(() => r.create(h, r.sent))).toMatchObject(r.noWinner)
    expect(h.write).not.toHaveBeenCalled()
  })
})

describe('expense from the company pool: the second lookup, under the account lock', () => {
  const sent = { ...SENT, category: 'Hosting', receiptExternalUrl: LINK }
  const body = { ...sent, fundingSource: 'COMPANY_ACCOUNT' }
  const stored = {
    ...ROUTES[0]!.stored,
    currency: 'USDT',
    receiptExternalUrl: LINK,
    fundingSource: 'COMPANY_ACCOUNT',
    // A company-funded expense has no personal sender; `null` is compared and matches.
    senderId: null,
  }

  it('replays a debit that committed while it waited, before the balance gate', async () => {
    const h = make([undefined, stored], undefined, true)
    expect(await ROUTES[0]!.create(h, body)).toEqual({ id: 'tx-1' })
    expect(h.write).not.toHaveBeenCalled()
  })

  it('refuses other data there too', async () => {
    const h = make([undefined, { ...stored, amount: '11.000000' }], undefined, true)
    await expectMismatch(() => ROUTES[0]!.create(h, body))
  })
})

describe('null against a stored value', () => {
  it.each([
    ['notes', 'kept'],
    ['receiptDocumentId', 'doc-9'],
    ['fundingSource', 'COMPANY_ACCOUNT'],
  ])('an expense sent without %s does not match a row that has it', async (column, value) => {
    const r = ROUTES[0]!
    const h = make([{ ...r.stored, [column]: value }])
    await expectMismatch(() => r.create(h, r.sent))
  })

  // SR-M-1: no payer means the caller pays; a row paid by someone else is another intent.
  it('an expense sent without a payer does not match a row another user paid', async () => {
    const r = ROUTES[0]!
    const h = make([{ ...r.stored, senderId: 'admin-2' }])
    await expectMismatch(() => r.create(h, r.sent))
  })

  it.each(ROUTES.slice(0, 3))('$route: another uploaded receipt is refused', async (r) => {
    const byFile = { receiptExternalUrl: null, receiptDocumentId: 'doc' }
    const same = make([{ ...r.stored, ...byFile }])
    expect(await r.create(same, { ...r.sent, ...byFile })).toMatchObject({ id: 'tx-1' })
    const other = make([{ ...r.stored, ...byFile, receiptDocumentId: 'doc-9' }])
    await expectMismatch(() => r.create(other, { ...r.sent, ...byFile }))
  })

  it('an expense sent from the company pool does not match a personal one', async () => {
    const r = ROUTES[0]!
    const h = make([{ ...r.stored, currency: 'USDT', receiptExternalUrl: LINK }])
    await expectMismatch(() =>
      r.create(h, { ...r.sent, receiptExternalUrl: LINK, fundingSource: 'COMPANY_ACCOUNT' }),
    )
  })

  it('an income sent to the company pool does not match a personal one', async () => {
    const r = ROUTES[1]!
    const h = make([{ ...r.stored, currency: 'USDT', receiptExternalUrl: LINK }])
    await expectMismatch(() =>
      r.create(h, { ...r.sent, receiptExternalUrl: LINK, receiverId: 'COMPANY_ACCOUNT' }),
    )
  })
})
