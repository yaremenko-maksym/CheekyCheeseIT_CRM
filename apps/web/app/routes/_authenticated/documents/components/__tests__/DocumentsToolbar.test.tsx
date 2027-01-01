import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { DocumentsToolbar, type DocumentsToolbarProps } from '../DocumentsToolbar'

function renderToolbar(props: Partial<DocumentsToolbarProps> = {}) {
  return render(
    <I18nTestProvider>
      <DocumentsToolbar
        searchInput=""
        onSearchInputChange={vi.fn()}
        onClearSearch={vi.fn()}
        showOwnerFilter={false}
        invoiceFeed={false}
        ownerFilter=""
        onOwnerFilterChange={vi.fn()}
        users={undefined}
        categoryFilter="ALL"
        onCategoryFilterChange={vi.fn()}
        availableCategories={[]}
        sortKey="date_desc"
        onSortKeyChange={vi.fn()}
        view="list"
        onViewChange={vi.fn()}
        {...props}
      />
    </I18nTestProvider>,
  )
}

// COPY-L-1 (#1615 group 5): the MANAGER invoice feed is searched by counterparty.
describe('DocumentsToolbar — search placeholder', () => {
  it('uk: other tabs search by name, the MANAGER invoice feed by counterparty', async () => {
    await loadCatalog('uk')
    const { unmount } = renderToolbar()
    expect(screen.getByTestId('documents-search')).toHaveAttribute(
      'placeholder',
      'Пошук за назвою…',
    )
    unmount()
    renderToolbar({ invoiceFeed: true, categoryFilter: 'INVOICE' })
    expect(screen.getByTestId('documents-search')).toHaveAttribute(
      'placeholder',
      'Пошук за контрагентом…',
    )
  })

  it('en: "Search by name…" vs "Search by counterparty…"', async () => {
    await loadCatalog('en')
    const { unmount } = renderToolbar()
    expect(screen.getByTestId('documents-search')).toHaveAttribute('placeholder', 'Search by name…')
    unmount()
    renderToolbar({ invoiceFeed: true, categoryFilter: 'INVOICE' })
    expect(screen.getByTestId('documents-search')).toHaveAttribute(
      'placeholder',
      'Search by counterparty…',
    )
  })
})

describe('DocumentsToolbar — clearing the search', () => {
  it('has one clear icon: ours, and the one of the browser is hidden', async () => {
    await loadCatalog('uk')
    const onClearSearch = vi.fn()
    renderToolbar({ searchInput: 'cv', onClearSearch })
    expect(screen.getByTestId('documents-search')).toHaveClass(
      '[&::-webkit-search-cancel-button]:appearance-none',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(onClearSearch).toHaveBeenCalledTimes(1)
  })

  it('a typed text ends before the clear button, an empty field needs no room for it', async () => {
    await loadCatalog('uk')
    const { unmount } = renderToolbar({ searchInput: 'cv' })
    expect(screen.getByTestId('documents-search')).toHaveClass('pr-11')
    unmount()
    renderToolbar()
    expect(screen.getByTestId('documents-search')).not.toHaveClass('pr-11')
  })
})
