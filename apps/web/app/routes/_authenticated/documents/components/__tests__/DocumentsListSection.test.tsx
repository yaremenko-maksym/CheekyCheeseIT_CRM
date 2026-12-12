import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { Document, InvoiceListItem, SessionUser } from '@crm/shared'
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

const useDocumentsSpy = vi.fn()
vi.mock('@/hooks/use-documents', () => ({
  useDocuments: (...args: unknown[]) => {
    useDocumentsSpy(...args)
    return {
      data: documentsLoading ? undefined : documentsMock(),
      isLoading: documentsLoading,
    }
  },
}))

const invoicesMock = vi.fn<() => InvoiceListItem[] | undefined>(() => [])
const useInvoiceListSpy = vi.fn()
vi.mock('@/hooks/use-invoices', () => ({
  useInvoiceList: (...args: unknown[]) => {
    useInvoiceListSpy(...args)
    return { data: invoicesMock(), isLoading: false }
  },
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
          onOpenInvoice={vi.fn()}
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
          onOpenInvoice={vi.fn()}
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
          onOpenInvoice={vi.fn()}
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
          onOpenInvoice={vi.fn()}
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
        onOpenInvoice={vi.fn()}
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

// Issue #1615 group 5 (owner D3): the MANAGER INVOICE tab lists `GET /api/invoices`, not documents.
describe('DocumentsListSection — MANAGER invoice feed', () => {
  const manager: SessionUser = { ...viewer, role: 'MANAGER' }
  const invoice = (id: string, name: string): InvoiceListItem => ({
    transactionId: id,
    status: 'PENDING',
    type: 'SALARY',
    amount: '100.00',
    currency: 'USDT',
    counterpartyName: name,
    createdAt: '2026-01-01T00:00:00.000Z',
  })

  beforeEach(async () => {
    await loadCatalog('uk')
    useLocaleMock.mockReturnValue('uk')
    documentsLoading = false
    useDocumentsSpy.mockClear()
    useInvoiceListSpy.mockClear()
    documentsMock.mockReturnValue([mockDoc])
    invoicesMock.mockReturnValue([invoice('tx-b', 'Bohdan'), invoice('tx-a', 'Anna')])
  })

  it('lists his scope invoices from the invoices API, documents query off', () => {
    const onOpenInvoice = vi.fn()
    renderSection({ viewer: manager, categoryFilter: 'INVOICE', onOpenInvoice })
    expect(useInvoiceListSpy).toHaveBeenLastCalledWith({}, { enabled: true })
    expect(useDocumentsSpy.mock.lastCall?.[1]).toEqual({ enabled: false })
    const cards = within(screen.getByTestId('documents-invoice-feed')).getAllByTestId(
      /^invoice-card-tx-/,
    )
    expect(cards.map((c) => c.dataset.testid)).toEqual(['invoice-card-tx-a', 'invoice-card-tx-b'])
    expect(screen.queryByTestId('document-list')).toBeNull()
    fireEvent.click(screen.getByTestId('invoice-card-tx-b'))
    expect(onOpenInvoice).toHaveBeenCalledWith('tx-b')
  })

  it('search narrows the feed by counterparty name', () => {
    renderSection({ viewer: manager, categoryFilter: 'INVOICE', searchQuery: 'boh' })
    expect(screen.getByTestId('invoice-card-tx-b')).toBeInTheDocument()
    expect(screen.queryByTestId('invoice-card-tx-a')).toBeNull()
  })

  it('no invoices: the invoices empty state', () => {
    invoicesMock.mockReturnValue([])
    renderSection({ viewer: manager, categoryFilter: 'INVOICE' })
    expect(screen.getByTestId('documents-empty-invoices')).toHaveTextContent('Ще немає рахунків')
    expect(screen.queryByTestId('documents-invoice-feed')).toBeNull()
  })

  it('invoices not loaded yet (data undefined, not loading): the empty state, no cards', () => {
    invoicesMock.mockReturnValue(undefined)
    renderSection({ viewer: manager, categoryFilter: 'INVOICE' })
    expect(screen.getByTestId('documents-empty-invoices')).toBeInTheDocument()
    expect(screen.queryByTestId('documents-invoice-feed')).toBeNull()
  })

  it('a new search re-filters the feed without a refetch', () => {
    const { rerenderWith } = renderSection({ viewer: manager, categoryFilter: 'INVOICE' })
    expect(screen.getByTestId('invoice-card-tx-a')).toBeInTheDocument()
    rerenderWith({ viewer: manager, categoryFilter: 'INVOICE', searchQuery: 'boh' })
    expect(screen.queryByTestId('invoice-card-tx-a')).toBeNull()
    expect(screen.getByTestId('invoice-card-tx-b')).toBeInTheDocument()
  })

  it('grid and list views lay the feed out differently', () => {
    const { rerenderWith } = renderSection({
      viewer: manager,
      categoryFilter: 'INVOICE',
      view: 'grid',
    })
    expect(screen.getByTestId('documents-invoice-feed')).toHaveClass('grid')
    expect(screen.getByTestId('documents-invoice-feed')).not.toHaveClass('flex-col')
    rerenderWith({ viewer: manager, categoryFilter: 'INVOICE', view: 'list' })
    expect(screen.getByTestId('documents-invoice-feed')).toHaveClass('flex', 'flex-col')
    expect(screen.getByTestId('documents-invoice-feed')).not.toHaveClass('grid')
  })

  it('the documents query gets a category only when one is picked', () => {
    renderSection({ viewer: manager, categoryFilter: 'CONTRACT', ownerId: 'owner-1' })
    expect(useDocumentsSpy).toHaveBeenLastCalledWith(
      { category: 'CONTRACT', ownerId: 'owner-1', includeDeleted: false },
      { enabled: true },
    )
    renderSection({ viewer: manager, categoryFilter: 'ALL', includeDeleted: true })
    expect(useDocumentsSpy).toHaveBeenLastCalledWith(
      { ownerId: undefined, includeDeleted: true },
      { enabled: true },
    )
  })

  it('an owner filter left over from another tab is not a query: the invoices empty state', () => {
    invoicesMock.mockReturnValue([])
    renderSection({ viewer: manager, categoryFilter: 'INVOICE', ownerId: 'owner-1' })
    expect(screen.getByTestId('documents-empty-invoices')).toBeInTheDocument()
    expect(screen.queryByTestId('documents-empty-no-results')).toBeNull()
  })

  it('a search with no matching counterparty: the "nothing found" state', () => {
    renderSection({ viewer: manager, categoryFilter: 'INVOICE', searchQuery: 'zzz' })
    expect(screen.getByTestId('documents-empty-no-results')).toBeInTheDocument()
    expect(screen.queryByTestId('documents-empty-invoices')).toBeNull()
  })

  it('a whitespace-only search is not a query: the invoices empty state', () => {
    invoicesMock.mockReturnValue([])
    renderSection({ viewer: manager, categoryFilter: 'INVOICE', searchQuery: '   ' })
    expect(screen.getByTestId('documents-empty-invoices')).toBeInTheDocument()
    expect(screen.queryByTestId('documents-empty-no-results')).toBeNull()
  })

  it('the same owner filter on a documents tab is a query: the "nothing found" state', () => {
    documentsMock.mockReturnValue([])
    renderSection({ viewer: manager, categoryFilter: 'CONTRACT', ownerId: 'owner-1' })
    expect(screen.getByTestId('documents-empty-no-results')).toBeInTheDocument()
  })

  it('other categories and other roles stay on the documents feed', () => {
    renderSection({ viewer: manager, categoryFilter: 'CONTRACT' })
    expect(useInvoiceListSpy).toHaveBeenLastCalledWith({}, { enabled: false })
    expect(screen.queryByTestId('documents-invoice-feed')).toBeNull()
    renderSection({ viewer, categoryFilter: 'INVOICE' })
    expect(useInvoiceListSpy).toHaveBeenLastCalledWith({}, { enabled: false })
  })
})

// CR-M-5 (#1615 group 5): the invoice feed is windowed like the documents feed.
describe('DocumentsListSection — MANAGER invoice feed window', () => {
  const manager: SessionUser = { ...viewer, role: 'MANAGER' }
  // Zero-padded names keep the counterparty sort in index order.
  const invoices = (n: number): InvoiceListItem[] =>
    Array.from({ length: n }, (_, i) => {
      const k = String(i).padStart(2, '0')
      return {
        transactionId: `tx-${k}`,
        status: 'PENDING',
        type: 'SALARY',
        amount: '100.00',
        currency: 'USDT',
        counterpartyName: `cp-${k}`,
        createdAt: '2026-01-01T00:00:00.000Z',
      }
    })
  const cards = () =>
    within(screen.getByTestId('documents-invoice-feed')).getAllByTestId(/^invoice-card-tx-\d+$/)
  const more = () => screen.getByRole('button', { name: 'Показати ще' })
  const feed = (props: Partial<React.ComponentProps<typeof DocumentsListSection>> = {}) =>
    renderSection({ viewer: manager, categoryFilter: 'INVOICE', ...props })

  beforeEach(async () => {
    await loadCatalog('uk')
    useLocaleMock.mockReturnValue('uk')
    documentsLoading = false
    invoicesMock.mockReturnValue(invoices(95))
  })

  it('renders the first 40 cards and reveals the rest 40 at a time', () => {
    feed()
    expect(cards()).toHaveLength(40)
    expect(screen.getByTestId('documents-counter-INVOICE')).toHaveTextContent('95')
    fireEvent.click(more())
    expect(cards()).toHaveLength(80)
    fireEvent.click(more())
    expect(cards()).toHaveLength(95)
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
  })

  it('exactly one batch needs no «Показати ще»', () => {
    invoicesMock.mockReturnValue(invoices(40))
    feed()
    expect(cards()).toHaveLength(40)
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
  })

  it('a changed search, sort or view starts again from the first batch', () => {
    const { rerenderWith } = feed()
    fireEvent.click(more())
    expect(cards()).toHaveLength(80)
    rerenderWith({ viewer: manager, categoryFilter: 'INVOICE', searchQuery: 'cp' })
    expect(cards()).toHaveLength(40)
    fireEvent.click(more())
    rerenderWith({
      viewer: manager,
      categoryFilter: 'INVOICE',
      searchQuery: 'cp',
      sortKey: 'date_desc',
    })
    expect(cards()).toHaveLength(40)
    fireEvent.click(more())
    rerenderWith({
      viewer: manager,
      categoryFilter: 'INVOICE',
      searchQuery: 'cp',
      sortKey: 'date_desc',
      view: 'grid',
    })
    expect(cards()).toHaveLength(40)
  })

  it('a keyboard press moves focus to the first newly shown card', () => {
    feed()
    fireEvent.click(more(), { detail: 0 })
    expect(screen.getByTestId('invoice-card-tx-40')).toHaveFocus()
  })

  it('a pointer click keeps focus on «Показати ще» while more remain', () => {
    feed()
    const button = more()
    button.focus()
    fireEvent.click(button, { detail: 1 })
    expect(button).toHaveFocus()
  })

  it('a pointer click on the last batch moves focus to its first card (the button is gone)', () => {
    feed()
    fireEvent.click(more(), { detail: 1 })
    fireEvent.click(more(), { detail: 1 })
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
    expect(screen.getByTestId('invoice-card-tx-80')).toHaveFocus()
  })

  it('a pointer click that reveals exactly the rest also moves focus to its first card', () => {
    invoicesMock.mockReturnValue(invoices(80))
    feed()
    fireEvent.click(more(), { detail: 1 })
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull()
    expect(screen.getByTestId('invoice-card-tx-40')).toHaveFocus()
  })
})
