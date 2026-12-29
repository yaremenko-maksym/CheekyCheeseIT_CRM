/**
 * Manager-role plan PR 7b part 3 (item 3, AC 7): an ADMIN books a `MANAGER_PAYOUT` to a MANAGER.
 * The service body refuses every other role on its own (the route guard is not the only check),
 * locks the recipient row `FOR SHARE` and books one PAID row from the paying ADMIN. The real-DB
 * proof is `manager-payout.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpException, type ExecutionContext } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'
import type { Role, SessionUser } from '@crm/shared'
import { RolesGuard } from '../common/guards/roles.guard'
import { computeInHand } from './holding'
import { TransactionEntryService } from './transaction-entry.service'
import { TransactionsController } from './transactions.controller'
import type { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'

const bindMock = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: bindMock,
}))

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@x.com',
  avatarUrl: null,
  locale: 'uk',
  seniorSharePercent: 0,
}
const MANAGER_ID = 'manager-1'
const RECEIPT = {
  receiptExternalUrl:
    'https://etherscan.io/tx/0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
}
const KEY = 'a0000000-0000-4000-8000-000000000529'
const BODY = {
  idempotencyKey: KEY,
  receiverId: MANAGER_ID,
  amount: 250,
  txDate: '2026-12-05',
  ...RECEIPT,
}
const NOT_FOUND = { response: { code: 'USER_NOT_FOUND' }, status: 404 }
const NOT_MANAGER = {
  response: { code: 'FINANCE_MANAGER_PAYOUT_RECIPIENT_NOT_MANAGER' },
  status: 400,
}
const ARCHIVED = { response: { code: 'FINANCE_TRANSFER_RECEIVER_ARCHIVED' }, status: 400 }
const LEGACY = { response: { code: 'FINANCE_MANAGER_PAYOUT_LEGACY_PERIOD' }, status: 400 }

function make(recipient: unknown = { role: 'MANAGER', archivedAt: null }) {
  const inserted: Record<string, unknown>[] = []
  const lockModes: string[] = []
  const projections: unknown[] = []
  const dbtx = {
    select: (projection: unknown) => ({
      from: () => ({
        where: () => ({
          for: async (mode: string) => {
            projections.push(projection)
            lockModes.push(mode)
            return recipient === null ? [] : [recipient]
          },
        }),
      }),
    }),
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        inserted.push(row)
        return { returning: async () => [{ id: 'tx-1', ...row }] }
      },
    }),
  }
  const transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx))
  // No row under the key: every create here goes on to the write.
  const db = { db: { transaction, query: { transactions: { findFirst: async () => undefined } } } }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new TransactionEntryService(db as never, lifecycle as never)
  return { svc, inserted, lockModes, projections, transaction, lifecycle, db }
}

describe('TransactionEntryService.createManagerPayout (PR 7b part 3, item 3)', () => {
  // The date policy measures the backdating window from "now".
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'ACCOUNTANT'] as Role[])(
    'the service body refuses a %s caller with the guard bypassed, before any read',
    async (role) => {
      const { svc, transaction } = make()
      await expect(svc.createManagerPayout(BODY, { ...ADMIN, role })).rejects.toMatchObject({
        status: 403,
      })
      expect(transaction).not.toHaveBeenCalled()
    },
  )

  it('refuses a link with a malformed hash before the transaction', async () => {
    const { svc, transaction } = make()
    const receiptExternalUrl = 'https://etherscan.io/tx/0xabc'
    await expect(
      svc.createManagerPayout({ ...BODY, receiptExternalUrl }, ADMIN),
    ).rejects.toMatchObject({ status: 400, response: { code: 'FINANCE_TX_HASH_INVALID' } })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('books one PAID MANAGER_PAYOUT from the paying ADMIN, the recipient locked FOR SHARE', async () => {
    const { svc, inserted, lockModes, projections, lifecycle } = make()
    await expect(svc.createManagerPayout(BODY, ADMIN)).resolves.toEqual({ id: 'tx-1' })
    expect(lockModes).toEqual(['share'])
    // the recipient checks read exactly these two columns
    expect(Object.keys(projections[0] as object).sort()).toEqual(['archivedAt', 'role'])
    expect(inserted).toEqual([
      {
        type: 'MANAGER_PAYOUT',
        idempotencyKey: KEY,
        status: 'PAID',
        amount: '250',
        currency: 'USDT',
        senderId: ADMIN.id,
        receiverId: MANAGER_ID,
        receiptDocumentId: null,
        receiptExternalUrl: RECEIPT.receiptExternalUrl,
        notes: null,
        txDate: new Date('2026-12-05T00:00:00.000Z'),
        createdBy: ADMIN.id,
        periodMonth: '2026-12',
      },
    ])
    expect(lifecycle.afterTransactionCreated).toHaveBeenCalledWith(
      'tx-1',
      expect.objectContaining({ type: 'MANAGER_PAYOUT' }),
      ADMIN,
    )
    expect(bindMock).not.toHaveBeenCalled()
  })

  it('keeps the given currency, notes and a bound receipt document', async () => {
    const { svc, inserted } = make()
    bindMock.mockClear()
    await svc.createManagerPayout(
      {
        ...BODY,
        currency: 'UAH',
        receiptDocumentId: 'doc-1',
        notes: 'Dec',
        ...{ receiptExternalUrl: null },
      },
      ADMIN,
    )
    expect(bindMock).toHaveBeenCalledWith(expect.anything(), 'doc-1', ADMIN)
    expect(inserted[0]).toMatchObject({
      currency: 'UAH',
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      notes: 'Dec',
    })
  })

  it('re-checks the mandatory receipt in the service body (a bare USDT payout is refused)', async () => {
    const { svc, transaction } = make()
    await expect(
      svc.createManagerPayout(
        { idempotencyKey: KEY, receiverId: MANAGER_ID, amount: 5, txDate: '2026-12-05' },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400 })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('refuses a payout dated in a legacy period; December 2026 is the first allowed', async () => {
    const { svc, transaction } = make()
    await expect(
      svc.createManagerPayout({ ...BODY, txDate: '2026-11-30' }, ADMIN),
    ).rejects.toMatchObject(LEGACY)
    expect(transaction).not.toHaveBeenCalled()
    await expect(
      svc.createManagerPayout({ ...BODY, txDate: '2026-12-01' }, ADMIN),
    ).resolves.toEqual({ id: 'tx-1' })
  })

  it('asks for a reason outside the window, and records it in the write transaction', async () => {
    vi.setSystemTime(new Date('2027-02-10T10:00:00.000Z'))
    const refused = make()
    await expect(refused.svc.createManagerPayout(BODY, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED' },
      status: 400,
    })
    expect(refused.inserted).toHaveLength(0)

    const { svc, inserted } = make()
    await svc.createManagerPayout({ ...BODY, backdateReason: 'late statement' }, ADMIN)
    expect(inserted).toHaveLength(2)
    expect(inserted[1]).toEqual({
      actorId: ADMIN.id,
      targetId: 'tx-1',
      action: 'TX_DATE_BACKDATED',
      metadata: { txDate: '2026-12-05', backdateReason: 'late statement' },
    })
  })

  it('refuses a payout dated in the future', async () => {
    const { svc, inserted } = make()
    await expect(
      svc.createManagerPayout({ ...BODY, txDate: '2026-12-11' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_IN_FUTURE' }, status: 400 })
    expect(inserted).toHaveLength(0)
  })

  it.each([
    ['an unknown recipient', null, NOT_FOUND],
    ['a recipient who is not a MANAGER', { role: 'SENIOR', archivedAt: null }, NOT_MANAGER],
    ['an ADMIN recipient', { role: 'ADMIN', archivedAt: null }, NOT_MANAGER],
    ['an archived MANAGER', { role: 'MANAGER', archivedAt: new Date() }, ARCHIVED],
  ])('refuses %s and books nothing', async (_label, recipient, refusal) => {
    const { svc, inserted, lifecycle } = make(recipient)
    await expect(svc.createManagerPayout(BODY, ADMIN)).rejects.toMatchObject(refusal)
    expect(inserted).toEqual([])
    expect(lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('the booked row moves the manager in hand up once and the ADMIN down once', async () => {
    const { svc, inserted } = make()
    await svc.createManagerPayout(BODY, ADMIN)
    const row = { id: 'tx-1', fundingSource: null, ...inserted[0] }
    const db = {
      select: () => ({ from: () => ({ where: async () => [row] }) }),
    }
    const nbu = { getRatesForDays: vi.fn(async () => new Map()) }
    const live = { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-12-09' }
    const rates = { nbu, live } as never
    await expect(computeInHand(db as never, MANAGER_ID, rates)).resolves.toEqual({
      usd: 250,
      stale: false,
    })
    await expect(computeInHand(db as never, ADMIN.id, rates)).resolves.toEqual({
      usd: -250,
      stale: false,
    })
  })
})

describe('POST /transactions/manager-payout: the route guard admits ADMIN only', () => {
  const decide = (role: Role): 'allow' | number => {
    const handler = (TransactionsController.prototype as unknown as Record<string, unknown>)[
      'createManagerPayout'
    ]
    const ctx = {
      getHandler: () => handler,
      getClass: () => TransactionsController,
      switchToHttp: () => ({ getRequest: () => ({ user: { id: 'u-1', role } }) }),
    } as unknown as ExecutionContext
    try {
      return new RolesGuard(new Reflector()).canActivate(ctx) ? 'allow' : 0
    } catch (e) {
      if (e instanceof HttpException) return e.getStatus()
      throw e
    }
  }

  it('mounts RolesGuard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TransactionsController)).toContain(RolesGuard)
  })

  it.each(['ADMIN', 'MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'ACCOUNTANT'] as Role[])(
    '%s',
    (role) => {
      expect(decide(role)).toBe(role === 'ADMIN' ? 'allow' : 403)
    },
  )
})

describe('manager-payout delegation (PR 7b part 3)', () => {
  it('the controller parses the body, defaults the currency and passes the caller', async () => {
    const createManagerPayout = vi.fn().mockResolvedValue({ id: 'tx-1' })
    const ctrl = new TransactionsController({
      createManagerPayout,
    } as unknown as TransactionsService)
    const body = { ...BODY, receiverId: '7b3a0000-0000-4000-8000-000000000001' }
    await expect(ctrl.createManagerPayout(body, ADMIN)).resolves.toEqual({ id: 'tx-1' })
    expect(createManagerPayout).toHaveBeenCalledWith(
      expect.objectContaining({ receiverId: body.receiverId, amount: 250, currency: 'USDT' }),
      ADMIN,
    )
    expect(() => ctrl.createManagerPayout({ ...body, amount: -1 }, ADMIN)).toThrow()
    expect(createManagerPayout).toHaveBeenCalledTimes(1)
  })

  it('the facade books through the entry service, then reads the row back', async () => {
    const svc = makeTransactionsService({ db: {} as never })
    const book = vi.fn().mockResolvedValue({ id: 'tx-1' })
    ;(svc as unknown as { entry: { createManagerPayout: typeof book } }).entry.createManagerPayout =
      book
    const findOne = vi.spyOn(svc, 'findOne').mockResolvedValue({ id: 'tx-1' } as never)
    await expect(svc.createManagerPayout(BODY, ADMIN)).resolves.toEqual({ id: 'tx-1' })
    expect(book).toHaveBeenCalledWith(BODY, ADMIN)
    expect(findOne).toHaveBeenCalledWith('tx-1', ADMIN)
  })
})
