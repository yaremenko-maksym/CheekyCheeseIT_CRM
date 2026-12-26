/**
 * ResumePreviewDialog.test.tsx — task-candidate-card-resume (AC2).
 *
 * Isolates the DIALOG's own branch selection — `useApplicationResumeBlob`
 * itself is mocked (already covered directly in use-resume-blob.test.tsx),
 * and `PdfPreview` is the same generic component `document-detail-dialog`
 * uses for RESUME-category documents (own coverage in pdf-preview.test.tsx).
 *
 * Pins:
 * 1. isUnsupportedFormat=true -> honest "unsupported format" card, no
 *    "browser doesn't support" wording (see #470 — that exact phrasing was
 *    a site-policy bug, not a browser limitation).
 * 2. isUnsupportedFormat=false -> renders PdfPreview with the blob props
 *    forwarded through unchanged.
 * 3. Closed (open=false) -> no dialog content in the DOM.
 * 4. Download button — blob already loaded (the common case, since the
 *    preview just fetched it): downloads straight from the blob, NO fresh
 *    presigned-URL request (code-review round 2 — a presigned URL is a
 *    600s bearer credential that shouldn't linger in the browser's
 *    downloads history when a blob is already sitting right there).
 * 5. Download button — no blob yet (still loading / unsupported / error):
 *    falls back to the SAME mobile-safe window.location.href navigation as
 *    CandidateCard's own button (AC1), guarded by safeExternalHref.
 * 6. Download filename is sanitized (code-review round 3) — `fullName` is
 *    candidate-controlled (anonymous public apply form); an RLO character
 *    in it must never reach `a.download` unsanitized.
 */
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { VacancyApplication } from '@crm/shared'
// task-i18n-stage3c-pr2 — `ResumePreviewDialog` now renders `<Trans>`, which
// needs an `I18nProvider` in the tree (same convention as CandidateCard.test.tsx).
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeEach(async () => {
  await loadCatalog('uk')
})

const apiGet = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args) },
}))

const useApplicationResumeBlobMock = vi.fn()
vi.mock('@/hooks/use-resume-blob', () => ({
  useApplicationResumeBlob: (...args: unknown[]) => useApplicationResumeBlobMock(...args),
}))

import { ResumePreviewDialog } from '../components/ResumePreviewDialog'
import { APP_1, VAC_1, setOnline } from './fake-api'

