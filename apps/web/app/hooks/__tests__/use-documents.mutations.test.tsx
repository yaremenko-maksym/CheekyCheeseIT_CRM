/**
 * use-documents.ts mutations — mutation-gate gap-fill (task-i18n-stage3a,
 * Task 2). `use-documents.test.ts` covers `presignStaleTime` only; the four
 * mutation hooks' toast text was never exercised — component tests mock the
 * hook module entirely. Pins the exact uk toast text for each hook's
 * success AND error path.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import {
  useUploadDocument,
  useDeleteDocument,
  useRestoreDocument,
  useHardDeleteDocument,
  isDocumentWriting,
  isPresignFresh,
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
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <MutationProbe hook={hook} arg={arg} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

/** A refusal is an answer; without a status nobody knows what the server did. */
const refused = { response: { status: 403 } }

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
})

describe('useDeleteDocument', () => {
  it('success toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Документ перенесено в архів'),
    )
  })

  it('error toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue(refused)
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
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue(refused)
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
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Документ видалено остаточно'),
    )
  })

  it.each([
    ['DOCUMENT_OWNED_BY_TRANSACTION', [[{ queryKey: ['documents'] }]]],
    ['DOCUMENT_NOT_FOUND', []],
  ])('refused with %s: the lists asked again are %j', async (code, lists) => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { statusCode: 409, code, message: 'refused' } },
    })
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderProbe(() => useHardDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(invalidate.mock.calls).toEqual(lists)
    invalidate.mockRestore()
  })

  it('error toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue(refused)
    renderProbe(() => useHardDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося видалити документ. Спробуйте ще раз'),
    )
  })
})

describe('a write without an answer', () => {
  it.each([
    ['delete', () => useDeleteDocument(), 'delete'],
    ['restore', () => useRestoreDocument(), 'post'],
    ['hard delete', () => useHardDeleteDocument(), 'delete'],
  ] as const)('%s is reported as unknown', async (_name, hook, method) => {
    ;(api[method] as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe<string>(hook, 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Невідомо, чи зміну збережено. Перевірте документ у списку',
      ),
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a 503 that says the document is still there is an answer', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: {
        status: 503,
        data: {
          statusCode: 503,
          code: 'DOCUMENT_DELETE_STORAGE_FAILED',
          message: 'File storage is not responding',
        },
      },
    })
    renderProbe(() => useHardDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Сховище файлів не відповідає, тому документ не видалено. Спробуйте ще раз за хвилину.',
      ),
    )
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('reads the documents again, and nothing else', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe<string>(() => useDeleteDocument(), 'doc-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.warning).toHaveBeenCalled())
    expect(invalidate.mock.calls).toEqual([[{ queryKey: ['documents'] }]])
    invalidate.mockRestore()
  })
})

describe('a write pressed offline', () => {
  const setOnline = (online: boolean) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    onlineManager.setOnline(online)
  }
  afterEach(() => setOnline(true))

  it.each([
    ['upload', () => useUploadDocument(), { file: new File(['x'], 'a.pdf'), category: 'RESUME' }],
    ['delete', () => useDeleteDocument(), 'doc-1'],
    ['restore', () => useRestoreDocument(), 'doc-1'],
    ['hard delete', () => useHardDeleteDocument(), 'doc-1'],
  ] as const)(
    '%s: nothing is sent, now or on the reconnect, and the page says so',
    async (_name, hook, arg) => {
      setOnline(false)
      renderProbe<never>(hook as never, arg as never)
      await userEvent.click(screen.getByTestId('fire'))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          'Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться',
        ),
      )
      expect(toast.warning).not.toHaveBeenCalled()

      setOnline(true)
      await new Promise((done) => setTimeout(done, 20))
      expect(api.post).not.toHaveBeenCalled()
      expect(api.delete).not.toHaveBeenCalled()
    },
  )
})

describe('isDocumentWriting', () => {
  const start = (client: QueryClient, mutationKey: string[], id: string) =>
    void client
      .getMutationCache()
      .build(client, { mutationKey, mutationFn: () => new Promise(() => {}) })
      .execute(id)

  it('is about this document and this kind of write only', () => {
    const client = new QueryClient()
    start(client, ['something-else'], 'doc-1')
    start(client, ['document-write'], 'doc-2')
    expect(isDocumentWriting(client, 'doc-1')).toBe(false)
    expect(isDocumentWriting(client, 'doc-2')).toBe(true)
  })
})

describe('isPresignFresh', () => {
  it('a link with exactly a minute left is not used any more', () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') })
    expect(isPresignFresh('2026-12-01T10:01:00.000Z')).toBe(false)
    expect(isPresignFresh('2026-12-01T10:01:00.001Z')).toBe(true)
    vi.useRealTimers()
  })
})
