import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { refreshPayoutQueries } from './refresh-payout'

const isStale = (qc: QueryClient, key: unknown[]) => qc.getQueryState(key)?.isInvalidated

describe('refreshPayoutQueries', () => {
  it.each([
    ['the list of a profile', ['profile-transactions', 'u1', 'ADMIN']],
    ['the total of a profile', ['profile-total-earned', 'u1']],
    ['the documents', ['documents', { ownerId: 'u1' }]],
    ['the invoices', ['invoices', { page: 1 }]],
  ])('reads %s again', (_label, key) => {
    const qc = new QueryClient()
    qc.setQueryData(key, [])
    refreshPayoutQueries(qc)
    expect(isStale(qc, key)).toBe(true)
  })

  it('leaves other data alone', () => {
    const qc = new QueryClient()
    qc.setQueryData(['projects'], [])
    refreshPayoutQueries(qc)
    expect(isStale(qc, ['projects'])).toBe(false)
  })
})
