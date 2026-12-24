/**
 * Owner 2026-12-05 (MANAGER documents follow-up of #1593): the profile Documents tab lists the
 * person's documents from the API (`?ownerId=<profile>`), read only. A MANAGER viewing one of his
 * people gets no upload and no delete — on the row or in the detail dialog — only download.
 * The real card and dialog render here; only data hooks and preview panes are stubbed.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const useDocuments = vi.hoisted(() => vi.fn())
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockRejectedValue(new Error('403')) } }))
vi.mock('@/hooks/use-documents', () => ({
  useDocuments,
  useDocumentDownloadUrl: () => ({
    data: null,
    isFetching: false,
    refetch: vi.fn().mockResolvedValue({ data: null }),
  }),
  useDeleteDocument: () => ({ mutate: vi.fn(), isPending: false }),
  useRestoreDocument: () => ({ mutate: vi.fn(), isPending: false }),
  useHardDeleteDocument: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/hooks/use-document-blob', () => ({
  useDocumentBlob: () => ({ blobUrl: null, isLoading: false, hasError: false }),
}))
vi.mock('@/components/documents/pdf-preview', () => ({ PdfPreview: () => null }))
vi.mock('@/components/documents/document-image', () => ({ DocumentImage: () => null }))

import { DocumentsTab } from '../DocumentsTab'

const PERSON_ID = '00000000-0000-0000-0000-000000000002'

const manager: SessionUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'manager@example.com',
  displayName: 'Manager',
  role: 'MANAGER',
  avatarUrl: null,
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}

const doc: Document = {
  id: '00000000-0000-0000-0000-000000000003',
  ownerId: PERSON_ID,
  projectId: null,
  category: 'RESUME',
  name: 'cv.pdf',
  originalName: 'CV.pdf',
  thumbnailS3Key: null,
  sizeBytes: 2048,
  mimeType: 'application/pdf',
  uploadedBy: manager.id,
  uploadedByDisplayName: 'Manager',
  deletedAt: null,
  deletedBy: null,
  createdAt: '2026-03-15T12:00:00.000Z',
}

function renderTab(viewer: SessionUser) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: () => <DocumentsTab userId={PERSON_ID} viewer={viewer} />,
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  useDocuments.mockReset()
  await loadCatalog('uk')
})

describe('DocumentsTab — the person’s documents, read only', () => {
  it('asks the API for this person’s documents', async () => {
    useDocuments.mockReturnValue({ data: [doc], isLoading: false })
    renderTab(manager)
    await screen.findByTestId('document-card')
    expect(useDocuments).toHaveBeenCalledWith({ ownerId: PERSON_ID, includeDeleted: false })
  })

  it('a failed first load is an error with a retry, not an empty list (P-M-8)', async () => {
    const refetch = vi.fn().mockResolvedValue({})
    const error = { response: { status: 500 } }
    useDocuments.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error,
      refetch,
    })
    renderTab(manager)
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити дані')
    expect(screen.queryByText('Тут з’являться документи профілю')).toBeNull()
    expect(screen.queryByTestId('profile-stale')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    [500, true],
    [403, false],
  ])('a refresh refused with %i keeps the rows: %s', async (status, kept) => {
    const error = { response: { status } }
    useDocuments.mockReturnValue({ data: [doc], isLoading: false, isError: true, error })
    renderTab(manager)
    await screen.findByText('Спробувати ще раз')
    expect(screen.queryByTestId('document-card') !== null).toBe(kept)
    expect(screen.queryByTestId('profile-stale') !== null).toBe(kept)
  })

  it('the first load shows neither an error nor the stale notice', async () => {
    useDocuments.mockReturnValue({ data: undefined, isLoading: true, isError: false, error: null })
    renderTab(manager)
    await screen.findByTestId('profile-documents-tab')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByTestId('profile-stale')).toBeNull()
  })

  it('MANAGER: download only — no upload, no delete on the card or in the dialog', async () => {
    useDocuments.mockReturnValue({ data: [doc], isLoading: false })
    renderTab(manager)

    const row = await screen.findByTestId('document-card')
    expect(screen.getByTestId('document-download')).toBeInTheDocument()
    expect(screen.queryByTestId('document-delete')).not.toBeInTheDocument()
    expect(screen.queryByText('Додати документ')).not.toBeInTheDocument()

    fireEvent.click(within(row).getByTestId('document-card-open'))
    expect(await screen.findByTestId('document-detail-download')).toBeInTheDocument()
    expect(screen.queryByTestId('document-detail-delete')).not.toBeInTheDocument()
  })

  it('an empty list: the profile empty state, no card', async () => {
    useDocuments.mockReturnValue({ data: [], isLoading: false })
    renderTab(manager)
    expect(await screen.findByText('Тут з’являться документи профілю')).toBeInTheDocument()
    expect(screen.queryByTestId('document-card')).not.toBeInTheDocument()
  })
})
