/**
 * An archived document on the card, the row and in the details: the API refuses its file with a 404,
 * so nothing asks for it, and what the administrator can still do with it is reachable by a finger.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

import { api } from '@/lib/axios'
import { DocumentCard } from '../document-card'
import { DocumentRow } from '../document-row'
import { DocumentDetailDialog } from '../document-detail-dialog'

const OWNER_ID = '00000000-0000-0000-0000-000000000002'
const ARCHIVED_FILE = 'Документ в архіві. Файл можна переглянути після відновлення'

const admin: SessionUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'admin@example.com',
  displayName: 'Admin',
  role: 'ADMIN',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const pdf: Document = {
  id: '00000000-0000-0000-0000-000000000003',
  ownerId: OWNER_ID,
  projectId: null,
  category: 'SCAN',
  name: 'act.pdf',
  originalName: 'Act.pdf',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: OWNER_ID,
  uploadedByDisplayName: 'Owner',
  deletedAt: '2026-01-02T00:00:00.000Z',
  deletedBy: admin.id,
  createdAt: '2026-01-01T00:00:00.000Z',
}
const image: Document = { ...pdf, originalName: 'Scan.png', mimeType: 'image/png' }

const get = vi.mocked(api.get)

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  get.mockRejectedValue(new Error('404'))
})

async function show(ui: ReactNode, testId: string) {
  const rootRoute = createRootRoute({ component: () => <>{ui}</> })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return screen.findByTestId(testId)
}

const details = (doc: Document) => (
  <DocumentDetailDialog open onOpenChange={() => undefined} doc={doc} viewer={admin} />
)

describe('details of an archived document', () => {
  it.each([
    ['PDF', pdf],
    ['image', image],
  ])('%s: says when the file can be viewed, and asks for no file', async (_kind, doc) => {
    expect(await show(details(doc), 'document-archived-file')).toHaveTextContent(ARCHIVED_FILE)
    expect(get).not.toHaveBeenCalled()
  })

  it('the preview is asked for after a restore', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { ...pdf, deletedAt: null } })
    const restore = await show(details(pdf), 'document-detail-restore')
    await act(async () => fireEvent.click(restore))
    await waitFor(() => expect(get).toHaveBeenCalledWith(`/documents/${pdf.id}/download`))
    expect(screen.queryByTestId('document-archived-file')).not.toBeInTheDocument()
  })
})

it('the card of an image that is not archived asks for its thumbnail', async () => {
  await show(<DocumentCard doc={{ ...image, deletedAt: null }} viewer={admin} />, 'document-card')
  await waitFor(() => expect(get).toHaveBeenCalledWith(`/documents/${image.id}/thumbnail`))
})

it('the card of an archived image asks for no thumbnail', async () => {
  await show(<DocumentCard doc={image} viewer={admin} />, 'document-card')
  expect(get).not.toHaveBeenCalled()
})

it.each([
  ['document-restore', 'max-lg:min-h-11', <DocumentCard key="c" doc={pdf} viewer={admin} />],
  ['document-hard-delete', 'max-lg:min-h-11', <DocumentCard key="c" doc={pdf} viewer={admin} />],
  // The buttons of the row are an icon alone, so they need the width too.
  [
    'document-row-restore',
    'max-lg:min-h-11 max-lg:min-w-11',
    <DocumentRow key="r" doc={pdf} viewer={admin} />,
  ],
  [
    'document-row-hard-delete',
    'max-lg:min-h-11 max-lg:min-w-11',
    <DocumentRow key="r" doc={pdf} viewer={admin} />,
  ],
])('%s has %s: 44 px below 1024 px', async (testId, size, ui) => {
  expect(await show(ui, testId)).toHaveClass(size)
})

it.each(['document-detail-close', 'document-detail-restore', 'document-detail-hard-delete'])(
  '%s in the details: 44 px below 1024 px, the footer sets it',
  async (testId) => {
    const footer = await show(details(pdf), 'document-detail-footer')
    expect(footer).toHaveClass('max-lg:[&>button]:min-h-11')
    expect(footer).toContainElement(screen.getByTestId(testId))
  },
)
