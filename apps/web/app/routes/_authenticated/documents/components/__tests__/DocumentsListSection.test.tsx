import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

const useLocaleMock = vi.fn()
const sortDocumentsSpy = vi.fn()
const documentsMock = vi.fn<() => Document[]>()
let documentsLoading = false

vi.mock('@/lib/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/i18n')>()
  return {
    ...actual,
    useLocale: () => useLocaleMock(),
  }
})

vi.mock('@/lib/documents-filter-sort', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/documents-filter-sort')>()
  return {
    ...actual,
    sortDocuments: (...args: Parameters<typeof actual.sortDocuments>) => {
      sortDocumentsSpy(...args)
      return actual.sortDocuments(...args)
    },
  }
})

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: { children?: React.ReactNode }) => <a {...props}>{children}</a>,
}))

const mockDoc: Document = {
  id: 'doc-1',
  ownerId: 'owner-1',
  projectId: null,
  category: 'RESUME',
  name: 'resume.pdf',
  originalName: null,
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: 'owner-1',
  uploadedByDisplayName: null,
  deletedAt: null,
  deletedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  invoiceTransactionId: null,
  invoicePendingSignature: false,
  source: undefined,
  statusBadge: null,
}

vi.mock('@/hooks/use-documents', () => ({
  useDocuments: () => ({
    data: documentsLoading ? undefined : documentsMock(),
    isLoading: documentsLoading,
  }),
}))

vi.mock('@/components/documents/document-list', () => ({
  DocumentList: (props: { documents: Document[]; loading: boolean }) => (
    <div
      data-testid="document-list"
      data-loading={String(props.loading)}
      data-count={props.documents.length}
    />
  ),
}))

vi.mock('@/components/documents/document-row', () => ({
  // Mirrors the real row's focus target: a button inside the `data-doc-id` element.
  DocumentRow: ({ doc }: { doc: Document }) => (
    <div data-testid="document-row" data-doc-id={doc.id}>
      <button type="button">{doc.name}</button>
    </div>
  ),
}))

import { DocumentsListSection } from '../DocumentsListSection'

const viewer: SessionUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  role: 'ADMIN',
  avatarUrl: null,
  seniorSharePercent: 0,
  locale: 'en',
}

describe('DocumentsListSection — locale-aware sorting', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    sortDocumentsSpy.mockClear()
    useLocaleMock.mockReturnValue('en')
    documentsMock.mockReturnValue([mockDoc])
  })

  it('passes the active locale from useLocale() to sortDocuments', () => {
    useLocaleMock.mockReturnValue('en')

    render(
      <I18nTestProvider>
        <DocumentsListSection
          viewer={viewer}
          categoryFilter="ALL"
          includeDeleted={false}
          statusTab="ACTIVE"
          onOpen={vi.fn()}
          view="grid"
          searchQuery=""
          sortKey="name_asc"
        />
      </I18nTestProvider>,
    )

    expect(sortDocumentsSpy).toHaveBeenCalledWith(
      expect.anything(),
      'name_asc',
      'en',
      expect.anything(),
    )
  })

  it('re-sorts with the updated locale when useLocale() changes', () => {
    useLocaleMock.mockReturnValue('en')

    const { rerender } = render(
      <I18nTestProvider>
        <DocumentsListSection
          viewer={viewer}
          categoryFilter="ALL"
          includeDeleted={false}
          statusTab="ACTIVE"
          onOpen={vi.fn()}
          view="grid"
          searchQuery=""
          sortKey="name_asc"
        />
      </I18nTestProvider>,
    )

    expect(sortDocumentsSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      'name_asc',
      'en',
      expect.anything(),
    )

    useLocaleMock.mockReturnValue('uk')

    rerender(
      <I18nTestProvider>
        <DocumentsListSection
          viewer={viewer}
          categoryFilter="ALL"
          includeDeleted={false}
          statusTab="ACTIVE"
          onOpen={vi.fn()}
          view="grid"
          searchQuery=""
          sortKey="name_asc"
        />
      </I18nTestProvider>,
    )

    expect(sortDocumentsSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      'name_asc',
      'uk',
      expect.anything(),
    )
  })
})

