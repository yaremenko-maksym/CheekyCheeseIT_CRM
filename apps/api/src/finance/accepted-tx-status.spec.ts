import { describe, expect, it } from 'vitest'
import { transactionStatusEnum } from '../database/schema'
import { ACCEPTED_TX_STATUSES, TX_STATUS_ACCEPTED, isProfitCountable } from './accepted-tx-status'

const ALL_STATUSES = transactionStatusEnum.enumValues

describe('TX_STATUS_ACCEPTED (manager-role design §4.2)', () => {
  it('classifies every transaction_status enum value, and nothing else', () => {
    // A value added to the enum later must be classified here on purpose: the
    // Record type fails the build, and this test fails if the table is widened by a cast.
    expect(Object.keys(TX_STATUS_ACCEPTED).sort()).toEqual([...ALL_STATUSES].sort())
    for (const status of ALL_STATUSES) {
      expect(typeof TX_STATUS_ACCEPTED[status], status).toBe('boolean')
    }
  })

  it.each([
    ['PENDING', false],
    ['VALIDATED', true],
    ['PENDING_PAYMENT', true],
    ['REJECTED', false],
    ['PAID', true],
    ['LOCKED', false],
    ['PENDING_CASH_CONFIRM', false],
  ] as const)('%s is accepted: %s', (status, accepted) => {
    expect(TX_STATUS_ACCEPTED[status]).toBe(accepted)
  })

  it('ACCEPTED_TX_STATUSES is exactly VALIDATED, PENDING_PAYMENT, PAID in enum order', () => {
    expect(ACCEPTED_TX_STATUSES).toEqual(['VALIDATED', 'PENDING_PAYMENT', 'PAID'])
  })
})

describe('isProfitCountable', () => {
  it.each(ALL_STATUSES.map((s) => [s] as const))(
    '%s, not deleted: counts exactly when accepted',
    (status) => {
      expect(isProfitCountable({ status, deletedAt: null })).toBe(TX_STATUS_ACCEPTED[status])
    },
  )

  it.each(ALL_STATUSES.map((s) => [s] as const))('%s, soft-deleted: never counts', (status) => {
    expect(isProfitCountable({ status, deletedAt: new Date('2026-11-15T00:00:00Z') })).toBe(false)
  })

  it('REJECTED never counts', () => {
    expect(isProfitCountable({ status: 'REJECTED', deletedAt: null })).toBe(false)
  })
})
