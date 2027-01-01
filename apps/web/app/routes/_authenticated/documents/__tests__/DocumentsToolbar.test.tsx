/** The filters by themselves: their names, what marks a chosen one, and their size under a finger. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { UserProfileDto } from '@crm/shared'
import { DocumentsPager } from '../components/DocumentsPager'
import { DocumentsToolbar, type DocumentsToolbarProps } from '../components/DocumentsToolbar'

const NO_FILTERS = { category: 'ALL', ownerId: 'ALL', archive: false } as const

function toolbar(
  device: DocumentsToolbarProps['device'],
  filters: Partial<DocumentsToolbarProps['filters']> = {},
  props: Partial<DocumentsToolbarProps> = {},
) {
  render(
    <I18nTestProvider>
      <DocumentsToolbar
        device={device}
        searchInput=""
        onSearchInputChange={vi.fn()}
        filters={{ ...NO_FILTERS, ...filters } as DocumentsToolbarProps['filters']}
        onFiltersChange={vi.fn()}
        sortKey="date_desc"
        onSortKeyChange={vi.fn()}
        availableCategories={['RESUME', 'SCAN']}
        showOwnerFilter
        showArchive
        users={[{ id: 'u1', displayName: 'Марта Демо', email: 'm@test.com' } as UserProfileDto]}
        invoiceFeed={false}
        action={<button type="button">Додати файл</button>}
        {...props}
      />
    </I18nTestProvider>,
  )
}
const CATEGORY = 'documents-category-filter'
const OWNER = 'documents-owner-filter'
const ARCHIVE = 'documents-archive'
const SORT = 'documents-sort'
const byId = (id: string) => screen.getByTestId(id)
const isBefore = (first: Element, second: Element) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

beforeEach(() => loadCatalog('uk'))

describe('the names', () => {
  it('the search says what it looks in', () => {
    toolbar('desktop')
    const field = screen.getByRole('searchbox', { name: 'Пошук за назвою' })
    expect(field).toHaveAttribute('placeholder', 'Пошук за назвою')
    // The sign lies over the field: a press on it has to reach the field.
    // eslint-disable-next-line testing-library/no-node-access -- a decorative icon has no role to ask for
    expect(field.parentElement!.querySelector('svg')).toHaveClass('pointer-events-none')
  })

  it('the invoice feed is searched by the counterparty', () => {
    toolbar('desktop', {}, { invoiceFeed: true })
    expect(screen.getByRole('searchbox', { name: 'Пошук за контрагентом' })).toBeInTheDocument()
  })

  it.each([
    ['Категорія', CATEGORY],
    ['Власник', OWNER],
    ['Сортування', SORT],
  ])('«%s» has a name of its own beside its value', (name, id) => {
    toolbar('desktop')
    expect(screen.getByRole('combobox', { name })).toBe(byId(id))
  })
})

describe.each(['tablet', 'desktop'] as const)('a chosen filter on %s', (device) => {
  const marked = () =>
    [CATEGORY, OWNER, ARCHIVE, SORT].filter((id) => byId(id).classList.contains('bg-primary/10'))

  it.each([
    ['nothing', {}, []],
    ['a category', { category: 'SCAN' }, [CATEGORY]],
    ['an owner', { ownerId: 'u1' }, [OWNER]],
    ['the archive', { archive: true }, [ARCHIVE]],
  ] as const)('%s: only that one is marked', (_name, filters, expected) => {
    toolbar(device, filters)
    expect(marked()).toEqual(expected)
  })
})

describe('a narrow desktop row', () => {
  const NARROW = '@max-[760px]:sr-only'
  const texts = () => [byId(`${ARCHIVE}-text`), byId(`${SORT}-text`)]

  it('beside a filter by owner two texts give way, their names stay', () => {
    toolbar('desktop')
    for (const text of texts()) expect(text).toHaveClass(NARROW)
    expect(screen.getByRole('button', { name: 'Архів' })).toHaveAttribute('title', 'Архів')
    expect(screen.getByRole('combobox', { name: 'Сортування' })).toHaveAttribute(
      'title',
      'Сортування',
    )
  })

  it.each([
    ['without that filter', 'desktop', { showOwnerFilter: false }],
    ['on a touch layout', 'tablet', {}],
  ] as const)('%s every text stays', (_name, device, props) => {
    toolbar(device, {}, props)
    for (const text of texts()) expect(text).not.toHaveClass(NARROW)
  })
})

describe('the size', () => {
  const CONTROLS = [CATEGORY, OWNER, ARCHIVE, SORT]

  it('on touch layouts every control, the field and its button are 44 px', () => {
    toolbar('tablet', {}, { searchInput: 'акт' })
    for (const id of CONTROLS) expect(byId(id)).toHaveClass('h-11')
    expect(screen.getByRole('searchbox')).toHaveClass('h-11')
    expect(screen.getByRole('button', { name: 'Очистити пошук' })).toHaveClass('h-11', 'w-11')
  })

  it('on desktop they are 32 px, and 44 px as soon as a finger is used', () => {
    toolbar('desktop', {}, { searchInput: 'акт' })
    for (const id of CONTROLS) expect(byId(id)).toHaveClass('h-8', 'pointer-coarse:h-11')
    expect(screen.getByRole('searchbox')).toHaveClass('h-8', 'pointer-coarse:h-11')
    expect(screen.getByRole('button', { name: 'Очистити пошук' })).toHaveClass(
      'pointer-coarse:h-11',
      'pointer-coarse:w-11',
    )
  })
})

describe('clearing the search', () => {
  it('has one clear icon: ours, and the one of the browser is hidden', async () => {
    const onSearchInputChange = vi.fn()
    toolbar('desktop', {}, { searchInput: 'cv', onSearchInputChange })
    expect(byId('documents-search')).toHaveClass(
      '[&::-webkit-search-cancel-button]:appearance-none',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(onSearchInputChange).toHaveBeenCalledExactlyOnceWith('')
  })

  it.each([
    ['desktop', ['pr-8', 'pointer-coarse:pr-11']],
    ['tablet', ['pr-11']],
  ] as const)('on %s a typed text ends before the clear button', (device, room) => {
    toolbar(device, {}, { searchInput: 'cv' })
    expect(byId('documents-search')).toHaveClass(...room)
  })
})

describe('what a control keeps in every state', () => {
  it('its words stay on one line, and the keyboard sees where it is', () => {
    toolbar('tablet', {}, { searchInput: 'акт' })
    for (const id of [CATEGORY, OWNER, ARCHIVE, SORT])
      expect(byId(id)).toHaveClass('whitespace-nowrap', 'focus-visible:ring-2')
    expect(screen.getByRole('searchbox')).toHaveClass('focus-visible:ring-2')
    // the order has its arrow before the words, so the one after them is hidden
    expect(byId(SORT)).toHaveClass('[&>svg:last-child]:hidden')
  })

  it.each([CATEGORY, OWNER, SORT])('%s: every option is 44 px under a finger', async (id) => {
    toolbar('desktop')
    await userEvent.setup({ pointerEventsCheck: 0 }).click(byId(id))
    const options = within(await screen.findByRole('listbox')).getAllByRole('option')
    expect(options.length).toBeGreaterThan(1)
    for (const option of options) expect(option).toHaveClass('pointer-coarse:min-h-11')
  })
})

describe('the order of the parts', () => {
  const action = () => screen.getByRole('button', { name: 'Додати файл' })

  it('on desktop the button of the screen ends the row', () => {
    toolbar('desktop')
    expect(isBefore(byId(SORT), action())).toBe(true)
  })

  it('on a tablet it stands beside the search, before the filters', () => {
    toolbar('tablet')
    expect(isBefore(screen.getByRole('searchbox'), action())).toBe(true)
    expect(isBefore(action(), byId(CATEGORY))).toBe(true)
  })
})

describe('the pages', () => {
  function pager(page: number) {
    const onPage = vi.fn()
    render(
      <I18nTestProvider>
        <DocumentsPager page={page} pages={3} totalItems={120} onPage={onPage} />
      </I18nTestProvider>,
    )
    return onPage
  }
  const back = () => screen.getByRole('button', { name: 'Попередня сторінка' })
  const next = () => screen.getByRole('button', { name: 'Наступна сторінка' })

  it('an arrow at its end keeps the focus and leads nowhere', () => {
    const first = pager(1)
    back().focus()
    back().click()
    expect(back()).toHaveFocus()
    expect(back()).toHaveAttribute('aria-disabled', 'true')
    expect(first).not.toHaveBeenCalled()
  })

  it('the last page has no next one', () => {
    const last = pager(3)
    next().click()
    expect(next()).toHaveAttribute('aria-disabled', 'true')
    expect(last).not.toHaveBeenCalled()
  })

  it('an arrow that leads nowhere looks held, and every button is 44 px under a finger', () => {
    pager(1)
    for (const button of screen.getAllByRole('button'))
      expect(button).toHaveClass('aria-disabled:opacity-45', 'pointer-coarse:h-11')
  })

  it('from the middle both ends can be reached', () => {
    const onPage = pager(2)
    back().click()
    next().click()
    expect(onPage.mock.calls).toEqual([[1], [3]])
  })

  it('only the open page is filled', () => {
    pager(2)
    const pages = screen.getAllByRole('button', { name: /^Сторінка/ })
    expect(pages.map((page) => page.getAttribute('aria-current'))).toEqual([null, 'page', null])
    expect(pages.map((page) => page.classList.contains('bg-primary'))).toEqual([false, true, false])
  })
})
