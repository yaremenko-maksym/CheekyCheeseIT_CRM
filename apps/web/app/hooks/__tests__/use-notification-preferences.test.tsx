/**
 * use-notification-preferences.test.tsx — task-notification-settings-ui
 * (position 7b), AC4.
 *
 * Covers the optimistic update / rollback / toast contract (design spec
 * §6.2) directly on the hooks, independent of the rendered tab component.
 */
import { renderHook, waitFor, act } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import {
  NOTIFICATION_PREFERENCES_QUERY_KEY,
  useNotificationPreferences,
  useUpdateNotificationPreference,
} from '../use-notification-preferences'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(),
    put: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { said } from '@/test/feedback'
import { clearSnackbars } from '@/lib/undo-toast'

const mockGet = api.get as ReturnType<typeof vi.fn>
const mockPut = api.put as ReturnType<typeof vi.fn>

const RESPONSE = {
  items: [
    { type: 'TRANSACTION_ADDED', emailEnabled: true, locked: false },
    { type: 'PROJECT_CONFIRM_REQUIRED', emailEnabled: true, locked: true },
    { type: 'PROJECT_MEMBER_ADDED', emailEnabled: false, locked: false },
  ],
}

function wrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </I18nTestProvider>
    )
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})

describe('useNotificationPreferences', () => {
  it('fetches GET /notifications/preferences', async () => {
    mockGet.mockResolvedValueOnce({ data: RESPONSE })
    const qc = new QueryClient()
    const { result } = renderHook(() => useNotificationPreferences(), { wrapper: wrapper(qc) })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(mockGet).toHaveBeenCalledWith('/notifications/preferences')
    expect(result.current.data).toEqual(RESPONSE)
  })
})

