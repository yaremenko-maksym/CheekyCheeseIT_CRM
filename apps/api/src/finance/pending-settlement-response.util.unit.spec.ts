import { ForbiddenException, HttpStatus, NotFoundException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { PendingObligationDto, TransactionDto } from '@crm/shared'
import type { Transaction } from '../database/schema'
import { apiError } from '../common/api-error'
import { toTransactionDto } from './pending-settlement-mapper.util'
import { settleResponseFor } from './pending-settlement-response.util'

/**
 * Fix round 9 (SO8 SO-2 / SR-L-1, SO8 SO-3 / QA-MED-1 / SR-M-1): the settle response a
 * MANAGER gets. The obligation carries no party ids and no payout link; a settled row
 * the post-commit read-back refuses (403 / 404) is left out instead of turning a
 * committed settlement into an error. ADMIN keeps the full response.
 */

const OBLIGATION: PendingObligationDto = {
  id: 'ob-1',
  creditorUserId: 'senior-1',
  debtorType: 'ADMIN',
  debtorUserId: 'admin-1',
  sourceTransactionId: 'tx-src',
  closingTransactionId: 'tx-1',
  amount: '40.000000',
  currency: 'USDT',
  status: 'PAID',
  payoutRequestId: 'pr-1',
  createdAt: '2026-03-01T10:00:00.000Z',
  updatedAt: '2026-03-02T11:30:00.000Z',
}

const ROW = {
  id: 'tx-1',
  type: 'SENIOR_PAID',
  status: 'PAID',
  amount: '40.000000',
  currency: 'USDT',
  senderId: 'admin-1',
  receiverId: 'senior-1',
  createdBy: 'manager-1',
  createdAt: new Date('2026-03-02T11:30:00.000Z'),
  updatedAt: new Date('2026-03-02T11:30:00.000Z'),
} as unknown as Transaction

const MANAGER_VIEW = { id: 'tx-1', receiverId: null } as unknown as TransactionDto

function run(
  actorRole: 'ADMIN' | 'MANAGER',
  readForManager: (id: string) => Promise<TransactionDto>,
) {
  const warn = vi.fn()
  const result = settleResponseFor({
    actorRole,
    obligation: OBLIGATION,
    created: [ROW],
    readForManager,
    warn,
  })
  return { result, warn }
}

describe('settleResponseFor — ADMIN', () => {
  it('returns the obligation and the rows unchanged, without the MANAGER read-back', async () => {
    const read = vi.fn()
    const { result, warn } = run('ADMIN', read)
    await expect(result).resolves.toEqual({
      obligation: OBLIGATION,
      created: [toTransactionDto(ROW)],
    })
    expect(read).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('settleResponseFor — MANAGER', () => {
  it('nulls creditorUserId, debtorUserId and payoutRequestId and keeps the rest', async () => {
    const { result } = run('MANAGER', () => Promise.resolve(MANAGER_VIEW))
    const { obligation } = await result
    expect(obligation).toEqual({
      ...OBLIGATION,
      creditorUserId: null,
      debtorUserId: null,
      payoutRequestId: null,
    })
  })

  // Fix round 10 (SR-L-2): an allowlist, so a field the obligation DTO gains later never reaches him.
  it('copies only the allowlisted fields: a new obligation field never reaches him', async () => {
    const wider = { ...OBLIGATION, creditorName: 'Senior One' } as PendingObligationDto
    const { obligation } = await settleResponseFor({
      actorRole: 'MANAGER',
      obligation: wider,
      created: [],
      readForManager: vi.fn(),
      warn: vi.fn(),
    })
    expect(Object.keys(obligation).sort()).toEqual([
      'amount',
      'closingTransactionId',
      'createdAt',
      'creditorUserId',
      'currency',
      'debtorType',
      'debtorUserId',
      'id',
      'payoutRequestId',
      'sourceTransactionId',
      'status',
      'updatedAt',
    ])
  })

  it('returns each settled row as his read-back shows it', async () => {
    const read = vi.fn(() => Promise.resolve(MANAGER_VIEW))
    const { result, warn } = run('MANAGER', read)
    await expect(result).resolves.toMatchObject({ created: [MANAGER_VIEW] })
    expect(read).toHaveBeenCalledWith('tx-1')
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([
    ['403 (out of scope)', () => new ForbiddenException()],
    ['404 (not found)', () => apiError('FINANCE_TRANSACTION_NOT_FOUND', HttpStatus.NOT_FOUND)],
    ['404 (plain)', () => new NotFoundException()],
  ])('a read-back refused with %s gives created: [] and a warning', async (_label, makeErr) => {
    const { result, warn } = run('MANAGER', () => Promise.reject(makeErr()))
    const response = await result
    expect(response.created).toEqual([])
    expect(response.obligation.creditorUserId).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('ob-1')
  })

  it('rethrows any other read-back failure', async () => {
    const boom = new Error('db down')
    const { result, warn } = run('MANAGER', () => Promise.reject(boom))
    await expect(result).rejects.toBe(boom)
    expect(warn).not.toHaveBeenCalled()
  })

  it('rethrows an HTTP failure that is not a scope refusal', async () => {
    const conflict = apiError('FINANCE_MANAGER_RECEIPT_CHANGED', HttpStatus.CONFLICT)
    const { result } = run('MANAGER', () => Promise.reject(conflict))
    await expect(result).rejects.toBe(conflict)
  })
})
