import { QueryClient } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { UnknownOutcomeError } from '../row-writes'
import { refreshAfterFailedPayout, refreshPayoutQueries } from './refresh-payout'

const isStale = (qc: QueryClient, key: unknown[]) => qc.getQueryState(key)?.isInvalidated

describe('refreshPayoutQueries', () => {
  it.each([
    ['the list of a profile', ['profile-transactions', 'u1', 'ADMIN']],
    ['the total of a profile', ['profile-total-earned', 'u1']],
    ['the documents', ['documents', { ownerId: 'u1' }]],
    ['the invoices', ['invoices', { page: 1 }]],
    ['the rows of a DROP', ['drop', 'incomes']],
    ['the active transactions of the dashboard', ['admin', 'summary']],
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

it('reads every view once', () => {
  const qc = new QueryClient()
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  refreshPayoutQueries(qc)
  const keys = invalidate.mock.calls.map(([filter]) => JSON.stringify(filter?.queryKey))
  expect(new Set(keys).size).toBe(keys.length)
  expect(keys).toHaveLength(13)
})

describe('after a confirmation that did not land', () => {
  const refused = new AxiosError('x', undefined, undefined, undefined, {
    status: 409,
  } as AxiosResponse)

  it.each([
    ['a refusal', refused, true],
    ['no answer: it may have landed', new UnknownOutcomeError('x'), true],
    ['nothing was sent', new Error('offline'), false],
  ])('%s: read again %#', (_name, error, isRead) => {
    const qc = new QueryClient()
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    refreshAfterFailedPayout(error, qc)
    expect(invalidate).toHaveBeenCalledTimes(isRead ? 13 : 0)
  })
})
