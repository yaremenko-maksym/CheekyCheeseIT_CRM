/**
 * Who sees delete, restore and delete for good, on each of the three places that offer them:
 * every mix of deleted or not, kind of document and viewer.
 */
import type { ReactNode } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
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

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockRejectedValue(new Error('403')) } }))
vi.mock('@/hooks/use-documents', () => ({
  useDocumentDownloadUrl: () => ({ data: null, isFetching: false, refetch: vi.fn() }),
  useDeleteDocument: () => ({ mutate: vi.fn(), isPending: false }),
  useRestoreDocument: () => ({ mutate: vi.fn(), isPending: false }),
  useHardDeleteDocument: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/hooks/use-document-blob', () => ({
  useDocumentBlob: () => ({ blobUrl: null, isLoading: false, hasError: false }),
}))
vi.mock('@/components/user-profile/contract/useEmployeeContract', () => ({
  fetchContractPdfBlob: vi.fn().mockRejectedValue(new Error('no pdf in unit test')),
}))
vi.mock('../pdf-preview', () => ({ PdfPreview: () => null }))

import { DocumentCard } from '../document-card'
import { DocumentDetailDialog } from '../document-detail-dialog'
import { DocumentRow } from '../document-row'

const other: SessionUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  role: 'SENIOR',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const owner: SessionUser = { ...other, id: '00000000-0000-0000-0000-000000000002' }
const admin: SessionUser = { ...other, role: 'ADMIN' }

const base: Document = {
  id: '00000000-0000-0000-0000-000000000003',
  ownerId: owner.id,
  projectId: null,
  category: 'RESUME',
  name: 'cv.pdf',
  originalName: 'CV.pdf',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: owner.id,
  uploadedByDisplayName: 'Owner',
  deletedAt: null,
  deletedBy: null,
  createdAt: '2026-03-15T12:00:00.000Z',
}
const kinds: Record<string, Partial<Document>> = {
  plain: {},
  receipt: { category: 'RECEIPT' },
  invoice: { category: 'INVOICE' },
  contract: { category: 'CONTRACT', source: 'employee_contract' },
  held: { category: 'RECEIPT', heldByTransaction: true },
}

type Props = { doc: Document; viewer: SessionUser }

beforeEach(async () => {
  await loadCatalog('uk')
})

/** The actions offered to each viewer, as `who: action`. */
async function offered(Surface: (props: Props) => ReactNode, ready: string, doc: Document) {
  const found: string[] = []
  for (const [who, viewer] of Object.entries({ owner, admin, other })) {
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <Surface doc={doc} viewer={viewer} /> }),
      history: createMemoryHistory({ initialEntries: ['/'] }),
    })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    await screen.findByTestId(ready)
    for (const action of ['delete', 'restore', 'hard-delete']) {
      if (screen.queryByTestId(new RegExp(`^document-(row-|detail-)?${action}$`)))
        found.push(`${who}: ${action}`)
    }
    cleanup()
  }
  return found
}

const DELETE = ['owner: delete', 'admin: delete']
const FROM_THE_BIN = ['admin: restore', 'admin: hard-delete']

describe.each([
  { surface: 'card', Surface: DocumentCard, ready: 'document-card' },
  { surface: 'row', Surface: DocumentRow, ready: 'document-row' },
  {
    surface: 'dialog',
    Surface: (props: Props) => (
      <DocumentDetailDialog open onOpenChange={() => undefined} {...props} />
    ),
    ready: 'document-detail-close',
  },
])('actions of a document in the $surface', ({ Surface, ready }) => {
  it.each([
    { state: 'active', kind: 'plain', expected: DELETE },
    { state: 'active', kind: 'receipt', expected: [] },
    { state: 'active', kind: 'invoice', expected: [] },
    { state: 'active', kind: 'contract', expected: [] },
    { state: 'deleted', kind: 'plain', expected: FROM_THE_BIN },
    { state: 'deleted', kind: 'receipt', expected: FROM_THE_BIN },
    { state: 'deleted', kind: 'invoice', expected: FROM_THE_BIN },
    { state: 'deleted', kind: 'contract', expected: [] },
  ])('$state $kind', async ({ state, kind, expected }) => {
    const deletedAt = state === 'deleted' ? '2026-04-01T12:00:00.000Z' : null
    const doc = { ...base, ...kinds[kind], deletedAt }
    expect(await offered(Surface, ready, doc)).toEqual(expected)
  })
})

const DetailDialog = (props: Props) => (
  <DocumentDetailDialog open onOpenChange={() => undefined} {...props} />
)

// The API refuses the permanent delete of a document that a transaction still holds.
it.each([
  { surface: 'card', Surface: DocumentCard, ready: 'document-card' },
  { surface: 'row', Surface: DocumentRow, ready: 'document-row' },
  { surface: 'dialog', Surface: DetailDialog, ready: 'document-detail-close' },
])('a deleted document a transaction holds: the $surface offers only its restore', async (row) => {
  const doc = { ...base, ...kinds.held, deletedAt: '2026-04-01T12:00:00.000Z' }
  expect(await offered(row.Surface, row.ready, doc)).toEqual(['admin: restore'])
})
