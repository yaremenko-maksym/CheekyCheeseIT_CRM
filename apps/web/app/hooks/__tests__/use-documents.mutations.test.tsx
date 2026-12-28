/**
 * use-documents.ts mutations — mutation-gate gap-fill (task-i18n-stage3a,
 * Task 2). `use-documents.test.ts` covers `presignStaleTime` only; the four
 * mutation hooks' toast text was never exercised — component tests mock the
 * hook module entirely. Pins the exact uk toast text for each hook's
 * success AND error path.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import type { AxiosProgressEvent } from 'axios'
import { api } from '@/lib/axios'
import { toast } from 'sonner'
import {
  uploadDocument,
  useUploadDocument,
  useDeleteDocument,
  useRestoreDocument,
  useHardDeleteDocument,
} from '../use-documents'

function MutationProbe<TVariables>({
  hook,
  arg,
}: {
  hook: () => { mutate: (variables: TVariables) => void }
  arg: TVariables
}) {
  const mutation = hook()
  return (
    <button data-testid="fire" onClick={() => mutation.mutate(arg)}>
      fire
    </button>
  )
}

function renderProbe<TVariables>(
  hook: () => { mutate: (variables: TVariables) => void },
  arg: TVariables,
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <MutationProbe hook={hook} arg={arg} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

describe('useUploadDocument', () => {
  const input = { file: new File(['x'], 'a.pdf'), category: 'RESUME' as const }

  it('success toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { id: 'doc-1' } })
    renderProbe(() => useUploadDocument(), input)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Документ завантажено'))
  })

  it('error toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useUploadDocument(), input)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося завантажити документ. Спробуйте ще раз'),
    )
  })

  // QA-M-1: «Підготовка файлу» means "nothing sent yet" — the caller hears 0 %
  // when the request starts, before the first XHR progress event (if any).
  it('reports 0 % when the request starts, before any progress event', async () => {
    const onProgress = vi.fn()
    const callsAtPost: unknown[][] = []
    ;(api.post as ReturnType<typeof vi.fn>).mockImplementation(() => {
      callsAtPost.push(...onProgress.mock.calls)
      return new Promise(() => {}) // in flight, no progress event
    })
    renderProbe(() => useUploadDocument(), { ...input, onProgress })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    expect(callsAtPost).toEqual([[0]])
  })

  // Owner D-RECEIPT (PR 7b): the cash row a RECEIPT is for travels with the file; absent, no field.
  it('sends the transactionId field only when one is given', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { id: 'doc-1' } })
    renderProbe(() => useUploadDocument(), {
      file: new File(['x'], 'r.pdf'),
      category: 'RECEIPT' as const,
      transactionId: 'tx-1',
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    const sent = (api.post as ReturnType<typeof vi.fn>).mock.calls[0]![1] as FormData
    expect(sent.get('transactionId')).toBe('tx-1')

    ;(api.post as ReturnType<typeof vi.fn>).mockClear()
    renderProbe(() => useUploadDocument(), input)
    await userEvent.click(screen.getAllByTestId('fire')[1]!)
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    const bare = (api.post as ReturnType<typeof vi.fn>).mock.calls[0]![1] as FormData
    expect(bare.has('transactionId')).toBe(false)
  })

  it('sends the owner only when one is given, and leaves the content type to the browser', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { id: 'doc-1' } })
    await uploadDocument({ ...input, ownerId: 'u-1' })
    await uploadDocument(input)
    const [owned, bare] = vi.mocked(api.post).mock.calls
    expect((owned![1] as FormData).get('ownerId')).toBe('u-1')
    expect((bare![1] as FormData).has('ownerId')).toBe(false)
    // The API client sends JSON by default; the browser has to write the multipart boundary.
    expect(bare![2]!.headers).toHaveProperty('Content-Type', undefined)
  })

  it('tells the share that has been sent, and nothing while the size is unknown', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { id: 'doc-1' } })
    const onProgress = vi.fn()
    await uploadDocument({ ...input, onProgress })
    await uploadDocument(input)
    const [told, silent] = vi.mocked(api.post).mock.calls.map((call) => call[2]!.onUploadProgress!)
    onProgress.mockClear()
    const at = (loaded: number, total?: number) =>
      ({
        loaded,
        total,
        bytes: loaded,
        lengthComputable: total !== undefined,
      }) as AxiosProgressEvent
    told!(at(1, 4))
    told!(at(5))
    told!(at(9, 4)) // the envelope counts too
    expect(onProgress.mock.calls).toEqual([[25], [100]])
    expect(() => silent!(at(1, 4))).not.toThrow()
  })
})

describe('useDeleteDocument', () => {
  it('success toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Документ перенесено в архів'))
  })

  it('error toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося видалити документ. Спробуйте ще раз'),
    )
  })
})

describe('useRestoreDocument', () => {
  it('success toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { id: 'doc-1' } })
    renderProbe(() => useRestoreDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Документ відновлено'))
  })

  it('error toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useRestoreDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося відновити документ. Спробуйте ще раз'),
    )
  })
})

describe('useHardDeleteDocument', () => {
  it('success toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useHardDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Документ видалено остаточно'))
  })

  it.each([
    ['DOCUMENT_OWNED_BY_TRANSACTION', [[{ queryKey: ['documents'] }]]],
    ['DOCUMENT_NOT_FOUND', []],
  ])('refused with %s: the lists asked again are %j', async (code, lists) => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { data: { statusCode: 409, code, message: 'refused' } },
    })
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderProbe(() => useHardDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(invalidate.mock.calls).toEqual(lists)
    invalidate.mockRestore()
  })

  it('error toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useHardDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося видалити документ. Спробуйте ще раз'),
    )
  })
})
