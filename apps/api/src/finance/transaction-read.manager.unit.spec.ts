/**
 * Owner Q3 (2026-11-30, PR #1551 item 11): a MANAGER opens one transaction only when it is an income
 * row of his own project, and then gets the stripped view. Everything else is 403; a deleted row
 * stays 404 (visibility runs first).
 */
import { ForbiddenException } from '@nestjs/common'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { getManagerProjectIds } from '../common/manager-scope'
import type * as schema from '../database/schema'
import { loadTransactionForViewer } from './transaction-read.util'

vi.mock('../common/manager-scope', () => ({ getManagerProjectIds: vi.fn() }))

const manager = { id: 'mgr-1', role: 'MANAGER' } as unknown as SessionUser

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'tx-1',
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    amount: '10',
    projectId: 'p-1',
    senderId: 'sen-1',
    receiverId: 'other-1',
    senderLabel: 'Client',
    receiverLabel: null,
    fundingSource: null,
    notes: 'private',
    txHash: '0xabc',
    deletedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    payoutRequestId: 'pr-1',
    payoutRequest: { seniorId: 'sen-1', incomeAmount: '10', payableAmount: '7' },
    sender: { displayName: 'Sen', role: 'SENIOR' },
    receiver: { displayName: 'Other', role: 'SENIOR' },
    project: { name: 'P' },
    ...over,
  }
}

function stubDb(txRow: unknown) {
  const findFirst = vi.fn().mockResolvedValueOnce(txRow)
  const db = { query: { transactions: { findFirst } } } as unknown as NodePgDatabase<typeof schema>
  return { db, findFirst }
}

describe('loadTransactionForViewer — MANAGER', () => {
  beforeEach(() => {
    vi.mocked(getManagerProjectIds).mockReset()
    vi.mocked(getManagerProjectIds).mockResolvedValue(['p-1'])
  })

  it.each(['SENIOR_INCOME', 'DROP_INCOME'])(
    'his project %s row: stripped view, no payout enrichment query',
    async (type) => {
      const { db, findFirst } = stubDb(row({ type }))
      const dto = await loadTransactionForViewer(db, 'tx-1', manager)
      expect(dto).toMatchObject({ id: 'tx-1', amount: '10', projectId: 'p-1' })
      expect(dto.notes).toBeNull()
      expect(dto.txHash).toBeNull()
      expect(dto.senderName).toBeNull()
      expect(dto.payoutRequest).toBeNull()
      expect(findFirst).toHaveBeenCalledTimes(1)
      expect(vi.mocked(getManagerProjectIds)).toHaveBeenCalledWith({ db }, 'mgr-1')
    },
  )

  it('the detail view carries exactly the allowlisted fields (any other key is null)', async () => {
    const { db } = stubDb(
      row({
        currency: 'USD',
        originalAmount: '9',
        originalCurrency: 'EUR',
        exchangeRate: '1.1',
        salaryMonth: '2026-10',
        txDate: new Date('2026-10-15T00:00:00.000Z'),
        validatedAt: new Date('2026-10-16T00:00:00.000Z'),
        validatedBy: 'adm-1',
        createdBy: 'adm-1',
        dropCascadeOrigin: true,
        receiptDocumentId: 'doc-1',
        seniorSharePercent: 30,
      }),
    )
    const dto = await loadTransactionForViewer(db, 'tx-1', manager)
    const shown = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== null))
    expect(shown).toEqual({
      id: 'tx-1',
      type: 'SENIOR_INCOME',
      status: 'VALIDATED',
      amount: '10',
      currency: 'USD',
      originalAmount: '9',
      originalCurrency: 'EUR',
      exchangeRate: '1.1',
      projectId: 'p-1',
      projectName: 'P',
      salaryMonth: '2026-10',
      txDate: '2026-10-15T00:00:00.000Z',
      validatedAt: '2026-10-16T00:00:00.000Z',
      isDateLocked: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    })
  })

  it.each(['SALARY', 'PAYOUT', 'PAYOUT_ADMIN', 'EXPENSE', 'ADMIN_INCOME'])(
    'a %s row of his project is 403',
    async (type) => {
      const { db } = stubDb(row({ type }))
      await expect(loadTransactionForViewer(db, 'tx-1', manager)).rejects.toBeInstanceOf(
        ForbiddenException,
      )
    },
  )

  it('an income row of a foreign project is 403', async () => {
    const { db } = stubDb(row({ projectId: 'p-other' }))
    await expect(loadTransactionForViewer(db, 'tx-1', manager)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })

  it('a row with no project is 403', async () => {
    const { db } = stubDb(row({ projectId: null }))
    await expect(loadTransactionForViewer(db, 'tx-1', manager)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })

  it('a deleted row of his project stays 404', async () => {
    const { db } = stubDb(row({ deletedAt: new Date() }))
    await expect(loadTransactionForViewer(db, 'tx-1', manager)).rejects.toMatchObject({
      status: 404,
    })
  })
})
