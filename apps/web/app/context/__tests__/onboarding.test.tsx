/**
 * `useOnboardingGate` — the gate every "post-onboarding" query is enabled on
 * (`usePendingItems`, `useNotificationsList`, `useActiveTeam`).
 *
 * SR-M-2 (PR #667 fix-round 4) added `isError`/`refetch` to its result,
 * because `isComplete: false` alone cannot tell "we have not asked yet" from
 * "we asked and the request failed" — and the `_authenticated` shell only
 * redirects to `/onboarding` when a status actually ARRIVES, so a failed
 * status leaves a non-ADMIN sitting on a gated screen for the whole session.
 * A screen that cannot tell those apart renders "nothing is pending" while
 * something is.
 */
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import React from 'react'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

let mockRole = 'SENIOR'
vi.mock('@/context/auth', async (orig) => {
  const real = await orig<typeof import('@/context/auth')>()
  return { ...real, useAuth: () => ({ user: { id: 'u1', role: mockRole } }) }
})

import { api } from '@/lib/axios'
import {
  confirmOnboardingStep,
  ONBOARDING_STATUS_TIMEOUT_MS,
  useOnboardingGate,
} from '../onboarding'

const mockGet = api.get as ReturnType<typeof vi.fn>

const COMPLETE = {
  requiresContract: false,
  requiresTos: false,
  contractReady: false,
  contractTemplate: null,
  tosVersion: null,
  tosUpdateAvailable: false,
  latestTosVersion: null,
}

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: qc }, children)
  }
}

beforeEach(() => {
  mockGet.mockReset()
  mockRole = 'SENIOR'
})

describe('confirmOnboardingStep', () => {
  it.each([
    ['the sender is still signed in', { id: 'u1' }, 'u1', false],
    ['another account is signed in', { id: 'u2' }, 'u1', true],
    ['nobody is signed in', null, 'u1', true],
    ['the signed-in account is unknown', undefined, 'u1', true],
    ['the sender is unknown', { id: 'u1' }, undefined, true],
    ['both are unknown', undefined, undefined, true],
  ])('%s: the status is asked for again', async (_case, signedIn, sender, requiresTos) => {
    const qc = new QueryClient()
    if (signedIn !== undefined) qc.setQueryData(['auth', 'me'], signedIn)
    qc.setQueryData(['onboarding-status'], { requiresTos: true })

    await confirmOnboardingStep(qc, sender, { requiresTos: false })

    expect(qc.getQueryData(['onboarding-status'])).toEqual({ requiresTos })
    expect(qc.getQueryState(['onboarding-status'])?.isInvalidated).toBe(true)
  })

  it('asks for the account and the status again, and for nothing else', async () => {
    const qc = new QueryClient()
    for (const key of [['auth', 'me'], ['onboarding-status'], ['projects']])
      qc.setQueryData(key, {})

    await confirmOnboardingStep(qc, 'u1', {})

    expect(qc.getQueryState(['auth', 'me'])?.isInvalidated).toBe(true)
    expect(qc.getQueryState(['projects'])?.isInvalidated).toBe(false)
  })

  it('an account check without an answer holds the status for its time limit and no longer', async () => {
    vi.useFakeTimers()
    try {
      const qc = new QueryClient()
      const ask = vi.fn(async () => ({}))
      const never = () => new Promise<never>(() => {})
      new QueryObserver(qc, { queryKey: ['auth', 'me'], queryFn: never }).subscribe(() => {})
      new QueryObserver(qc, { queryKey: ['onboarding-status'], queryFn: ask }).subscribe(() => {})
      await vi.advanceTimersByTimeAsync(0)
      ask.mockClear()

      const confirmed = confirmOnboardingStep(qc, 'u1', {})
      await vi.advanceTimersByTimeAsync(ONBOARDING_STATUS_TIMEOUT_MS - 1)
      expect(ask).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(ask).toHaveBeenCalledTimes(1)
      await confirmed
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('useOnboardingGate', () => {
  it('ADMIN short-circuits to complete AND NOT pending — a caller gating on `isPending` must fire for them immediately', () => {
    mockRole = 'ADMIN'
    mockGet.mockReturnValue(new Promise(() => {})) // would never resolve if asked

    const { result } = renderHook(() => useOnboardingGate(), { wrapper: makeWrapper() })

    expect(result.current).toEqual({
      isComplete: true,
      isPending: false,
      isError: false,
      refetch: expect.any(Function),
    })
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('non-ADMIN, status in flight: pending, not complete, not an error', () => {
    mockGet.mockReturnValue(new Promise(() => {}))

    const { result } = renderHook(() => useOnboardingGate(), { wrapper: makeWrapper() })

    expect(result.current.isPending).toBe(true)
    expect(result.current.isComplete).toBe(false)
    expect(result.current.isError).toBe(false)
  })

  it('non-ADMIN, status FAILED: isError — distinguishable from "still asking" and from "nothing required"', async () => {
    mockGet.mockRejectedValue(new Error('500'))

    const { result } = renderHook(() => useOnboardingGate(), { wrapper: makeWrapper() })

    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.isComplete).toBe(false)
    expect(result.current.isPending).toBe(false)
  })

  it('non-ADMIN, onboarding done: complete', async () => {
    mockGet.mockResolvedValue({ data: COMPLETE })

    const { result } = renderHook(() => useOnboardingGate(), { wrapper: makeWrapper() })

    await waitFor(() => expect(result.current.isComplete).toBe(true))
    expect(result.current.isError).toBe(false)
  })

  it('non-ADMIN with onboarding still owed: NOT complete, and not an error either', async () => {
    mockGet.mockResolvedValue({ data: { ...COMPLETE, requiresTos: true } })

    const { result } = renderHook(() => useOnboardingGate(), { wrapper: makeWrapper() })

    await waitFor(() => expect(result.current.isPending).toBe(false))
    expect(result.current.isComplete).toBe(false)
    expect(result.current.isError).toBe(false)
  })

  // manager-role plan PR 2 (owner answer 2026-11-29): MANAGER is not ADMIN, so he is asked for his
  // status and stays gated while a contract is owed
  it('MANAGER is not short-circuited: asks the status, and an owed contract keeps him gated', async () => {
    mockRole = 'MANAGER'
    mockGet.mockResolvedValue({ data: { ...COMPLETE, requiresContract: true } })

    const { result } = renderHook(() => useOnboardingGate(), { wrapper: makeWrapper() })

    await waitFor(() => expect(result.current.isPending).toBe(false))
    expect(mockGet).toHaveBeenCalledWith('/onboarding/status', { timeout: 8000 })
    expect(result.current.isComplete).toBe(false)
    expect(result.current.isError).toBe(false)
  })

  it('`refetch` re-asks GET /onboarding/status', async () => {
    mockGet.mockResolvedValue({ data: COMPLETE })

    const { result } = renderHook(() => useOnboardingGate(), { wrapper: makeWrapper() })
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1))
    result.current.refetch()

    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    expect(mockGet).toHaveBeenLastCalledWith('/onboarding/status', { timeout: 8000 })
  })
})