describe('DocumentsListSection — large lists', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    useLocaleMock.mockReturnValue('uk')
    documentsMock.mockReturnValue(
      Array.from({ length: 95 }, (_, i) => ({ ...mockDoc, id: `doc-${i}`, name: `doc-${i}.pdf` })),
    )
  })

  // Rendering every document at once froze the page (620 docs: ~22k DOM nodes, one 575-831 ms task).
  it('renders the first batch only and reveals the rest on demand', () => {
    render(
      <I18nTestProvider>
        <DocumentsListSection
          viewer={viewer}
          categoryFilter="ALL"
          includeDeleted={false}
          statusTab="ACTIVE"
          onOpen={vi.fn()}
          view="list"
          searchQuery=""
          sortKey="name_asc"
        />
      </I18nTestProvider>,
    )

    expect(screen.getAllByTestId('document-row')).toHaveLength(40)
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }))
    expect(screen.getAllByTestId('document-row')).toHaveLength(80)
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }))
    expect(screen.getAllByTestId('document-row')).toHaveLength(95)
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
  })
})

function renderSection(props: Partial<React.ComponentProps<typeof DocumentsListSection>> = {}) {
  const ui = (extra: typeof props) => (
    <I18nTestProvider>
      <DocumentsListSection
        viewer={viewer}
        categoryFilter="ALL"
        includeDeleted={false}
        statusTab="ACTIVE"
        onOpen={vi.fn()}
        view="list"
        searchQuery=""
        sortKey="name_asc"
        {...extra}
      />
    </I18nTestProvider>
  )
  const result = render(ui(props))
  return { ...result, rerenderWith: (next: typeof props) => result.rerender(ui(next)) }
}

// Zero-padded names keep the name sort in index order.
const docs = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const name = `doc-${String(i).padStart(2, '0')}`
    return { ...mockDoc, id: name, name: `${name}.pdf` }
  })

describe('DocumentsListSection — loading, empty and grid', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    useLocaleMock.mockReturnValue('uk')
    documentsLoading = false
  })

  it('while loading: nothing before the pending delay, then the counter and list skeletons', async () => {
    documentsLoading = true
    renderSection()
    expect(screen.queryByTestId('document-list')).toBeNull()
    await expectRoutePendingPhases()
    const list = screen.getByTestId('document-list')
    expect(list).toHaveAttribute('data-loading', 'true')
    expect(list).toHaveAttribute('data-count', '0')
    documentsLoading = false
  })

  it('no documents: the empty state, no list', () => {
    documentsMock.mockReturnValue([])
    renderSection()
    expect(screen.getByText('Ще немає документів')).toBeInTheDocument()
    expect(screen.queryByTestId('document-list')).toBeNull()
  })

  it('grid view hands the first batch to the grid, loaded', () => {
    documentsMock.mockReturnValue(docs(45))
    renderSection({ view: 'grid' })
    const list = screen.getByTestId('document-list')
    expect(list).toHaveAttribute('data-loading', 'false')
    expect(list).toHaveAttribute('data-count', '40')
    expect(screen.queryByTestId('documents-list-view')).toBeNull()
  })

  it('exactly one batch needs no «Показати ще»', () => {
    documentsMock.mockReturnValue(docs(40))
    renderSection()
    expect(screen.getAllByTestId('document-row')).toHaveLength(40)
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
  })

  it('a changed query starts again from the first batch', () => {
    documentsMock.mockReturnValue(docs(95))
    const { rerenderWith } = renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }))
    expect(screen.getAllByTestId('document-row')).toHaveLength(80)
    rerenderWith({ searchQuery: 'doc' })
    expect(screen.getAllByTestId('document-row')).toHaveLength(40)
  })
})

describe('DocumentsListSection — focus after «Показати ще»', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    useLocaleMock.mockReturnValue('uk')
    documentsLoading = false
    documentsMock.mockReturnValue(docs(95))
  })

  it('a keyboard press moves focus to the first newly shown document', () => {
    renderSection()
    // A keyboard activation of a button dispatches a click with detail 0.
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }), { detail: 0 })
    expect(screen.getByRole('button', { name: 'doc-40.pdf' })).toHaveFocus()
  })

  it('a pointer click keeps focus on «Показати ще» while more remain', () => {
    renderSection()
    const more = screen.getByRole('button', { name: 'Показати ще' })
    more.focus()
    fireEvent.click(more, { detail: 1 })
    expect(more).toHaveFocus()
  })

  it('a pointer click on the last batch moves focus to its first document (the button is gone)', () => {
    renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }), { detail: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }), { detail: 1 })
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
    expect(screen.getByRole('button', { name: 'doc-80.pdf' })).toHaveFocus()
  })

  it('a pointer click that reveals exactly the rest also moves focus to its first document', () => {
    documentsMock.mockReturnValue(docs(80))
    renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }), { detail: 1 })
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
    expect(screen.getByRole('button', { name: 'doc-40.pdf' })).toHaveFocus()
  })
})