describe('useUpdateNotificationPreference', () => {
  it.each(['resolve', 'reject'] as const)(
    'a late answer (%s) belongs to the person who asked',
    async (how) => {
      let end!: () => void
      mockPut.mockReturnValueOnce(
        new Promise<void>((resolve, reject) => {
          end = () => (how === 'resolve' ? resolve() : reject(new Error()))
        }),
      )
      const qc = new QueryClient()
      qc.setQueryData(NOTIFICATION_PREFERENCES_QUERY_KEY, RESPONSE)
      const { result } = renderHook(() => useUpdateNotificationPreference(), {
        wrapper: wrapper(qc),
      })
      act(() => result.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false }))
      await waitFor(() => expect(mockPut).toHaveBeenCalled())
      // What `auth.tsx` does on a changed account: its own settings are read anew.
      const theirs = { items: [{ type: 'TRANSACTION_ADDED', emailEnabled: false, locked: false }] }
      act(() => {
        clearSnackbars()
        qc.setQueryData(NOTIFICATION_PREFERENCES_QUERY_KEY, theirs)
      })
      await act(async () => end())
      await waitFor(() => expect(result.current.isPending).toBe(false))
      expect(said()).toEqual([])
      expect(toast.error).not.toHaveBeenCalled()
      expect(qc.getQueryData(NOTIFICATION_PREFERENCES_QUERY_KEY)).toEqual(theirs)
    },
  )

  it('optimistically flips the switch in cache immediately (before the PUT resolves)', async () => {
    mockGet.mockResolvedValueOnce({ data: RESPONSE })
    let resolvePut!: () => void
    mockPut.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolvePut = () => resolve()
      }),
    )
    const qc = new QueryClient()
    const { result: queryResult } = renderHook(() => useNotificationPreferences(), {
      wrapper: wrapper(qc),
    })
    await waitFor(() => expect(queryResult.current.isSuccess).toBe(true))

    const { result: mutationResult } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })

    act(() => {
      mutationResult.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })

    // Optimistic write lands before the PUT promise resolves.
    await waitFor(() => {
      const cached = qc.getQueryData<typeof RESPONSE>(NOTIFICATION_PREFERENCES_QUERY_KEY)
      expect(cached?.items.find((i) => i.type === 'TRANSACTION_ADDED')?.emailEnabled).toBe(false)
    })

    // The OTHER cached item must stay byte-for-byte untouched — pins the
    // per-item `item.type === type ? ... : item` predicate against a mutant
    // that updates every row unconditionally.
    const cachedMid = qc.getQueryData<typeof RESPONSE>(NOTIFICATION_PREFERENCES_QUERY_KEY)
    expect(cachedMid?.items.find((i) => i.type === 'PROJECT_CONFIRM_REQUIRED')).toEqual(
      RESPONSE.items[1],
    )

    expect(mockPut).toHaveBeenCalledWith('/notifications/preferences', {
      items: [{ type: 'TRANSACTION_ADDED', emailEnabled: false }],
    })

    resolvePut()
    await waitFor(() => expect(mutationResult.current.isSuccess).toBe(true))
    expect(said()).toEqual(['Збережено'])
  })

  it('cancels the in-flight preferences query on mutate, and re-invalidates on settle', async () => {
    mockGet.mockResolvedValueOnce({ data: RESPONSE })
    mockPut.mockResolvedValueOnce(undefined)
    const qc = new QueryClient()
    const cancelSpy = vi.spyOn(qc, 'cancelQueries')
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    const { result: queryResult } = renderHook(() => useNotificationPreferences(), {
      wrapper: wrapper(qc),
    })
    await waitFor(() => expect(queryResult.current.isSuccess).toBe(true))
    cancelSpy.mockClear()
    invalidateSpy.mockClear()

    const { result: mutationResult } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })
    act(() => {
      mutationResult.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })

    await waitFor(() => expect(mutationResult.current.isSuccess).toBe(true))

    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: NOTIFICATION_PREFERENCES_QUERY_KEY })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: NOTIFICATION_PREFERENCES_QUERY_KEY })
  })

  it('mutating with no prior GET (empty cache) does not crash and writes no snapshot', async () => {
    // No useNotificationPreferences render here — the cache starts genuinely
    // empty, pinning the `if (previous)` guard: a mutant forcing that branch
    // to always run would call `setQueryData` with `previous.items` on
    // `undefined` and throw.
    mockPut.mockResolvedValueOnce(undefined)
    const qc = new QueryClient()
    const { result: mutationResult } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })

    act(() => {
      mutationResult.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })

    await waitFor(() => expect(mutationResult.current.isSuccess).toBe(true))
    expect(qc.getQueryData(NOTIFICATION_PREFERENCES_QUERY_KEY)).toBeUndefined()
  })

  it('rolls back the cache and shows the server message on error', async () => {
    mockGet.mockResolvedValueOnce({ data: RESPONSE })
    mockPut.mockRejectedValueOnce(new Error('Слишком много настроек в одном запросе'))
    const qc = new QueryClient()
    const { result: queryResult } = renderHook(() => useNotificationPreferences(), {
      wrapper: wrapper(qc),
    })
    await waitFor(() => expect(queryResult.current.isSuccess).toBe(true))

    const { result: mutationResult } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })

    act(() => {
      mutationResult.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })

    await waitFor(() => expect(mutationResult.current.isError).toBe(true))

    const cached = qc.getQueryData<typeof RESPONSE>(NOTIFICATION_PREFERENCES_QUERY_KEY)
    expect(cached?.items.find((i) => i.type === 'TRANSACTION_ADDED')?.emailEnabled).toBe(true)
    expect(toast.error).toHaveBeenCalledWith(
      'Не вдалося зберегти налаштування. Слишком много настроек в одном запросе',
    )
  })

  // Pins the `.find((item) => item.type === type)` predicate in `onMutate`
  // against a mutant that always matches the FIRST array element regardless
  // of `type` — invisible in the test above because TRANSACTION_ADDED
  // already IS the first element of `RESPONSE.items`. Rolling back a
  // DIFFERENT (non-first) row exposes it: a wrong-row snapshot restored via
  // `restored` (a full object, not a partial patch) would leave the cache
  // with two rows sharing one `type` and zero rows for the type that
  // actually failed.
  it('rolling back a non-first row restores exactly that row, and leaves every other row byte-for-byte untouched', async () => {
    mockGet.mockResolvedValueOnce({ data: RESPONSE })
    mockPut.mockRejectedValueOnce(new Error('boom'))
    const qc = new QueryClient()
    const { result: queryResult } = renderHook(() => useNotificationPreferences(), {
      wrapper: wrapper(qc),
    })
    await waitFor(() => expect(queryResult.current.isSuccess).toBe(true))

    const { result: mutationResult } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })

    act(() => {
      // PROJECT_MEMBER_ADDED is RESPONSE.items[2] — not the first element.
      mutationResult.current.mutate({ type: 'PROJECT_MEMBER_ADDED', emailEnabled: true })
    })

    await waitFor(() => expect(mutationResult.current.isError).toBe(true))

    const cached = qc.getQueryData<typeof RESPONSE>(NOTIFICATION_PREFERENCES_QUERY_KEY)
    expect(cached?.items).toHaveLength(3)
    // The row that actually failed reverted to ITS OWN original value.
    expect(cached?.items.find((i) => i.type === 'PROJECT_MEMBER_ADDED')).toEqual(
      RESPONSE.items[2],
    )
    // The untouched rows are byte-for-byte identical to their originals —
    // a mutant that grabbed RESPONSE.items[0] (TRANSACTION_ADDED) as the
    // "previous" snapshot for this mutation would have overwritten this
    // slot with TRANSACTION_ADDED's own data during rollback instead.
    expect(cached?.items.find((i) => i.type === 'TRANSACTION_ADDED')).toEqual(RESPONSE.items[0])
    expect(cached?.items.find((i) => i.type === 'PROJECT_CONFIRM_REQUIRED')).toEqual(
      RESPONSE.items[1],
    )
  })

  // CR-M-1 (code-review, fix-round 2, PR #675): rolling back one mutation
  // must not clobber a SECOND, sibling mutation's own optimistic write.
  it('rolling back one failed mutation does not clobber a different row a second, concurrent mutation already wrote', async () => {
    mockGet.mockResolvedValueOnce({ data: RESPONSE })
    let rejectFirst!: (e: Error) => void
    let resolveSecond!: () => void
    mockPut
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSecond = () => resolve()
          }),
      )
    const qc = new QueryClient()
    const { result: queryResult } = renderHook(() => useNotificationPreferences(), {
      wrapper: wrapper(qc),
    })
    await waitFor(() => expect(queryResult.current.isSuccess).toBe(true))

    const { result: mutationA } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })
    const { result: mutationB } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })

    // A: toggle TRANSACTION_ADDED off (will fail).
    act(() => {
      mutationA.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })
    await waitFor(() => {
      const cached = qc.getQueryData<typeof RESPONSE>(NOTIFICATION_PREFERENCES_QUERY_KEY)
      expect(cached?.items.find((i) => i.type === 'TRANSACTION_ADDED')?.emailEnabled).toBe(false)
    })

    // B: toggle a DIFFERENT row (PROJECT_MEMBER_ADDED) on, while A is still
    // in flight (will succeed).
    act(() => {
      mutationB.current.mutate({ type: 'PROJECT_MEMBER_ADDED', emailEnabled: true })
    })
    await waitFor(() => {
      const cached = qc.getQueryData<typeof RESPONSE>(NOTIFICATION_PREFERENCES_QUERY_KEY)
      expect(cached?.items.find((i) => i.type === 'PROJECT_MEMBER_ADDED')?.emailEnabled).toBe(true)
    })

    // A fails.
    act(() => {
      rejectFirst(new Error('boom'))
    })
    await waitFor(() => expect(mutationA.current.isError).toBe(true))

    // A's OWN row reverted to its pre-mutation value…
    const afterA = qc.getQueryData<typeof RESPONSE>(NOTIFICATION_PREFERENCES_QUERY_KEY)
    expect(afterA?.items.find((i) => i.type === 'TRANSACTION_ADDED')?.emailEnabled).toBe(true)
    // …but B's still-in-flight optimistic row is UNTOUCHED by A's rollback —
    // a whole-snapshot rollback (the pre-fix behaviour) would have reverted
    // this back to `false` too, since A's snapshot predates B's write.
    expect(afterA?.items.find((i) => i.type === 'PROJECT_MEMBER_ADDED')?.emailEnabled).toBe(true)

    act(() => {
      resolveSecond()
    })
    await waitFor(() => expect(mutationB.current.isSuccess).toBe(true))
  })

  it('erroring with no prior snapshot never calls setQueryData at all', async () => {
    // Pins `if (context?.previousItem)` directly via a spy — NOT via the
    // resulting cache state, because `QueryClient.setQueryData(key,
    // undefined)` is a documented no-op (TanStack Query skips writing when
    // the new value is `undefined`), so `if (true)` and `if (context?.
    // previousItem)` produce the IDENTICAL observable cache state here even
    // though only one of them actually calls `setQueryData`. The spy sees
    // the call that the cache state cannot.
    mockPut.mockRejectedValueOnce(new Error('boom'))
    const qc = new QueryClient()
    const setDataSpy = vi.spyOn(qc, 'setQueryData')
    const { result: mutationResult } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })

    act(() => {
      mutationResult.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })

    await waitFor(() => expect(mutationResult.current.isError).toBe(true))
    expect(setDataSpy).not.toHaveBeenCalled()
  })

  it('never throws in onError when onMutate itself rejected (context is undefined, not just context.previousItem)', async () => {
    // `context?.previousItem` guards against TWO distinct falsy shapes: (1)
    // `context` is a real object with `previousItem: undefined` (covered
    // above), and (2) `context` itself is `undefined` — which only happens
    // if `onMutate` rejects before returning. Removing the `?.` (leaving
    // plain `context.previousItem`) is safe for shape (1) but throws a
    // TypeError for shape (2) — forcing `cancelQueries` (the first call
    // inside `onMutate`) to reject reaches exactly that shape.
    const qc = new QueryClient()
    vi.spyOn(qc, 'cancelQueries').mockRejectedValueOnce(new Error('cancel failed'))
    const { result: mutationResult } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })

    act(() => {
      mutationResult.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })

    await waitFor(() => expect(mutationResult.current.isError).toBe(true))
    // Reaching this line at all (no uncaught TypeError) is the assertion —
    // the PUT mock was never even configured for this test, so the error
    // toast necessarily carries the onMutate-stage failure.
    expect(toast.error).toHaveBeenCalledWith('Не вдалося зберегти налаштування. cancel failed')
  })

  // COPY-H-docs-6 (task-i18n-stage3e-pr4): an error that carries NO usable
  // text (not an axios error, no `.message`) used to print «…: undefined» /
  // a raw English string. It now names the next step in the active language.
  it('a failure with no usable message falls back to «try again», in uk', async () => {
    mockGet.mockResolvedValueOnce({ data: RESPONSE })
    mockPut.mockRejectedValueOnce({ not: 'an axios error' })
    const qc = new QueryClient()
    const { result } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })
    act(() => {
      result.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(toast.error).toHaveBeenCalledWith('Не вдалося зберегти налаштування. Спробуйте ще раз')
  })

  it('en: the same failure and the success toast read as English', async () => {
    await loadCatalog('en')
    mockPut.mockRejectedValueOnce({ not: 'an axios error' })
    const qc = new QueryClient()
    const { result } = renderHook(() => useUpdateNotificationPreference(), {
      wrapper: wrapper(qc),
    })
    act(() => {
      result.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })
    })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(toast.error).toHaveBeenCalledWith('Could not save the setting. Try again')

    mockPut.mockResolvedValueOnce({ data: {} })
    act(() => {
      result.current.mutate({ type: 'TRANSACTION_ADDED', emailEnabled: true })
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(said()).toEqual(['Saved'])
  })
})
