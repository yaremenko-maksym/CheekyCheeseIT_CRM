/** Two presses before the next render: every write of the card and of the dialog goes out once. */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
vi.mock('@/lib/axios', () => ({ api }))
vi.mock('@/hooks/use-document-blob', () => ({
  useDocumentBlob: () => ({ blobUrl: null, isLoading: false, hasError: false }),
}))
vi.mock('../pdf-preview', () => ({ PdfPreview: () => null }))

import { DocumentCard } from '../document-card'
import { DocumentDetailDialog } from '../document-detail-dialog'
import { DocumentsTab } from '@/components/user-profile/tabs/DocumentsTab'

const admin: SessionUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  role: 'ADMIN',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const active: Document = {
  id: '00000000-0000-0000-0000-000000000003',
  ownerId: admin.id,
  projectId: null,
  category: 'RESUME',
  name: 'cv.pdf',
  originalName: 'CV.pdf',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: admin.id,
  uploadedByDisplayName: 'Viewer',
  deletedAt: null,
  deletedBy: null,
  createdAt: '2026-03-15T12:00:00.000Z',
}
const deleted: Document = {
  ...active,
  deletedAt: '2026-03-16T12:00:00.000Z',
  deletedBy: admin.id,
}

const card = (doc: Document) => <DocumentCard doc={doc} viewer={admin} />
const dialog = (doc: Document) => (
  <DocumentDetailDialog doc={doc} viewer={admin} open onOpenChange={() => {}} />
)

function draw(surface: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => surface }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <I18nTestProvider>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  api.get.mockRejectedValue(new Error('no file in unit test'))
  api.post.mockImplementation(() => new Promise(() => {}))
  api.delete.mockImplementation(() => new Promise(() => {}))
})

const ARCHIVE = 'Перенести в архів'
const ERASE = 'Видалити назавжди'

it.each([
  ['card', 'delete', card(active), 'document-delete', ARCHIVE, api.delete],
  ['card', 'restore', card(deleted), 'document-restore', null, api.post],
  ['card', 'hard delete', card(deleted), 'document-hard-delete', ERASE, api.delete],
  ['dialog', 'delete', dialog(active), 'document-detail-delete', ARCHIVE, api.delete],
  ['dialog', 'restore', dialog(deleted), 'document-detail-restore', null, api.post],
  ['dialog', 'hard delete', dialog(deleted), 'document-detail-hard-delete', ERASE, api.delete],
])('%s: %s goes out once', async (_where, _what, surface, id, question, write) => {
  draw(surface)
  let button = await screen.findByTestId(id)
  if (question) {
    act(() => button.click())
    button = within(await screen.findByRole('alertdialog')).getByRole('button', { name: question })
  }
  act(() => {
    button.click()
    button.click()
  })
  await waitFor(() => expect(write).toHaveBeenCalled())
  expect(write).toHaveBeenCalledTimes(1)
  // Until the answer the way to it stays closed.
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  fireEvent.click(screen.getByTestId(id))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(write).toHaveBeenCalledTimes(1)
})

it.each([
  ['card', card(active), 'document-delete'],
  ['dialog', dialog(active), 'document-detail-delete'],
])('%s: the delete button keeps the focus while it waits and after a refusal', async (...row) => {
  const [, surface, id] = row
  let refuse = () => {}
  api.delete.mockImplementation(
    () => new Promise((_, reject) => (refuse = () => reject(new Error('refused')))),
  )
  draw(surface)
  const button = await screen.findByTestId(id)
  act(() => button.focus())
  fireEvent.click(button)
  const question = await screen.findByRole('alertdialog')
  fireEvent.click(within(question).getByRole('button', { name: ARCHIVE }))
  await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
  expect(button).toHaveClass('aria-disabled:opacity-50')
  await waitFor(() => expect(button).toHaveFocus())
  await act(async () => refuse())
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  expect(button).toHaveFocus()
})

it('after a refusal the same button sends again', async () => {
  api.post.mockRejectedValueOnce(new Error('refused'))
  draw(card(deleted))
  const button = await screen.findByTestId('document-restore')
  fireEvent.click(button)
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
})

it('in the documents of a profile the write of one does not hold up another', async () => {
  const docs = ['Перший.pdf', 'Другий.pdf'].map((originalName, i) => ({
    ...active,
    id: `00000000-0000-0000-0000-00000000001${i}`,
    originalName,
  }))
  api.get.mockImplementation(async (path: string) => {
    if (path !== '/documents') throw new Error('no file in unit test')
    return { data: docs }
  })
  draw(<DocumentsTab userId={admin.id} viewer={admin} />)
  for (const doc of docs) {
    const [title] = await screen.findAllByText(doc.originalName)
    fireEvent.click(title!)
    fireEvent.click(screen.getByTestId('document-detail-delete'))
    const question = await screen.findByRole('alertdialog')
    fireEvent.click(within(question).getByRole('button', { name: ARCHIVE }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`/documents/${doc.id}`))
    await waitFor(() => expect(screen.queryByTestId('document-detail-delete')).toBeNull())
  }
  expect(api.delete).toHaveBeenCalledTimes(2)
})
