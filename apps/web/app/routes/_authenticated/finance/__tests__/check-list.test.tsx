/** The fresh list of the check sheet: what is read, when it is trusted, and how its rows are tagged. */
import { act, renderHook, waitFor } from '@testing-library/react'
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get } }))

import { signedAmountOf, since, tagForLost, useCheckedList } from '../check-list'
import { tx } from './draft-fixtures'

const SENT = Date.parse('2026-12-20T10:00:00Z')
const at = (ms: number) => new Date(SENT + ms).toISOString()

describe('tagForLost', () => {
  const lost = [
    { t: SENT, amount: -100, currency: 'USD' },
    { t: SENT + 60_000, amount: 5, currency: 'EUR' },
  ]
  it.each([
    ['the money of a lost one, after it', {}, 'similar'],
    ['its money, five seconds before it', { createdAt: at(-5000) }, 'similar'],
    ['its money, before it', { createdAt: at(-5001) }, 'earlier'],
    ['its money, in another currency', { currency: 'EUR' }, 'new'],
    ['its number with the other sign', { type: 'ADMIN_INCOME' }, 'new'],
    [
      'the money of the later one, between the two',
      { type: 'ADMIN_INCOME', amount: '5', currency: 'EUR' },
      'new',
    ],
    [
      'the money of the later one, after it',
      { type: 'ADMIN_INCOME', amount: '5', currency: 'EUR', createdAt: at(60_000) },
      'similar',
    ],
  ] as const)('%s', (_what, over, tag) => {
    const row = tx(over)
    expect(tagForLost(row, lost, 0)).toEqual({ tx: row, tag })
    expect(tagForLost(row, lost, null).tag).toBe(tag)
  })

  it('reads the stamps on the server clock', () => {
    expect(tagForLost(tx({ createdAt: at(1000) }), lost, 60_000).tag).toBe('earlier')
  })
})

it('an income counts up, everything else down; the list starts five minutes before the send', () => {
  expect(signedAmountOf(tx({ type: 'DROP_INCOME' }))).toBe(100)
  expect(signedAmountOf(tx({ type: 'EXPENSE' }))).toBe(-100)
  expect(since(1_000_000)).toBe(700_000)
})

describe('useCheckedList', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: SENT, shouldAdvanceTime: true })
    get.mockReset().mockResolvedValue({ data: [], headers: {} })
  })
  afterEach(() => vi.useRealTimers())

  let qc: QueryClient
  const setup = (open = true, gateAt = SENT + 60_000) => {
    qc = new QueryClient()
    return renderHook((p) => useCheckedList(p.open, 'adm', gateAt), {
      initialProps: { open },
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    })
  }
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  it('reads the own records, newest first, and the clock of the server', async () => {
    const rows = [
      tx({ id: 'early', createdAt: at(0) }),
      tx({ id: 'foreign', createdBy: 'other', createdAt: at(1) }),
      tx({ id: 'late', createdAt: at(5000) }),
    ]
    get.mockResolvedValue({ data: rows, headers: { date: new Date(SENT + 90_000).toUTCString() } })
    const { result } = setup()
    await waitFor(() => expect(result.current.list).toBeDefined())
    expect(get).toHaveBeenCalledWith('/transactions')
    expect(result.current.list!.rows.map((r) => r.id)).toEqual(['late', 'early'])
    expect(Math.round(result.current.list!.offset! / 10_000)).toBe(9)
  })

  it('a response that hides its date gives no offset', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.list).toBeDefined())
    expect(result.current.list!.offset).toBeNull()
    get.mockResolvedValue({ data: [] })
    act(() => result.current.refetch())
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    expect(result.current.list!.offset).toBeNull()
  })

  it('a closed sheet reads nothing and has no clock', async () => {
    const { result } = setup(false)
    await pass(61_000)
    expect(get).not.toHaveBeenCalled()
    expect(result.current.isSettled).toBe(false)
  })

  it('a sheet mounted closed after the gate reads nothing', async () => {
    setup(false, SENT)
    await pass(2000)
    expect(get).not.toHaveBeenCalled()
  })

  it('closed again, its clock stops', async () => {
    const { rerender } = setup()
    await pass(10_000)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    rerender({ open: false })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is kept apart by person', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.list).toBeDefined())
    expect(qc.getQueryData(['transactions-check', 'adm'])).toBe(result.current.list)
  })

  it('a return to the tab or to the network reads nothing by itself', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.list).toBeDefined())
    try {
      act(() => focusManager.setFocused(false))
      act(() => focusManager.setFocused(true))
      act(() => onlineManager.setOnline(false))
      act(() => onlineManager.setOnline(true))
      await pass(1000)
      expect(get).toHaveBeenCalledTimes(1)
    } finally {
      focusManager.setFocused(undefined)
      onlineManager.setOnline(true)
    }
  })

  it('reads again exactly at the gate', async () => {
    vi.useFakeTimers({ now: SENT })
    setup(true, SENT + 2000)
    await pass(1999)
    expect(get).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('reads again by itself at the gate, and only then trusts the list', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.list).toBeDefined())
    expect(result.current.isSettled).toBe(false)
    await pass(30_000)
    expect(get).toHaveBeenCalledTimes(1)
    await pass(31_000)
    expect(get).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(result.current.isSettled).toBe(true))
  })

  it('a failed read hides the list and trusts nothing until one succeeds', async () => {
    const { result } = setup(true, SENT)
    await waitFor(() => expect(result.current.isSettled).toBe(true))
    get.mockRejectedValue(new Error('offline'))
    act(() => result.current.refetch())
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.list).toBeUndefined()
    expect(result.current.isSettled).toBe(false)
    get.mockResolvedValue({ data: [], headers: {} })
    act(() => result.current.refetch())
    await waitFor(() => expect(result.current.isSettled).toBe(true))
  })

  it('opened again after the gate it starts from the present time', async () => {
    const { result, rerender } = setup(false)
    await pass(61_000)
    rerender({ open: true })
    await waitFor(() => expect(result.current.isSettled).toBe(true))
  })
})
