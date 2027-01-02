/**
 * use-senior-resume.ts mutations — mutation-gate gap-fill (task-i18n-stage3a,
 * Task 2). None of the five mutation hooks' success toast text was
 * exercised by any test before this file. Pins the exact uk text; these
 * hooks' `onError` forwards the raw `e.message` (not a Lingui string) and
 * is outside this wave's perimeter.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { DEFAULT_RESUME_LAYOUT } from '@crm/shared'

vi.mock('@/lib/axios', () => ({
  api: { put: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { feedback, said } from '@/test/feedback'
import { i18n } from '@/lib/i18n'
import { clearSnackbars } from '@/lib/undo-toast'
import { dismissUpload, useUploads, type UploadJob } from '@/lib/upload-queue'
import {
  resumeQueryKey,
  useSaveResumeLayout,
  useUploadResumeSource,
  useIngestResumeText,
  useDeleteResume,
  useSubmitResume,
  useSaveResumeFacts,
  useSaveResumeHeader,
  useSetResumeTemplate,
} from '../use-senior-resume'
import { EMPTY_RESUME_FACTS } from '@crm/shared'

/** The envelope every resume write answers; `resume: null` is the empty state. */
const EMPTY_RESPONSE = { resume: null, canEdit: true, canConfirm: false }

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

let probeClient: QueryClient

function renderProbe<TVariables>(
  hook: () => { mutate: (variables: TVariables) => void },
  arg: TVariables,
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  probeClient = qc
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

describe('useSaveResumeLayout', () => {
  it('success toast', async () => {
    ;(api.put as ReturnType<typeof vi.fn>).mockResolvedValue({ data: EMPTY_RESPONSE })
    renderProbe(() => useSaveResumeLayout('user-1'), {
      ...DEFAULT_RESUME_LAYOUT,
      density: 'compact',
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(said()).toEqual(['Оформлення оновлено']))
  })
})

describe.each<[string, () => { mutate: (arg: never) => void }, unknown]>([
  ['the layout', () => useSaveResumeLayout('user-1'), DEFAULT_RESUME_LAYOUT],
  ['the header', () => useSaveResumeHeader('user-1'), {}],
  ['the facts', () => useSaveResumeFacts('user-1'), { facts: EMPTY_RESUME_FACTS }],
  ['the submit', () => useSubmitResume('user-1'), undefined],
  ['the template', () => useSetResumeTemplate('user-1'), 'classic'],
  ['the text', () => useIngestResumeText('user-1'), 'text'],
  ['the removal', () => useDeleteResume('user-1'), undefined],
])('a late answer belongs to the person who asked: %s', (_name, hook, arg) => {
  it.each(['resolve', 'reject'] as const)('%s', async (how) => {
    let end!: () => void
    const answer = () =>
      new Promise((resolve, reject) => {
        end = () => (how === 'resolve' ? resolve({ data: EMPTY_RESPONSE }) : reject(new Error()))
      })
    for (const send of [api.put, api.post, api.delete]) vi.mocked(send).mockImplementation(answer)
    renderProbe(hook, arg as never)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(end).toBeDefined())
    // What `auth.tsx` does on a changed account.
    act(() => clearSnackbars())
    await act(async () => end())
    await act(() => new Promise((done) => setTimeout(done)))
    expect(said()).toEqual([])
    expect(toast.error).not.toHaveBeenCalled()
    expect(probeClient.getQueryData(resumeQueryKey('user-1'))).toBeUndefined()
  })
})

describe('useUploadResumeSource: through the upload queue', () => {
  const post = vi.mocked(api.post)
  const file = new File(['x'], 'resume.pdf')
  const messages = () => feedback().map((one) => i18n._(one.message))
  const flush = () => act(async () => void (await new Promise((r) => setTimeout(r))))
  let jobs: UploadJob[] = []
  function useProbe() {
    jobs = useUploads()
    return { upload: useUploadResumeSource('user-1'), other: useUploadResumeSource('user-2') }
  }
  const mount = () => {
    const client = new QueryClient()
    const { result, unmount } = renderHook(useProbe, {
      wrapper: ({ children }) => (
        <I18nTestProvider>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </I18nTestProvider>
      ),
    })
    return { client, unmount, hook: () => result.current }
  }

  beforeEach(() => {
    clearSnackbars()
    post.mockReset()
  })
  afterEach(() => {
    const { result } = renderHook(() => useUploads())
    act(() => result.current.forEach((job) => dismissUpload(job.id)))
  })

  it('shows the file with its progress and is pending for this person only', async () => {
    let answer!: (value: unknown) => void
    post.mockReturnValue(new Promise((done) => (answer = done)))
    const { client, hook } = mount()
    feedback()
    act(() => hook().upload.mutate(file))
    expect(jobs).toMatchObject([{ label: 'resume.pdf', state: 'uploading', progress: 0 }])
    expect([hook().upload.isPending, hook().other.isPending]).toEqual([true, false])
    // The client's default JSON type is taken away, so the browser writes the multipart one.
    expect(Object.entries(post.mock.calls[0]![2]!.headers!)).toEqual([['Content-Type', undefined]])
    const progress = post.mock.calls[0]![2]!.onUploadProgress!
    act(() => progress({ loaded: 1, total: 4 } as never))
    expect(jobs).toMatchObject([{ progress: 25 }])
    act(() => progress({ loaded: 2 } as never))
    expect(jobs).toMatchObject([{ progress: 25 }])
    answer({ data: EMPTY_RESPONSE })
    await flush()
    expect(client.getQueryData(resumeQueryKey('user-1'))).toEqual(EMPTY_RESPONSE)
    expect(messages()).toEqual(['Файл завантажено, розпізнаємо резюме'])
    expect(jobs).toEqual([])
    expect(hook().upload.isPending).toBe(false)
  })

  it('goes on after the tab was left', async () => {
    let answer!: (value: unknown) => void
    post.mockReturnValue(new Promise((done) => (answer = done)))
    const { client, hook, unmount } = mount()
    act(() => hook().upload.mutate(file))
    unmount()
    answer({ data: EMPTY_RESPONSE })
    await flush()
    expect(client.getQueryData(resumeQueryKey('user-1'))).toEqual(EMPTY_RESPONSE)
  })

  it('a failed one says why and waits for «Повторити»', async () => {
    post.mockRejectedValueOnce(new Error('net')).mockResolvedValueOnce({ data: EMPTY_RESPONSE })
    const { hook } = mount()
    act(() => hook().upload.mutate(file))
    await flush()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(jobs).toMatchObject([{ state: 'error' }])
    expect(hook().upload.isPending).toBe(false)
    await act(async () => jobs[0]!.retry())
    await flush()
    expect(post).toHaveBeenCalledTimes(2)
    expect(jobs).toEqual([])
  })

  it.each([
    ['a new file', (hook: ReturnType<typeof useProbe>) => hook.upload.mutate(file)],
    ['another person', (hook: ReturnType<typeof useProbe>) => hook.other.mutate(file)],
  ])('after a failure, %s', async (what, next) => {
    post.mockRejectedValueOnce(new Error('net')).mockResolvedValueOnce({ data: EMPTY_RESPONSE })
    const { hook } = mount()
    act(() => hook().upload.mutate(file))
    await flush()
    act(() => next(hook()))
    await flush()
    expect(jobs).toHaveLength(what === 'a new file' ? 0 : 1)
  })

  it.each([
    ['a pasted text', () => useIngestResumeText('user-1'), api.post],
    ['a deleted resume', () => useDeleteResume('user-1'), api.delete],
  ] as const)('%s takes the place of a failed file', async (_, hook, method) => {
    post.mockRejectedValueOnce(new Error('net'))
    const probe = mount()
    act(() => probe.hook().upload.mutate(file))
    await flush()
    expect(jobs).toHaveLength(1)
    vi.mocked(method).mockResolvedValueOnce({ data: EMPTY_RESPONSE })
    renderProbe(hook as () => { mutate: (v: unknown) => void }, 'text')
    await userEvent.click(screen.getByTestId('fire'))
    await flush()
    expect(jobs).toEqual([])
  })

  it('another account in the tab: no words, no data and no second request of it', async () => {
    let answer!: (value: unknown) => void
    post.mockReturnValueOnce(new Promise((done) => (answer = done)))
    const { client, hook } = mount()
    feedback()
    act(() => hook().upload.mutate(file))
    act(() => clearSnackbars())
    answer({ data: EMPTY_RESPONSE })
    await flush()
    expect(client.getQueryData(resumeQueryKey('user-1'))).toBeUndefined()
    expect(messages()).toEqual([])

    let refuse!: (error: unknown) => void
    post.mockReturnValueOnce(new Promise((_done, no) => (refuse = no)))
    act(() => hook().upload.mutate(file))
    act(() => clearSnackbars())
    refuse(new Error('net'))
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
    await act(async () => jobs[0]!.retry())
    await flush()
    expect(post).toHaveBeenCalledTimes(2)
  })
})

describe('useIngestResumeText', () => {
  it('success toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: EMPTY_RESPONSE })
    renderProbe(() => useIngestResumeText('user-1'), 'resume text')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(said()).toEqual(['Текст прийнято, розпізнаємо резюме']),
    )
  })
})

