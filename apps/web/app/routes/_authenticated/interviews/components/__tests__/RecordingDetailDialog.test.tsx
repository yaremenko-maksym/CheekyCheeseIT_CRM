/**
 * RecordingDetailDialog used a private `formatBytes` with hard-coded English
 * units (`KB`/`MB`). It now uses the shared `@/lib/format-bytes(bytes, locale)`
 * (locale via `useLocale()`, the same way `document-row.tsx` and
 * `AvatarUploadDialog.tsx` call it), so a uk locale renders `КБ`/`МБ` instead
 * of `KB`/`MB`. The shared formatter itself is covered by
 * `app/lib/format-bytes.test.ts`; this test guards the dialog's wiring.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { RecordingDetailDialog } from '../RecordingDetailDialog'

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
    },
    isLoading: false,
  }),
  useLinkInterviewRecording: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../../use-board-seniors', () => ({
  useBoardSeniors: () => ({ data: [], isLoading: false }),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: null }),
}))

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <RecordingDetailDialog
        recordingId="7e000000-0000-4000-a000-000000000002"
        open
        currentInterviewId="33333333-3333-4333-8333-333333333333"
        onOpenChange={() => {}}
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
