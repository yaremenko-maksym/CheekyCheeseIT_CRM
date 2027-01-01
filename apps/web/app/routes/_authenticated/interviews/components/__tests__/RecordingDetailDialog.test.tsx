/**
 * RecordingDetailDialog used a private `formatBytes` with hard-coded English
 * units (`KB`/`MB`). It now uses the shared `@/lib/format-bytes(bytes, locale)`
 * (locale via `useLocale()`, the same way `document-row.tsx` and
 * `AvatarUploadDialog.tsx` call it), so a uk locale renders `КБ`/`МБ` instead
 * of `KB`/`MB`. The shared formatter itself is covered by
 * `app/lib/format-bytes.test.ts`; this test guards the dialog's wiring.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { meetingRecorderApi } from '@/lib/meeting-recorder-api'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { toast } from 'sonner'
import { RecordingDetailDialog } from '../RecordingDetailDialog'

const mutate = vi.fn(() => Promise.resolve())
let isPending = false
let role: 'ADMIN' | 'HR' = 'HR'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/lib/meeting-recorder-api', () => ({
  meetingRecorderApi: {
    listRecordingMedia: vi.fn().mockResolvedValue([
      {
        artifactId: 'art-1',
        bytes: 1536,
        filename: 'rec.webm',
        role: 'tab-recording',
        mimeType: 'video/webm',
      },
    ]),
    prepareRecordingMediaPlayback: vi.fn().mockResolvedValue({
      url: 'https://example.com/rec.webm',
    }),
  },
  useInterviewRecording: () => ({
    data: {
      snapshot: { id: 'snap-1', interviewId: 'int-1', transcript: null },
      readiness: { pending: [], done: [] },
      startedAt: '2026-01-01T00:00:00.000Z',
      durationMs: null,
      provider: null,
      meetingUrl: null,
      title: 'Test recording',
      interviewId: '33333333-3333-4333-8333-333333333333',
    },
    isLoading: false,
  }),
  useLinkInterviewRecording: () => ({ mutate, mutateAsync: mutate, isPending }),
}))
vi.mock('../../use-board-seniors', () => ({
  useBoardSeniors: () => ({ data: [], isLoading: false }),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { role } }),
}))

function renderDialog(onOpenChange: (open: boolean) => void = () => {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <RecordingDetailDialog
        recordingId="7e000000-0000-4000-a000-000000000002"
        open
        currentInterviewId="33333333-3333-4333-8333-333333333333"
        onOpenChange={onOpenChange}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('RecordingDetailDialog — locale-aware byte sizes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders byte sizes with uk units when the locale is uk', async () => {
    await loadCatalog('uk')
    renderDialog()
    // formatBytes(1536, 'uk') === "1,5\u00A0КБ" (NBSP between number and unit)
    await waitFor(() => expect(screen.getByText(/КБ/)).toBeInTheDocument())
    // No hard-coded English unit should leak through.
    expect(screen.queryByText(/KB\b/)).not.toBeInTheDocument()
    expect(screen.queryByText(/MB\b/)).not.toBeInTheDocument()
  })
})

it('in English the player button says that it loads, not that it uploads', async () => {
  await loadCatalog('en')
  vi.mocked(meetingRecorderApi.prepareRecordingMediaPlayback).mockReturnValueOnce(
    new Promise(() => {}),
  )
  renderDialog()
  await userEvent.click(await screen.findByRole('button', { name: 'Open player' }))
  expect(await screen.findByRole('button', { name: 'Loading…' })).toBeDisabled()
})

describe('RecordingDetailDialog — unlinking a recording', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isPending = false
    role = 'ADMIN'
  })

  async function confirmUnlink(open: string, confirm: string) {
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: open }))
    const alert = await screen.findByRole('alertdialog')
    await user.click(within(alert).getByRole('button', { name: confirm }))
    return alert
  }

  it('asks first, then reports the result and closes', async () => {
    await loadCatalog('uk')
    const onOpenChange = vi.fn()
    renderDialog(onOpenChange)
    await confirmUnlink('Відв’язати', 'Відв’язати')
    expect(mutate).toHaveBeenCalledTimes(1)
    const [variables, options] = mutate.mock.calls[0] as unknown as [
      unknown,
      { onSuccess: () => void; onError: () => void },
    ]
    expect(variables).toEqual({
      recordingId: '7e000000-0000-4000-a000-000000000002',
      interviewId: null,
      previousInterviewId: '33333333-3333-4333-8333-333333333333',
    })

    act(() => options.onError())
    expect(toast.error).toHaveBeenCalledWith('Не вдалося відв’язати запис')
    expect(onOpenChange).not.toHaveBeenCalled()
    act(() => options.onSuccess())
    expect(toast.success).toHaveBeenCalledWith('Запис відв’язано')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('two fast presses send one request (backlog 567)', async () => {
    await loadCatalog('uk')
    renderDialog()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Відв’язати' }))
    const alert = await screen.findByRole('alertdialog')
    const confirm = within(alert).getByRole('button', { name: 'Відв’язати' })
    // One act: both presses come before the next render.
    act(() => {
      confirm.click()
      confirm.click()
    })
    expect(mutate).toHaveBeenCalledTimes(1)
  })

  it('uses the same English word in the dialog and in its confirmation', async () => {
    await loadCatalog('en')
    renderDialog()
    await confirmUnlink('Unlink', 'Unlink')
    expect(mutate).toHaveBeenCalledTimes(1)
  })

  it('says that it is unlinking and cannot be confirmed twice', async () => {
    isPending = true
    await loadCatalog('uk')
    renderDialog()
    const alert = await confirmUnlink('Відв’язати', 'Відв’язування…')
    expect(within(alert).getByRole('button', { name: 'Відв’язування…' })).toBeDisabled()
    expect(mutate).not.toHaveBeenCalled()
  })
})
