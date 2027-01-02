import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import {
  contractActionState,
  useSaveContractBody,
  useMarkContractReady,
  useRevertContract,
  useResetContractToTemplate,
  useSaveContractCustomValues,
  contractKeys,
} from '../useEmployeeContract'

// Test the pure contractActionState helper per the §4 lifecycle/action matrix.
// Hook integration (useQuery/useMutation) is covered by E2E on the real stack.

// ─── Mock @/lib/axios ─────────────────────────────────────────────────────────

vi.mock('@/lib/axios', () => ({
  api: {
    patch: vi.fn(),
    post: vi.fn(),
    get: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

import { api } from '@/lib/axios'
import { clearSnackbars } from '@/lib/undo-toast'
import { toast } from 'sonner'

const mockPatch = api.patch as ReturnType<typeof vi.fn>
const mockPost = api.post as ReturnType<typeof vi.fn>

// ─── Shared schema mock — parse returns data unchanged ───────────────────────

vi.mock('@crm/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@crm/shared')>()
  return {
    ...actual,
    employeeContractSchema: {
      parse: (data: unknown) => data,
    },
  }
})

// ─── Helpers ──────────────────────────────────────────────────────────────────

const MOCK_CONTRACT = {
  id: 'contract-uuid',
  userId: 'user-uuid',
  sourceTemplateId: 'tmpl-uuid',
  bodyMarkdown: '# Body',
  status: 'DRAFT' as const,
  signedContractId: null,
  createdByUserId: 'admin-uuid',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

function makeWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(
      I18nTestProvider,
      null,
      React.createElement(QueryClientProvider, { client: qc }, children),
    )
  }
}

function makeQC() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

beforeEach(() => loadCatalog('uk'))

describe('contractActionState', () => {
  it('DRAFT: editable, Save + MarkReady + Reset visible, Revert hidden', () => {
    const s = contractActionState('DRAFT')
    expect(s.editable).toBe(true)
    expect(s.showSave).toBe(true)
    expect(s.showMarkReady).toBe(true)
    expect(s.showReset).toBe(true)
    expect(s.showRevert).toBe(false)
    expect(s.revertDestructive).toBe(false)
  })

  it('READY_TO_SIGN: read-only, Revert visible, Save + MarkReady + Reset hidden', () => {
    const s = contractActionState('READY_TO_SIGN')
    expect(s.editable).toBe(false)
    expect(s.showSave).toBe(false)
    expect(s.showMarkReady).toBe(false)
    expect(s.showReset).toBe(false)
    expect(s.showRevert).toBe(true)
    expect(s.revertDestructive).toBe(false)
  })

  it('SIGNED: read-only, only destructive Revert visible', () => {
    const s = contractActionState('SIGNED')
    expect(s.editable).toBe(false)
    expect(s.showSave).toBe(false)
    expect(s.showMarkReady).toBe(false)
    expect(s.showReset).toBe(false)
    expect(s.showRevert).toBe(true)
    expect(s.revertDestructive).toBe(true)
  })

  it('CANCELLED: all hidden, not editable', () => {
    const s = contractActionState('CANCELLED')
    expect(s.editable).toBe(false)
    expect(s.showSave).toBe(false)
    expect(s.showMarkReady).toBe(false)
    expect(s.showReset).toBe(false)
    expect(s.showRevert).toBe(false)
    expect(s.revertDestructive).toBe(false)
  })
})

// ─── GAP 4: Mutation hooks hit correct endpoints + invalidate query ───────────

describe('useSaveContractBody', () => {
  beforeEach(() => {
    mockPatch.mockReset()
    mockPost.mockReset()
  })

  it('calls PATCH /users/:id/contract with body markdown', async () => {
    const qc = makeQC()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    mockPatch.mockResolvedValue({ data: MOCK_CONTRACT })

    const { result } = renderHook(() => useSaveContractBody('user-uuid'), {
      wrapper: makeWrapper(qc),
    })

    result.current.mutate('# New body')

    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(mockPatch).toHaveBeenCalledWith('/users/user-uuid/contract', {
      bodyMarkdown: '# New body',
    })
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: contractKeys.detail('user-uuid'),
    })
  })
})