describe('useDeleteResume', () => {
  it('success toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: EMPTY_RESPONSE })
    renderProbe(() => useDeleteResume('user-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(said()).toEqual(['Резюме видалено']))
  })
})

describe('a malformed response never reaches the cache (FR-W-3)', () => {
  it.each([
    ['submit', () => useSubmitResume('user-1'), undefined, api.post],
    ['facts', () => useSaveResumeFacts('user-1'), { facts: EMPTY_RESUME_FACTS }, api.put],
    ['delete', () => useDeleteResume('user-1'), undefined, api.delete],
  ] as const)(
    '%s: an error toast, no success toast, nothing cached',
    async (_, hook, arg, method) => {
      ;(method as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { resume: 'oops' } })
      renderProbe(hook as () => { mutate: (v: unknown) => void }, arg)
      await userEvent.click(screen.getByTestId('fire'))
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
      expect(said()).toEqual([])
      expect(probeClient.getQueryData(resumeQueryKey('user-1'))).toBeUndefined()
    },
  )
})

describe('a busy answer on upload refetches the resume (FR-W-4)', () => {
  it('409 RESUME_VERIFICATION_BUSY toasts and invalidates the resume query', async () => {
    const busy = Object.assign(new Error('busy'), {
      isAxiosError: true,
      response: { status: 409, data: { error: { code: 'RESUME_VERIFICATION_BUSY' } } },
    })
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue(busy)
    renderProbe(() => useUploadResumeSource('user-1'), new File(['x'], 'resume.pdf'))
    const invalidate = vi.spyOn(probeClient, 'invalidateQueries')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: resumeQueryKey('user-1') }),
    )
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})
