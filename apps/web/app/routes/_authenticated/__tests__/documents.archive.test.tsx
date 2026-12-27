/** The documents page of an ADMIN: what each status tab shows, and where the focus is after a restore. */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Document } from '@crm/shared'
import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { search } = vi.hoisted(() => ({ search: { view: 'list' } }))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', role: 'ADMIN', displayName: 'A', locale: 'uk' },
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({
    options,
    useSearch: () => search,
    useNavigate: () => vi.fn(),
  }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))

import { api } from '@/lib/axios'
import { Route } from '../documents'

const doc = (id: string, name: string, deletedAt: string | null): Document => ({
  id,
  ownerId: '00000000-0000-4000-8000-0000000000aa',
  projectId: null,
  category: 'RESUME',
  name,
  originalName: null,
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: '00000000-0000-4000-8000-0000000000aa',
  uploadedByDisplayName: null,
  deletedAt,
  deletedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  invoiceTransactionId: null,
  invoicePendingSignature: false,
  source: undefined,
  statusBadge: null,
})
const ACTIVE = doc('00000000-0000-4000-8000-000000000001', 'active.pdf', null)
const ARCHIVED = doc(
  '00000000-0000-4000-8000-000000000002',
  'archived.pdf',
  '2026-01-02T00:00:00.000Z',
)

/** The API's own rule: archived documents come only when they are asked for. */
let stored: Document[]

beforeEach(async () => {
  search.view = 'list'
  stored = [ACTIVE, ARCHIVED]
  await loadCatalog('uk')
  vi.mocked(api.get).mockImplementation(((url: string, config?: { params?: object }) =>
    Promise.resolve({
      data:
        url === '/documents'
          ? stored.filter((d) => !d.deletedAt || 'includeDeleted' in (config?.params ?? {}))
          : [],
    })) as never)
  vi.mocked(api.post).mockImplementation((() => {
    stored = [ACTIVE, { ...ARCHIVED, deletedAt: null }]
    return Promise.resolve({ data: stored[1] })
  }) as never)
})

function open() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <main id={SHELL_CONTENT_ID} tabIndex={-1} data-testid="content">
        <Page />
      </main>
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}
const tab = (name: string) => userEvent.click(screen.getByRole('radio', { name }))

describe('the status tabs', () => {
  it('«Активні» shows the active documents only', async () => {
    open()
    expect(await screen.findByText('active.pdf')).toBeInTheDocument()
    expect(screen.queryByText('archived.pdf')).toBeNull()
  })

  it('«Усі» shows the archived documents too', async () => {
    open()
    await tab('Усі')
    expect(await screen.findByText('archived.pdf')).toBeInTheDocument()
    expect(screen.getByText('active.pdf')).toBeInTheDocument()
  })

  it('«Архів» shows the archived documents only', async () => {
    open()
    await tab('Архів')
    expect(await screen.findByText('archived.pdf')).toBeInTheDocument()
    expect(screen.queryByText('active.pdf')).toBeNull()
  })
})

describe('after a restore', () => {
  it.each([
    ['list', 'Архів', 'document-row-restore'],
    ['grid', 'Архів', 'document-restore'],
    // Here the document stays in the list, and only its button goes.
    ['list', 'Усі', 'document-row-restore'],
    ['grid', 'Усі', 'document-restore'],
  ])('%s, «%s»: the focus goes to the content of the page', async (view, name, button) => {
    search.view = view
    open()
    await tab(name)
    await userEvent.click(await screen.findByTestId(button))
    await waitFor(() => expect(screen.queryByTestId(button)).toBeNull())
    await waitFor(() => expect(screen.getByTestId('content')).toHaveFocus())
  })
})