describe('useMarkContractReady', () => {
  beforeEach(() => {
    mockPost.mockReset()
  })

  it('calls POST /users/:id/contract/ready', async () => {
    const qc = makeQC()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    mockPost.mockResolvedValue({ data: { ...MOCK_CONTRACT, status: 'READY_TO_SIGN' } })

    const { result } = renderHook(() => useMarkContractReady('user-uuid'), {
      wrapper: makeWrapper(qc),
    })

    result.current.mutate()

    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(mockPost).toHaveBeenCalledWith('/users/user-uuid/contract/ready')
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: contractKeys.detail('user-uuid'),
    })
  })
})

describe('useRevertContract', () => {
  beforeEach(() => {
    mockPost.mockReset()
  })

  it.each(['READY_TO_SIGN', 'SIGNED'] as const)(
    'calls POST /users/:id/contract/revert with the shown status %s (QA-M-1)',
    async (shown) => {
      const qc = makeQC()
      const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
      mockPost.mockResolvedValue({ data: MOCK_CONTRACT })

      const { result } = renderHook(() => useRevertContract('user-uuid'), {
        wrapper: makeWrapper(qc),
      })

      result.current.mutate(shown)

      await waitFor(() => expect(result.current.isSuccess).toBe(true))

      expect(mockPost).toHaveBeenCalledWith('/users/user-uuid/contract/revert', {
        expectedStatus: shown,
      })
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: contractKeys.detail('user-uuid'),
      })
    },
  )
})

// CR6-L-2 + SO6-L-1: every contract mutation refetches the contract AND its variables on a 409
// (the status moved under the ADMIN), and nothing on any other failure. Each keeps its own toast.
describe.each([
  {
    name: 'useSaveContractBody',
    run: (qc: QueryClient) => {
      const { result } = renderHook(() => useSaveContractBody('user-uuid'), {
        wrapper: makeWrapper(qc),
      })
      result.current.mutate('# Body')
      return result
    },
    reject: (err: unknown) => mockPatch.mockRejectedValue(err),
    toastArgs: ['Не вдалося зберегти контракт'],
  },
  {
    name: 'useMarkContractReady',
    run: (qc: QueryClient) => {
      const { result } = renderHook(() => useMarkContractReady('user-uuid'), {
        wrapper: makeWrapper(qc),
      })
      result.current.mutate()
      return result
    },
    reject: (err: unknown) => mockPost.mockRejectedValue(err),
    toastArgs: ['Не вдалося позначити готовим', { duration: 10_000 }],
  },
  {
    name: 'useRevertContract',
    run: (qc: QueryClient) => {
      const { result } = renderHook(() => useRevertContract('user-uuid'), {
        wrapper: makeWrapper(qc),
      })
      result.current.mutate('READY_TO_SIGN')
      return result
    },
    reject: (err: unknown) => mockPost.mockRejectedValue(err),
    toastArgs: ['Не вдалося повернути в чернетку'],
  },
  {
    name: 'useResetContractToTemplate',
    run: (qc: QueryClient) => {
      const { result } = renderHook(() => useResetContractToTemplate('user-uuid'), {
        wrapper: makeWrapper(qc),
      })
      result.current.mutate()
      return result
    },
    reject: (err: unknown) => mockPost.mockRejectedValue(err),
    toastArgs: ['Не вдалося скинути до шаблону'],
  },
  // SO9-M-1: the fifth DRAFT-only write, same 409 refetch contract as the four above.
  {
    name: 'useSaveContractCustomValues',
    run: (qc: QueryClient) => {
      const { result } = renderHook(() => useSaveContractCustomValues('user-uuid'), {
        wrapper: makeWrapper(qc),
      })
      result.current.mutate({ party: 'ACME' })
      return result
    },
    reject: (err: unknown) => mockPatch.mockRejectedValue(err),
    toastArgs: ['Не вдалося зберегти значення змінних'],
  },
])('$name on failure', ({ run, reject, toastArgs }) => {
  beforeEach(() => {
    mockPatch.mockReset()
    mockPost.mockReset()
    vi.mocked(toast.error).mockClear()
  })

  it('a 409 refetches the contract and its variables, and keeps the hook toast', async () => {
    const qc = makeQC()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    reject({ response: { status: 409, data: { statusCode: 409 } } })

    const result = run(qc)
    await waitFor(() => expect(result.current.isError).toBe(true))

    expect(invalidateSpy).toHaveBeenCalledTimes(2)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['employee-contract', 'user-uuid'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['contract-variables', 'user-uuid'] })
    expect(toast.error).toHaveBeenCalledWith(...toastArgs)
  })

  // SO8-M-2: the toast says the page already shows the current status, so the refetch must have
  // resolved before the toast fires, not run alongside it.
  it('a 409 toast fires only after the refetch has resolved (SO8-M-2)', async () => {
    const qc = makeQC()
    const events: string[] = []
    vi.spyOn(qc, 'invalidateQueries').mockImplementation(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            events.push('refetched')
            resolve()
          }, 0),
        ),
    )
    vi.mocked(toast.error).mockImplementationOnce(() => {
      events.push('toast')
      return ''
    })
    reject({ response: { status: 409, data: { statusCode: 409 } } })

    const result = run(qc)
    await waitFor(() => expect(result.current.isError).toBe(true))
    await waitFor(() => expect(events).toContain('toast'))

    expect(events).toEqual(['refetched', 'refetched', 'toast'])
  })

  it('a 500 does not refetch (the status did not move)', async () => {
    const qc = makeQC()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    reject({ response: { status: 500, data: {} } })

    const result = run(qc)
    await waitFor(() => expect(result.current.isError).toBe(true))

    expect(invalidateSpy).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(...toastArgs)
  })
})

