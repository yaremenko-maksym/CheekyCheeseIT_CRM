/** White on the plain destructive fill is 3.58:1: what deletes or drops is outlined instead. */
import type { ReactNode } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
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

vi.mock('@/lib/axios', () => ({ api: { get: () => new Promise(() => {}) } }))

import { DeleteCustomVariableDialog } from '@/components/contracts/AddCustomVariableDialog'
import { DocumentCard } from '@/components/documents/document-card'
import { DocumentDetailDialog } from '@/components/documents/document-detail-dialog'
import { Question } from '@/routes/_authenticated/admin/components/publish/Question'
import {
  HardDeleteConfirm,
  MoveToArchiveConfirm,
} from '@/routes/_authenticated/documents/components/DocumentConfirms'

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
const doc: Document = {
  id: '00000000-0000-0000-0000-000000000003',
  ownerId: admin.id,
  projectId: null,
  category: 'RESUME',
  name: 'cv.png',
  originalName: 'CV.png',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'image/png',
  uploadedBy: admin.id,
  uploadedByDisplayName: 'Viewer',
  deletedAt: '2026-03-16T12:00:00.000Z',
  deletedBy: admin.id,
  createdAt: '2026-03-15T12:00:00.000Z',
}
const nothing = () => {}
const confirm = { doc, busy: false, onClose: nothing, onConfirm: nothing }

beforeEach(() => loadCatalog('uk'))

async function draw(view: ReactNode, name: string) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => view }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return screen.findByRole('button', { name })
}

function expectOutlined(button: HTMLElement) {
  expect(button).toHaveClass('border', 'border-destructive', 'bg-transparent', 'text-destructive')
  expect(button).not.toHaveClass('bg-destructive')
  expect(button).not.toHaveClass('text-white')
  expect(button).not.toHaveClass('text-destructive-foreground')
}

it.each([
  [
    'dropping an unpublished text',
    <Question open title="?" text="" keep="Keep" drop="Drop" onKeep={nothing} onDrop={nothing} />,
    'Drop',
  ],
  ['a move to the archive', <MoveToArchiveConfirm {...confirm} />, 'Перенести в архів'],
  [
    'a hard delete on the documents screen',
    <HardDeleteConfirm {...confirm} owner="Viewer" />,
    'Видалити назавжди',
  ],
  [
    'the delete of a variable',
    <DeleteCustomVariableDialog
      open
      onOpenChange={nothing}
      variableKey="city"
      onConfirm={nothing}
    />,
    'Видалити',
  ],
])('%s is outlined', async (_what, view, name) => {
  expectOutlined(await draw(view, name))
})

it.each([
  ['card', <DocumentCard doc={doc} viewer={admin} />],
  ['details', <DocumentDetailDialog doc={doc} viewer={admin} open onOpenChange={nothing} />],
])('the hard delete of the %s is outlined, its question too', async (_where, view) => {
  const button = await draw(view, 'Видалити назавжди')
  expectOutlined(button)
  fireEvent.click(button)
  const question = await screen.findByRole('alertdialog')
  expectOutlined(within(question).getByRole('button', { name: 'Видалити назавжди' }))
})