function makeApplication(overrides: Partial<VacancyApplication> = {}): VacancyApplication {
  return {
    id: APP_1,
    vacancyId: VAC_1,
    fullName: 'Иван Петров',
    email: 'ivan@example.com',
    telegram: null,
    linkedinUrl: null,
    githubUrl: null,
    coverLetter: null,
    resumeSizeBytes: 12345,
    status: 'NEW',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function renderDialog(
  open: boolean,
  onOpenChange: (open: boolean) => void = vi.fn(),
  application: VacancyApplication = makeApplication(),
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <ResumePreviewDialog
          open={open}
          onOpenChange={onOpenChange}
          vacancyId={VAC_1}
          application={application}
        />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

describe('ResumePreviewDialog', () => {
  beforeEach(() => {
    apiGet.mockReset()
    useApplicationResumeBlobMock.mockReset()
    useApplicationResumeBlobMock.mockReturnValue({
      blobUrl: null,
      isLoading: true,
      hasError: false,
      isUnsupportedFormat: false,
    })
  })

  it('closed: no dialog content in the DOM', () => {
    renderDialog(false)
    expect(screen.queryByTestId('resume-preview-dialog')).not.toBeInTheDocument()
  })

  it('open: renders the title with the candidate name', () => {
    renderDialog(true)
    expect(screen.getByTestId('resume-preview-title')).toHaveTextContent('Иван Петров')
  })

  it('open + PDF blob ready: renders PdfPreview (iframe with the blob src)', () => {
    useApplicationResumeBlobMock.mockReturnValue({
      blobUrl: 'blob:http://localhost/fake-resume-uuid',
      isLoading: false,
      hasError: false,
      isUnsupportedFormat: false,
    })
    renderDialog(true)
    // The shared PdfPreview titles its iframe, so it is reachable by accessible
    // name inside the preview container — no querySelector (task-lint-teeth).
    const preview = screen.getByTestId('candidate-resume-preview')
    const iframe = within(preview).getByTitle(/^Попередній перегляд/)
    expect(iframe).toHaveAttribute('src', 'blob:http://localhost/fake-resume-uuid')
  })

  it('unsupported format: honest card, no "browser doesn\'t support" wording (regression for #470)', () => {
    useApplicationResumeBlobMock.mockReturnValue({
      blobUrl: null,
      isLoading: false,
      hasError: false,
      isUnsupportedFormat: true,
    })
    renderDialog(true)
    expect(screen.queryByTestId('candidate-resume-preview')).not.toBeInTheDocument()
    expect(
      screen.getByText(/Попередній перегляд недоступний для цього формату файлу/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/браузер не підтримує/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/не підтримується браузером/i)).not.toBeInTheDocument()
  })

  it.each([
    ['no connection, no file yet', false, {}, true],
    ['no connection, the file is here', false, { blobUrl: 'blob:x', isLoading: false }, false],
    ['a file on its way', true, {}, false],
    ['a file that did not come', true, { hasError: true, isLoading: false }, true],
  ])('%s: a failure, not an endless load (online %s)', (_name, online, answer, failed) => {
    useApplicationResumeBlobMock.mockReturnValue({
      blobUrl: null,
      isLoading: true,
      hasError: false,
      isUnsupportedFormat: false,
      ...answer,
    })
    setOnline(online)
    renderDialog(true)
    expect(screen.queryAllByTestId('candidate-resume-preview-error')).toHaveLength(failed ? 1 : 0)
    act(() => setOnline(true))
  })

  describe('download button — blob already loaded (code-review round 2)', () => {
    it('downloads from the blob directly — no presigned-URL fetch at all', () => {
      useApplicationResumeBlobMock.mockReturnValue({
        blobUrl: 'blob:http://localhost/fake-resume-uuid',
        isLoading: false,
        hasError: false,
        isUnsupportedFormat: false,
      })
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      const appendSpy = vi.spyOn(document.body, 'appendChild')

      renderDialog(true)
      fireEvent.click(screen.getByTestId('resume-preview-download'))

      expect(clickSpy).toHaveBeenCalledTimes(1)
      expect(apiGet).not.toHaveBeenCalled()
      const anchor = appendSpy.mock.calls.find(
        (call) => call[0] instanceof HTMLAnchorElement,
      )?.[0] as HTMLAnchorElement
      expect(anchor).toBeDefined()
      expect(anchor.href).toBe('blob:http://localhost/fake-resume-uuid')
      expect(anchor.download).toBe('Иван Петров.pdf')

      clickSpy.mockRestore()
      appendSpy.mockRestore()
    })

    // code-review round 3: `application.fullName` comes straight from the
    // anonymous public apply form — an RLO (RIGHT-TO-LEFT OVERRIDE)
    // character in it must not reach `a.download` as-is, or a submitted
    // name can make a downloaded file's name display with a spoofed
    // extension (e.g. "cv.pdf" visually becomes "cv[reversed]exe").
    it('sanitizes an RLO character out of the download filename', () => {
      useApplicationResumeBlobMock.mockReturnValue({
        blobUrl: 'blob:http://localhost/fake-resume-uuid',
        isLoading: false,
        hasError: false,
        isUnsupportedFormat: false,
      })
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      const appendSpy = vi.spyOn(document.body, 'appendChild')
      const rlo = String.fromCodePoint(0x202e)

      renderDialog(true, vi.fn(), makeApplication({ fullName: `cv${rlo}fdp` }))
      fireEvent.click(screen.getByTestId('resume-preview-download'))

      const anchor = appendSpy.mock.calls.find(
        (call) => call[0] instanceof HTMLAnchorElement,
      )?.[0] as HTMLAnchorElement
      expect(anchor).toBeDefined()
      expect(anchor.download).not.toContain(rlo)
      expect(anchor.download).toBe('cvfdp.pdf')

      clickSpy.mockRestore()
      appendSpy.mockRestore()
    })
  })

  describe('download button — no blob yet, fallback (task-candidate-card-resume AC1 — mobile-safe navigation)', () => {
    const originalLocation = window.location

    beforeEach(() => {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...originalLocation, href: '' },
      })
    })

    afterEach(() => {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      })
    })

    it('refetches the presigned download URL then navigates via window.location.href', async () => {
      apiGet.mockResolvedValue({
        data: { url: 'https://r2.example/resume.pdf', expiresAt: '2026-01-01T00:10:00.000Z' },
      })
      renderDialog(true)
      fireEvent.click(screen.getByTestId('resume-preview-download'))
      await waitFor(() => expect(window.location.href).toBe('https://r2.example/resume.pdf'))
      expect(apiGet).toHaveBeenCalledWith(`/vacancies/${VAC_1}/applications/${APP_1}/resume-url`)
    })

    it('rejects a non-http(s) presigned URL instead of navigating (defence-in-depth)', async () => {
      apiGet.mockResolvedValue({
        data: { url: 'javascript:alert(1)', expiresAt: '2026-01-01T00:10:00.000Z' },
      })
      renderDialog(true)
      fireEvent.click(screen.getByTestId('resume-preview-download'))
      await waitFor(() => expect(apiGet).toHaveBeenCalled())
      expect(window.location.href).toBe('')
    })
  })

  it('close button calls onOpenChange(false)', () => {
    const onOpenChange = vi.fn()
    renderDialog(true, onOpenChange)
    fireEvent.click(screen.getByTestId('resume-preview-close'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
