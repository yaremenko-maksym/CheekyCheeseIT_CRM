/**
 * PR #1637 review: a receipt file already bound to another transaction is refused by
 * `uq_transactions_receipt_document_id`. Every write that can carry a file receipt answers that
 * with 409 `FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND`, not a raw 500. A keyed create looks its
 * winner up first: a retry of the same key that trips the receipt index is still a replay.
 * The keyed creates (expense, admin income, admin transfer, manager payout): `transaction-create-replay.routes.unit.spec.ts`.
 */
import { HttpException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import { isReceiptAlreadyBound, rethrowReceiptAlreadyBound } from './receipt.util'
import { SeniorDropIncomeService } from './senior-drop-income.service'
import { TransactionEntryService } from './transaction-entry.service'

vi.mock('./manager-share-snapshot.util', () => ({
  NO_MANAGER: { managerId: null, managerSharePercent: null, managerSharePercentSource: null },
  resolveManagerShareSnapshot: vi.fn(async () => ({})),
}))

const violation = (constraint: string) =>
  Object.assign(new Error('duplicate key'), { code: '23505', constraint })
// drizzle-orm wraps the driver error: the constraint sits on `cause`.
const wrapped = (constraint: string) =>
  Object.assign(new Error('Failed query'), { cause: violation(constraint) })
const BOUND = violation('uq_transactions_receipt_document_id')
const OTHER = violation('uq_something_else')
const DOC = 'd0000000-0000-4000-8000-000000000001'
const KEY = 'a0000000-0000-4000-8000-000000000001'

function session(role: SessionUser['role'], id: string): SessionUser {
  return {
    id,
    role,
    displayName: role,
    email: `${id}@test.spec`,
    avatarUrl: null,
    locale: 'uk',
    seniorSharePercent: 0,
  }
}
const ADMIN = session('ADMIN', 'admin-1')
const SENIOR = session('SENIOR', 'senior-1')
const DROP = session('DROP', 'drop-1')

async function expectBound(run: () => Promise<unknown>) {
  const err = await captureRejection(run)
  expect(err).toBeInstanceOf(HttpException)
  expect((err as HttpException).getStatus()).toBe(409)
  expect((err as HttpException).getResponse()).toMatchObject({
    code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND',
  })
}

describe('isReceiptAlreadyBound / rethrowReceiptAlreadyBound', () => {
  it('names the receipt index only, found through the cause chain', () => {
    expect(isReceiptAlreadyBound(BOUND)).toBe(true)
    expect(isReceiptAlreadyBound(wrapped('uq_transactions_receipt_document_id'))).toBe(true)
    expect(isReceiptAlreadyBound(OTHER)).toBe(false)
    expect(isReceiptAlreadyBound(new Error('boom'))).toBe(false)
  })

  it('turns the receipt refusal into the 409 and passes anything else through', async () => {
    await expectBound(async () => rethrowReceiptAlreadyBound(BOUND))
    expect(() => rethrowReceiptAlreadyBound(OTHER)).toThrow(OTHER)
  })
})

describe('createManagerPayout: a file receipt bound elsewhere', () => {
  function make(writeError: Error) {
    const transaction = vi.fn(async () => {
      throw writeError
    })
    const db = {
      db: {
        transaction,
        query: {
          documents: {
            findFirst: vi.fn(async () => ({ id: DOC, category: 'RECEIPT', ownerId: ADMIN.id })),
          },
          // No row under the key: the write runs and the receipt index refuses it.
          transactions: { findFirst: vi.fn(async () => undefined) },
        },
      },
    }
    const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
    return { svc: new TransactionEntryService(db as never, lifecycle as never), lifecycle }
  }
  const body = {
    idempotencyKey: KEY,
    receiverId: 'manager-1',
    amount: 250,
    currency: 'USD',
    receiptDocumentId: DOC,
    txDate: '2026-12-05',
    backdateReason: 'late statement',
  }

  it('answers 409 ALREADY_BOUND and books nothing', async () => {
    const h = make(BOUND)
    await expectBound(() => h.svc.createManagerPayout(body, ADMIN))
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('rethrows any other unique violation as it is', async () => {
    const h = make(OTHER)
    expect(await captureRejection(() => h.svc.createManagerPayout(body, ADMIN))).toBe(OTHER)
  })
})

const PROJECT = {
  id: 'p-1',
  status: 'ACTIVE',
  paymentType: 'FOP',
  companyName: 'Co',
  seniorId: SENIOR.id,
  dropId: DROP.id,
  managerId: null,
  seniorSharePercentOverride: null,
  dropSharePercentOverride: null,
}

/** `lookups`: what each by-key read answers, in order; the last one repeats. */
function makeIncome(lookups: unknown[], writeError: Error, caller: SessionUser) {
  const queue = [...lookups]
  const lookup = vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]))
  const db = {
    db: {
      transaction: vi.fn(async () => {
        throw writeError
      }),
      query: {
        transactions: { findFirst: lookup },
        projects: { findFirst: vi.fn(async () => PROJECT) },
        users: {
          findFirst: vi.fn(async () => ({
            id: caller.id,
            role: caller.role,
            archivedAt: null,
            seniorSharePercent: 26,
            dropSharePercent: 10,
          })),
        },
        teamMembers: { findMany: vi.fn(async () => []) },
        documents: {
          findFirst: vi.fn(async () => ({ id: DOC, category: 'RECEIPT', ownerId: caller.id })),
        },
      },
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  return { svc: new SeniorDropIncomeService(db as never, lifecycle as never), lookup }
}

const INCOME_ROUTES = [
  {
    route: 'createSeniorIncome',
    caller: SENIOR,
    create: (s: SeniorDropIncomeService, d: never) => s.createSeniorIncome(d, SENIOR),
  },
  {
    route: 'createDropIncome',
    caller: DROP,
    create: (s: SeniorDropIncomeService, d: never) => s.createDropIncome(d, DROP),
  },
]
const INCOME = {
  projectId: 'p-1',
  amount: 100,
  currency: 'USD',
  idempotencyKey: KEY,
  receiptDocumentId: DOC,
}

describe.each(INCOME_ROUTES)('$route: the receipt index refused the insert', (r) => {
  it('the winner of the same key is replayed', async () => {
    const h = makeIncome([undefined, { id: 'tx-1' }], BOUND, r.caller)
    expect(await r.create(h.svc, INCOME as never)).toEqual({ id: 'tx-1' })
  })

  it('no row under the key: the receipt is bound elsewhere, 409', async () => {
    const h = makeIncome([undefined], BOUND, r.caller)
    await expectBound(() => r.create(h.svc, INCOME as never))
    // The second lookup ran: a winner under the same key would have been replayed instead.
    expect(h.lookup).toHaveBeenCalledTimes(2)
  })

  // What made the refusal true can be younger than the twin that booked this very row.
  it('a refusal inside the transaction asks for the row first', async () => {
    const refusal = new HttpException('refused', 400)
    const twin = makeIncome([undefined, { id: 'tx-1' }], refusal, r.caller)
    expect(await r.create(twin.svc, INCOME as never)).toEqual({ id: 'tx-1' })

    const alone = makeIncome([undefined], refusal, r.caller)
    expect(await captureRejection(() => r.create(alone.svc, INCOME as never))).toBe(refusal)
    expect(alone.lookup).toHaveBeenCalledTimes(2)
  })

  it('any other index is rethrown, never looked up as a replay', async () => {
    const h = makeIncome([undefined, { id: 'tx-1' }], OTHER, r.caller)
    expect(await captureRejection(() => r.create(h.svc, INCOME as never))).toBe(OTHER)
    expect(h.lookup).toHaveBeenCalledTimes(1)
  })
})
