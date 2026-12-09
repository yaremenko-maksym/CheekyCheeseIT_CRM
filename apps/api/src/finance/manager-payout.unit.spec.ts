/**
 * Manager-role plan PR 7b part 3 (item 3, AC 7): an ADMIN books a `MANAGER_PAYOUT` to a MANAGER.
 * The service body refuses every other role on its own (the route guard is not the only check),
 * locks the recipient row `FOR SHARE` and books one PAID row from the paying ADMIN. The real-DB
 * proof is `manager-payout.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { describe, expect, it, vi } from 'vitest'
import { HttpException, type ExecutionContext } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'
import type { Role, SessionUser } from '@crm/shared'
import { RolesGuard } from '../common/guards/roles.guard'
import { computeInHand } from './holding'
import { TransactionEntryService } from './transaction-entry.service'
import { TransactionsController } from './transactions.controller'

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
  seniorSharePercent: 0,
}
const MANAGER_ID = 'manager-1'
const RECEIPT = { receiptExternalUrl: 'https://etherscan.io/tx/0xabc' }
const BODY = { receiverId: MANAGER_ID, amount: 250, txDate: '2026-12-05', ...RECEIPT }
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
  const dbtx = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: async (mode: string) => {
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
  const db = { db: { transaction } }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new TransactionEntryService(db as never, lifecycle as never)
  return { svc, inserted, lockModes, transaction, lifecycle, db }
}

describe('TransactionEntryService.createManagerPayout (PR 7b part 3, item 3)', () => {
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

  it('books one PAID MANAGER_PAYOUT from the paying ADMIN, the recipient locked FOR SHARE', async () => {
    const { svc, inserted, lockModes, lifecycle } = make()
    await expect(svc.createManagerPayout(BODY, ADMIN)).resolves.toEqual({ id: 'tx-1' })
    expect(lockModes).toEqual(['share'])
    expect(inserted).toEqual([
      {
        type: 'MANAGER_PAYOUT',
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
      svc.createManagerPayout({ receiverId: MANAGER_ID, amount: 5, txDate: '2026-12-05' }, ADMIN),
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
