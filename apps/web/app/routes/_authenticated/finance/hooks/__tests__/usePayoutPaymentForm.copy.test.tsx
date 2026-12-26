/**
 * SOL-R2-L-1: «Скопійовано» belongs to the payout on screen. A late clipboard answer or the timer
 * of payout A must not touch payout B.
 */
import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../api', () => ({
  financeApi: { getPayoutRequest: () => new Promise(() => {}) },
}))

import { toast } from 'sonner'
import { usePayoutPaymentForm } from '../usePayoutPaymentForm'

let clipboard: { ok: () => void; fail: (e: Error) => void }[]

function setup() {
  const qc = new QueryClient()
  const view = renderHook(
    ({ id }: { id: string | null }) => usePayoutPaymentForm(id, id !== null),
    {
      initialProps: { id: 'a' } as { id: string | null },
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nTestProvider>
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        </I18nTestProvider>
      ),
    },
  )
  const copy = () => act(() => void view.result.current.copyAddress('0xabc'))
  const settle = (run: () => void) => act(async () => run())
  return { ...view, copy, settle, copied: () => view.result.current.copied }
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  vi.useFakeTimers()
  clipboard = []
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: {
      writeText: () =>
        new Promise<void>((ok, fail) => {
          clipboard.push({ ok, fail })
        }),
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('copyAddress', () => {
  it('marks the address as copied for two seconds', async () => {
    const f = setup()
    f.copy()
    await f.settle(() => clipboard[0]!.ok())
    expect(f.copied()).toBe(true)
    act(() => void vi.advanceTimersByTime(1999))
    expect(f.copied()).toBe(true)
    act(() => void vi.advanceTimersByTime(1))
    expect(f.copied()).toBe(false)
  })

  it('a second copy restarts the two seconds', async () => {
    const f = setup()
    f.copy()
    await f.settle(() => clipboard[0]!.ok())
    act(() => void vi.advanceTimersByTime(1500))
    f.copy()
    await f.settle(() => clipboard[1]!.ok())
    act(() => void vi.advanceTimersByTime(1500))
    expect(f.copied()).toBe(true)
  })

  it.each([
    ['success', () => clipboard[0]!.ok()],
    ['failure', () => clipboard[0]!.fail(new Error('denied'))],
  ])('a late clipboard %s of A says nothing on B', async (_what, answer) => {
    const f = setup()
    f.copy()
    f.rerender({ id: 'b' })
    await f.settle(answer)
    expect(f.copied()).toBe(false)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the timer of A does not end the mark of B', async () => {
    const f = setup()
    f.copy()
    await f.settle(() => clipboard[0]!.ok())
    act(() => void vi.advanceTimersByTime(1500))
    f.rerender({ id: 'b' })
    expect(f.copied()).toBe(false)
    f.copy()
    await f.settle(() => clipboard[1]!.ok())
    act(() => void vi.advanceTimersByTime(1000))
    expect(f.copied()).toBe(true)
  })

  it('a failure on the payout on screen asks to copy by hand', async () => {
    const f = setup()
    f.copy()
    await f.settle(() => clipboard[0]!.fail(new Error('denied')))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      'Не вдалося скопіювати. Виділіть адресу вручну.',
    )
  })
})