describe('another account signed in before the refusal', () => {
  it.each([
    ['save', useSaveContractBody, '# Body'],
    ['ready', useMarkContractReady, undefined],
    ['revert', useRevertContract, 'SIGNED'],
    ['reset', useResetContractToTemplate, undefined],
    ['values', useSaveContractCustomValues, {}],
  ] as const)('%s: nothing is said to them', async (_, hook, arg) => {
    let refuse!: (error: unknown) => void
    const answer = new Promise((_resolve, reject) => (refuse = reject))
    for (const send of [mockPatch, mockPost]) send.mockReset().mockReturnValue(answer)
    vi.mocked(toast.error).mockReset()
    const { result } = renderHook(() => hook('user-uuid'), { wrapper: makeWrapper(makeQC()) })
    act(() => (result.current.mutate as (value: unknown) => void)(arg))
    await waitFor(() => expect(mockPatch.mock.calls.length + mockPost.mock.calls.length).toBe(1))
    act(() => clearSnackbars())
    await act(async () => refuse(new Error('no')))
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('useResetContractToTemplate', () => {
  beforeEach(() => {
    mockPost.mockReset()
  })

  it('calls POST /users/:id/contract/reset', async () => {
    const qc = makeQC()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    mockPost.mockResolvedValue({ data: MOCK_CONTRACT })

    const { result } = renderHook(() => useResetContractToTemplate('user-uuid'), {
      wrapper: makeWrapper(qc),
    })

    result.current.mutate()

    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(mockPost).toHaveBeenCalledWith('/users/user-uuid/contract/reset')
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: contractKeys.detail('user-uuid'),
    })
  })

  it('shows error toast when mutation fails', async () => {
    const { toast } = await import('sonner')
    const toastError = toast.error as ReturnType<typeof vi.fn>
    toastError.mockReset()

    mockPost.mockRejectedValue(new Error('Template not found'))

    const qc = makeQC()
    const { result } = renderHook(() => useResetContractToTemplate('user-uuid'), {
      wrapper: makeWrapper(qc),
    })

    result.current.mutate()

    await waitFor(() => expect(result.current.isError).toBe(true))

    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Template not found'))
  })

  // task-i18n-stage3b (Task 1), mutation-gate coverage — the ABOVE test's
  // rejection carries its own `.message`, so `getApiErrorMessage` never
  // reaches its `fallback` parameter — the `t`Не вдалося скинути до
  // шаблону`` literal was never actually exercised by any test. A rejection
  // with no message/response (`getApiErrorMessage`'s own null/non-object
  // early-return) forces the fallback path.
  it('falls back to the own uk toast text when the rejection carries no message at all', async () => {
    const { toast } = await import('sonner')
    const toastError = toast.error as ReturnType<typeof vi.fn>
    toastError.mockReset()

    mockPost.mockRejectedValue(null)

    const qc = makeQC()
    const { result } = renderHook(() => useResetContractToTemplate('user-uuid'), {
      wrapper: makeWrapper(qc),
    })

    result.current.mutate()

    await waitFor(() => expect(result.current.isError).toBe(true))

    expect(toastError).toHaveBeenCalledWith('Не вдалося скинути до шаблону')
  })
})
