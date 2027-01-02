import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Document } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { api, doc, renderPage, requests, screenState, server } from './page-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./page-harness')).api }))
vi.mock('@/hooks/use-device-class', async () => {
  const { screenState: state } = await import('./page-harness')
  return {
    useDeviceClass: () => state.device,
    useMediaQuery: (q: string) => q === '(min-width: 90rem)' && state.wide,
  }
})
vi.mock('@tanstack/react-router', () => ({
  useBlocker: () => ({ status: 'idle' }),
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/components/invoices/invoice-detail-dialog', () => ({
  InvoiceDetailDialog: ({
    open,
    transactionId,
    onOpenChange,
  }: {
    open: boolean
    transactionId?: string
    onOpenChange: (open: boolean) => void
  }) => (
    <>
      <i data-testid="invoice-drawn">{transactionId}</i>
      {open ? (
        <div data-testid="invoice-dialog">
          {transactionId}
          <button type="button" onClick={() => onOpenChange(true)}>
            still open
          </button>
          <button type="button" onClick={() => onOpenChange(false)}>
            close invoice
          </button>
        </div>
      ) : null}
    </>
  ),
}))

import { DocumentsPage } from '../DocumentsPage'

let observers: Array<{
  cb: IntersectionObserverCallback
  options: IntersectionObserverInit
  live: boolean
}> = []

function reachTheEnd(isIntersecting = true) {
  const last = observers.at(-1)!
  act(() => last.cb([{ isIntersecting } as IntersectionObserverEntry], {} as never))
}

const names = () => screen.getAllByTestId('document-row-title').map((el) => el.textContent)
const list = async () => screen.findAllByTestId('document-row')

function many(count: number): Document[] {
  return Array.from({ length: count }, (_, i) =>
    doc(`d${i}`, i < 40 ? 'CONTRACT' : 'RESUME', `Файл ${String(i).padStart(3, '0')}.pdf`),
  )
}

const MIXED = [
  doc('scan', 'SCAN', 'Паспорт.jpg', {
    mimeType: 'image/jpeg',
    ownerId: 'u1',
    uploadedBy: 'viewer',
  }),
  doc('cv', 'RESUME', 'Резюме.pdf'),
  doc('con', 'CONTRACT', 'Договір.pdf', {
    ownerId: 'u1',
    uploadedBy: 'viewer',
    statusBadge: { kind: 'contract', state: 'signed' },
  }),
]

beforeEach(async () => {
  await loadCatalog('uk')
  observers = []
  screenState.device = 'desktop'
  screenState.wide = false
  api.get.mockClear()
  server.get = {
    '/documents': () => MIXED,
    '/users': () => [{ id: 'u1', displayName: 'Марта Демо', email: 'marta@example.com' }],
  }
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      entry
      constructor(cb: IntersectionObserverCallback, options: IntersectionObserverInit) {
        this.entry = { cb, options, live: false }
        observers.push(this.entry)
      }
      observe(el: Element) {
        // As the browser does: it throws for anything that is not an element.
        if (!(el instanceof Element)) throw new TypeError('not an element')
        this.entry.live = true
      }
      disconnect() {
        this.entry.live = false
      }
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // The query library listens too and would keep the next test offline.
  window.dispatchEvent(new Event('online'))
})

async function pick(testId: string, option: string) {
  const user = userEvent.setup({ pointerEventsCheck: 0 })
  await user.click(screen.getByTestId(testId))
  await user.click(await screen.findByRole('option', { name: option }))
}

describe.each(['mobile', 'tablet', 'desktop'] as const)('documents list on %s', (device) => {
  beforeEach(() => {
    screenState.device = device
  })

  it('has one h1 and groups the rows by category with the full count', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    // the large title belongs to a phone alone
    expect(screen.getByRole('heading', { level: 1 }).classList.contains('text-[28px]')).toBe(
      device === 'mobile',
    )
    for (const name of ['Договір.pdf', 'Резюме.pdf', 'Паспорт.jpg'])
      expect(screen.getByRole('button', { name })).not.toHaveClass('text-muted-foreground')
    expect(names()).toEqual(['Договір.pdf', 'Резюме.pdf', 'Паспорт.jpg'])
    expect(screen.getAllByTestId('documents-section').map((el) => el.textContent)).toEqual([
      'Договори1',
      'Резюме1',
      'Скани1',
    ])
  })

  it('shows the owner, the date, the size and the status of a row', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    const [contract] = await list()
    await waitFor(() => expect(contract).toHaveTextContent('Марта Демо'))
    expect(contract).toHaveTextContent('17.01')
    expect(contract).toHaveTextContent('2,0')
    expect(contract).toHaveTextContent('Підписано')
  })

  it('leaves the size out when it is not known', async () => {
    server.get['/documents'] = () => [doc('a', 'SCAN', 'Скан.pdf', { sizeBytes: 0 })]
    renderPage(DocumentsPage, 'ADMIN')
    const [row] = await list()
    expect(row!.textContent).not.toMatch(/\d\s*Б/)
  })

  it.each(['JUNIOR', 'DROP'] as const)('%s sees no owner', async (role) => {
    renderPage(DocumentsPage, role)
    const rows = await list()
    for (const row of rows) expect(row).not.toHaveTextContent('Олексій Коваленко')
    expect(screen.queryByTestId('documents-owner-filter')).toBeNull()
    expect(screen.queryByTestId('documents-archive')).toBeNull()
    expect(requests('/users')).toHaveLength(0)
  })

  it('loads the list once and filters it without another request', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    await pick('documents-category-filter', 'Скани')
    expect(names()).toEqual(['Паспорт.jpg'])
    expect(screen.getByTestId('documents-category-filter')).toHaveTextContent('Категорія: скани')
    await pick('documents-category-filter', 'Усі категорії')
    await pick('documents-owner-filter', 'Марта Демо (marta@example.com)')
    expect(names()).toEqual(['Договір.pdf', 'Паспорт.jpg'])
    expect(screen.getByTestId('documents-owner-filter')).toHaveTextContent('Власник: Марта Демо')
    expect(requests('/documents')).toEqual([{}])
  })

  it('sorts again when the language changes: each has its own order of letters', async () => {
    server.get['/documents'] = () => [
      doc('a', 'CONTRACT', 'Acta.pdf'),
      doc('contract-viewer', 'CONTRACT', 'contract', {
        source: 'employee_contract',
        nameKind: 'CONTRACT_SIGNED',
        contractNumber: '7',
        originalName: null,
      }),
    ]
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    await pick('documents-sort', 'Ім’я: А–Я')
    expect(names()).toEqual(['Контракт співробітника 7', 'Acta.pdf'])
    await act(() => loadCatalog('en'))
    await waitFor(() => expect(names()[0]).toBe('Acta.pdf'))
    expect(names()).toHaveLength(2)
  })

  it('sorts inside each section', async () => {
    server.get['/documents'] = () => [
      doc('a', 'SCAN', 'Бета.pdf', { sizeBytes: 5 }),
      doc('b', 'SCAN', 'Альфа.pdf', { sizeBytes: 9 }),
      doc('c', 'CONTRACT', 'Яблуко.pdf', { sizeBytes: 1 }),
    ]
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(screen.getByTestId('documents-sort')).toHaveTextContent('Спочатку нові')
    await pick('documents-sort', 'Спочатку більші')
    expect(names()).toEqual(['Яблуко.pdf', 'Альфа.pdf', 'Бета.pdf'])
  })

  it('searches every row in memory and names the query when nothing matches', async () => {
    server.get['/documents'] = () => many(120)
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    fireEvent.change(screen.getByTestId('documents-search'), { target: { value: '119' } })
    await waitFor(() => expect(names()).toEqual(['Файл 119.pdf']))
    fireEvent.change(screen.getByTestId('documents-search'), { target: { value: ' акт ' } })
    const empty = await screen.findByTestId('documents-empty-no-results')
    expect(empty).toHaveTextContent('Нічого не знайдено')
    expect(empty).toHaveTextContent('Пошук «акт»')
    expect(within(empty).getByText('Пошук «акт»')).toBeInTheDocument()
    fireEvent.click(within(empty).getByRole('button', { name: 'Скинути фільтри' }))
    expect(screen.getByTestId('documents-search')).toHaveValue('')
    await waitFor(() => expect(names().length).toBe(50))
    expect(requests('/documents')).toHaveLength(1)
  })

  it('shows the archive of an ADMIN: only deleted rows, asked for once', async () => {
    server.get['/documents'] = (config) =>
      config?.params?.['includeDeleted']
        ? [...MIXED, doc('old', 'RESUME', 'Старе.pdf', { deletedAt: '2026-01-20T10:00:00.000Z' })]
        : MIXED
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    const toggle = screen.getByRole('button', { name: 'Архів' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)
    await waitFor(() => expect(names()).toEqual(['Старе.pdf']))
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('document-row')).toHaveTextContent('Видалено')
    expect(screen.getByRole('button', { name: 'Старе.pdf' })).toHaveClass('text-muted-foreground')
    expect(requests('/documents')).toEqual([{}, { includeDeleted: 'true' }])
  })

  it('says that the archive is empty', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    fireEvent.click(screen.getByTestId('documents-archive'))
    expect(await screen.findByText('В архіві порожньо')).toBeInTheDocument()
  })

  it('asks the API for avatars, which the plain list never has', async () => {
    server.get['/documents'] = (config) =>
      config?.params?.['category'] === 'AVATAR' ? [doc('av', 'AVATAR', 'Фото.png')] : MIXED
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    await pick('documents-category-filter', 'Аватари')
    await waitFor(() => expect(names()).toEqual(['Фото.png']))
    expect(requests('/documents')).toEqual([{}, { category: 'AVATAR' }])
  })

  it('reports a failed load and reads again on request', async () => {
    server.get['/documents'] = () => {
      throw new Error('500')
    }
    renderPage(DocumentsPage, 'ADMIN')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Не вдалося завантажити документи')
    expect(alert).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    expect(alert).not.toHaveTextContent('Сервер')
    server.get['/documents'] = () => MIXED
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(await list()).toHaveLength(3)
  })

  it('keeps the rows and says so when a later read fails', async () => {
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await list()
    server.get['/documents'] = () => {
      throw new Error('500')
    }
    await act(() => client.refetchQueries({ queryKey: ['documents'] }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося оновити')
    expect(names()).toHaveLength(3)
  })

  it('reads again from the notice about a failed refresh', async () => {
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await list()
    server.get['/documents'] = () => {
      throw new Error('500')
    }
    await act(() => client.refetchQueries({ queryKey: ['documents'] }))
    const notice = await screen.findByTestId('documents-stale')
    // Under the toolbar, so that the search and the filters do not move.
    expect(
      screen.getByTestId('documents-search').compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    server.get['/documents'] = () => MIXED.slice(0, 2)
    const retry = within(notice).getByRole('button', { name: 'Повторити' })
    act(() => retry.focus())
    fireEvent.click(retry)
    await waitFor(() => expect(names()).toHaveLength(2))
    expect(screen.queryByTestId('documents-stale')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('documents-search')).toHaveFocus())
    expect(screen.getByTestId('documents-search')).not.toHaveAttribute('tabindex')
  })

  it('keeps the rows offline and says that writes will not work', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(screen.queryByTestId('documents-offline')).toBeNull()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(screen.getByTestId('documents-offline')).toHaveAttribute('role', 'status')
    expect(screen.getByTestId('documents-offline')).toHaveTextContent(
      'Немає з’єднання. Показано останні завантажені документи. Додати чи видалити файл зараз не вдасться.',
    )
    expect(names()).toHaveLength(3)
  })

  it('has its own first-load state offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    server.get['/documents'] = () => {
      throw new Error('Network Error')
    }
    renderPage(DocumentsPage, 'ADMIN')
    expect(await screen.findByText('Немає з’єднання')).toBeInTheDocument()
    expect(screen.queryByText(/Показано останні/)).toBeNull()
  })

  it('draws skeleton rows during a slow load and keeps the toolbar live', async () => {
    let answer = (_: Document[]) => {}
    server.get['/documents'] = () => new Promise<Document[]>((resolve) => (answer = resolve))
    renderPage(DocumentsPage, 'ADMIN')
    const skeletons = await screen.findAllByTestId('document-skeleton')
    expect(skeletons).toHaveLength(8)
    expect(screen.getByRole('status', { name: 'Завантаження документів' })).toBeInTheDocument()
    expect(screen.getByTestId('documents-search')).toBeEnabled()
    answer(MIXED)
    expect(await list()).toHaveLength(3)
    expect(screen.queryByTestId('document-skeleton')).toBeNull()
  })

  it('the placeholder has a line for the header of a section', async () => {
    let answer = (_: Document[]) => {}
    server.get['/documents'] = () => new Promise<Document[]>((resolve) => (answer = resolve))
    renderPage(DocumentsPage, 'ADMIN')
    const [first] = await screen.findAllByTestId('document-skeleton')
    const header = screen.getByTestId('documents-section-skeleton')
    expect(header.compareDocumentPosition(first!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    act(() => answer(MIXED))
    expect(await list()).toHaveLength(3)
    expect(screen.queryByTestId('documents-section-skeleton')).toBeNull()
  })

  it('opens the invoice dialog, not the preview, for an invoice', async () => {
    server.get['/documents'] = () => [
      doc('inv', 'INVOICE', 'Рахунок.pdf', { invoiceTransactionId: 'tx-1' }),
    ]
    const { seen } = renderPage(DocumentsPage, 'ADMIN')
    await list()
    fireEvent.click(screen.getByRole('button', { name: 'Рахунок.pdf' }))
    expect(screen.getByTestId('invoice-dialog')).toHaveTextContent('tx-1')
    expect(seen.search.openTx).toBe('tx-1')
    fireEvent.click(screen.getByRole('button', { name: 'still open' }))
    expect(seen.search.openTx).toBe('tx-1')
    fireEvent.click(screen.getByRole('button', { name: 'close invoice' }))
    expect(screen.queryByTestId('invoice-dialog')).toBeNull()
    // It stays drawn while the dialog closes.
    expect(screen.getByTestId('invoice-drawn')).toHaveTextContent('tx-1')
    expect(seen.search.openTx).toBeUndefined()
  })
})

describe('filters', () => {
  const search = () => screen.getByTestId('documents-search')

  it('a link to a category the role does not have shows every category', async () => {
    renderPage(DocumentsPage, 'HR', { category: 'RECEIPT' })
    await list()
    expect(names()).toHaveLength(3)
    expect(screen.getByTestId('documents-category-filter')).toHaveTextContent('Категорія: усі')
  })

  it('ignores spaces around the query', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    fireEvent.change(search(), { target: { value: '  паспорт  ' } })
    await waitFor(() => expect(names()).toEqual(['Паспорт.jpg']))
  })

  it('has a button that clears the query and gives the focus back to the field', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(screen.queryByRole('button', { name: 'Очистити пошук' })).toBeNull()
    fireEvent.change(search(), { target: { value: 'паспорт' } })
    await waitFor(() => expect(names()).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(search()).toHaveValue('')
    expect(search()).toHaveFocus()
    await waitFor(() => expect(names()).toHaveLength(3))
  })

  it('names the owner nothing was found for, and resets every filter at once', async () => {
    server.get['/users'] = () => [
      { id: 'u0', displayName: 'Ірина Тест', email: 'iryna@example.com' },
      { id: 'u1', displayName: 'Марта Демо', email: 'marta@example.com' },
    ]
    server.get['/documents'] = () => [doc('cv', 'RESUME', 'Резюме.pdf')]
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    await pick('documents-owner-filter', 'Марта Демо (marta@example.com)')
    const empty = screen.getByTestId('documents-empty-no-results')
    expect(empty.textContent).toBe('Нічого не знайденоВласник: Марта ДемоСкинути фільтри')
    await pick('documents-category-filter', 'Скани')
    expect(screen.getByText('Категорія «Скани»')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
    expect(names()).toEqual(['Резюме.pdf'])
    expect(screen.getByTestId('documents-category-filter')).toHaveTextContent('Категорія: усі')
    expect(screen.getByTestId('documents-owner-filter')).toHaveTextContent('Власник: усі')
  })

  it('an empty archive of one category names the category', async () => {
    renderPage(DocumentsPage, 'ADMIN', { category: 'SCAN' })
    await list()
    fireEvent.click(screen.getByTestId('documents-archive'))
    expect(await screen.findByText('Категорія «Скани»')).toBeInTheDocument()
    expect(screen.queryByText('В архіві порожньо')).toBeNull()
  })

  it('draws the archive icon on desktop only', async () => {
    const { refresh } = renderPage(DocumentsPage, 'ADMIN')
    await list()
    // eslint-disable-next-line testing-library/no-node-access -- a decorative icon has no role to ask for
    const icons = () => screen.getByTestId('documents-archive').querySelectorAll('svg')
    expect(icons()).toHaveLength(1)
    screenState.device = 'tablet'
    refresh()
    expect(icons()).toHaveLength(0)
  })
})

describe('requests', () => {
  it('asks the API for logos, which the plain list never has', async () => {
    server.get['/documents'] = (config) =>
      config?.params?.['category'] === 'LOGO' ? [doc('logo', 'LOGO', 'Лого.png')] : MIXED
    renderPage(DocumentsPage, 'ADMIN', { category: 'LOGO' })
    await list()
    expect(names()).toEqual(['Лого.png'])
    expect(requests('/documents')).toEqual([{ category: 'LOGO' }])
  })

  it('reads no invoices for a role without the invoice feed', async () => {
    renderPage(DocumentsPage, 'ADMIN', { category: 'INVOICE' })
    await screen.findByTestId('documents-empty-invoices')
    expect(requests('/invoices')).toHaveLength(0)
  })

  it('shares the people with the other screens for five minutes', async () => {
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await list()
    const query = client.getQueryCache().find({ queryKey: ['users', { archived: false }] })
    expect(query?.observers[0]?.options.staleTime).toBe(300_000)
  })
})

describe('state for a screen reader', () => {
  const page = () => screen.getByTestId('documents-page')
  const live = () => screen.getByTestId('documents-counter-ALL')

  it('is busy while the list loads, then says how many there are', async () => {
    let answer = (_: Document[]) => {}
    server.get['/documents'] = () => new Promise<Document[]>((resolve) => (answer = resolve))
    renderPage(DocumentsPage, 'ADMIN')
    expect(page()).toHaveAttribute('aria-busy', 'true')
    expect(live()).toBeEmptyDOMElement()
    await waitFor(() => expect(requests('/documents')).toHaveLength(1))
    answer(MIXED)
    await list()
    expect(page()).not.toHaveAttribute('aria-busy')
    expect(live()).toHaveTextContent('3 документи')
  })

  it('counts nothing after a failure, and marks the button while it reads again', async () => {
    server.get['/documents'] = () => {
      throw new Error('500')
    }
    renderPage(DocumentsPage, 'ADMIN')
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    expect(live()).toBeEmptyDOMElement()
    expect(retry).not.toHaveAttribute('aria-busy')
    // eslint-disable-next-line testing-library/no-node-access -- a decorative icon has no role to ask for
    const icon = retry.querySelector('svg')
    expect(icon).not.toHaveClass('animate-spin')
    server.get['/documents'] = () => new Promise(() => {})
    fireEvent.click(retry)
    await waitFor(() => expect(requests('/documents')).toHaveLength(2))
    // The failure stays on the screen: the button keeps its place and its words.
    expect(screen.getByRole('button', { name: 'Повторити' })).toBe(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(icon).toHaveClass('animate-spin')
  })
})

describe('empty states', () => {
  beforeEach(() => {
    server.get['/documents'] = () => []
  })

  it.each([
    ['ADMIN', 'Тут з’являться резюме, скани й договори, які ви додасте.'],
    ['HR', 'Тут з’являться резюме й скани, які ви додасте.'],
    ['JUNIOR', 'Тут з’являться ваші договори й рахунки, а також резюме та скани, які ви додасте.'],
  ] as const)('%s reads what will appear here', async (role, text) => {
    renderPage(DocumentsPage, role)
    const empty = await screen.findByTestId('documents-empty-generic')
    expect(empty).toHaveTextContent('Ще немає документів')
    expect(empty).toHaveTextContent(text)
  })

  it('promises a MANAGER nothing about his own uploads', async () => {
    server.get['/users'] = () => []
    renderPage(DocumentsPage, 'MANAGER')
    const empty = await screen.findByTestId('documents-empty-generic')
    expect(empty.textContent).toBe('Ще немає документів')
  })

  it.each([
    ['RECEIPT', 'documents-empty-receipts', 'Ще немає чеків', true],
    ['INVOICE', 'documents-empty-invoices', 'Ще немає рахунків', true],
    ['AVATAR', 'documents-empty-avatars', 'Немає аватарів', false],
    ['LOGO', 'documents-empty-logos', 'Немає логотипів', false],
  ] as const)('%s explains where its files come from', async (category, id, title, link) => {
    renderPage(DocumentsPage, 'ADMIN', { category })
    const empty = await screen.findByTestId(id)
    expect(empty).toHaveTextContent(title)
    expect(within(empty).queryAllByRole('link', { name: 'Перейти до Фінансів' })).toHaveLength(
      link ? 1 : 0,
    )
    expect(empty.textContent).not.toMatch(/[·—…]/)
  })

  it.each([
    ['uk', 'Пошук «акт» у категорії «Договори»'],
    ['en', 'Search “акт” in “Contracts”'],
  ] as const)('%s names the query and the category', async (locale, text) => {
    await loadCatalog(locale)
    renderPage(DocumentsPage, 'SENIOR', { category: 'CONTRACT' })
    const first = await screen.findByTestId('documents-empty-no-results')
    expect(first).toHaveTextContent(locale === 'uk' ? '«Договори»' : '“Contracts”')
    fireEvent.change(screen.getByTestId('documents-search'), { target: { value: 'акт' } })
    expect(await screen.findByText(text)).toBeInTheDocument()
  })
})

describe('long list on touch', () => {
  beforeEach(() => {
    screenState.device = 'mobile'
    server.get['/documents'] = () => many(120)
  })

  it('draws 50 rows, says how many there are and counts whole sections', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    expect(await list()).toHaveLength(50)
    expect(screen.getByTestId('documents-shown')).toHaveTextContent('Показано 50 з 120')
    expect(screen.getAllByTestId('documents-section').map((el) => el.textContent)).toEqual([
      'Договори40',
      'Резюме80',
    ])
  })

  it('adds the next batch when the end comes within one screen, from the list scroller', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(observers.at(-1)?.options.rootMargin).toBe('0px 0px 100% 0px')
    expect(observers.at(-1)?.options.root).toBe(screen.getByTestId('documents-scroller'))
    reachTheEnd(false)
    expect(names()).toHaveLength(50)
    reachTheEnd()
    await waitFor(() => expect(names()).toHaveLength(100))
    // A new batch gets a new observer, and the old one is let go.
    expect(observers.length).toBeGreaterThan(1)
    expect(observers.filter((o) => o.live)).toEqual([observers.at(-1)])
    reachTheEnd()
    await waitFor(() => expect(names()).toHaveLength(120))
    expect(observers.some((o) => o.live)).toBe(false)
    expect(document.body).toHaveFocus()
    expect(screen.queryByTestId('documents-shown')).toBeNull()
    expect(screen.queryByRole('button', { name: /Показати ще/ })).toBeNull()
  })

  it('has a button for the rest, which hands the focus to the first new row', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще 50' }))
    await waitFor(() => expect(names()).toHaveLength(100))
    expect(screen.getByRole('button', { name: 'Файл 050.pdf' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще 20' }))
    await waitFor(() => expect(names()).toHaveLength(120))
    expect(screen.getByRole('button', { name: 'Файл 100.pdf' })).toHaveFocus()
  })

  it('leaves the focus alone when the next batch comes from scrolling', async () => {
    server.get['/documents'] = () => many(170)
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(document.body).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще 50' }))
    await waitFor(() => expect(names()).toHaveLength(100))
    reachTheEnd()
    await waitFor(() => expect(names()).toHaveLength(150))
    expect(screen.getByRole('button', { name: 'Файл 050.pdf' })).toHaveFocus()
  })

  it('says nothing about more rows when the first batch holds them all', async () => {
    server.get['/documents'] = () => many(50)
    renderPage(DocumentsPage, 'ADMIN')
    expect(await list()).toHaveLength(50)
    expect(screen.queryByTestId('documents-shown')).toBeNull()
    expect(observers).toEqual([])
  })

  it('starts again from the first batch after a filter changes', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще 50' }))
    await waitFor(() => expect(names()).toHaveLength(100))
    await pick('documents-sort', 'Спочатку старі')
    expect(names()).toHaveLength(50)
  })
})

describe('long list on desktop', () => {
  beforeEach(() => {
    server.get['/documents'] = () => many(120)
  })

  it('has pages of 50 with the range and the current page', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    expect(await list()).toHaveLength(50)
    const pager = screen.getByTestId('documents-pager')
    expect(within(pager).getByRole('status')).toHaveTextContent('З 1 до 50 із 120')
    const edge = (name: string) => within(pager).getByRole('button', { name })
    // At the end an arrow does nothing, but it keeps the focus of the one who pressed it.
    const expectEnd = (name: string, range: string) => {
      expect(edge(name)).toHaveAttribute('aria-disabled', 'true')
      expect(edge(name)).toBeEnabled()
      fireEvent.click(edge(name))
      expect(within(pager).getByRole('status')).toHaveTextContent(range)
    }
    expectEnd('Попередня сторінка', 'З 1 до 50 із 120')
    expect(edge('Наступна сторінка')).not.toHaveAttribute('aria-disabled')
    expect(within(pager).getByRole('button', { name: 'Сторінка 1' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    fireEvent.click(within(pager).getByRole('button', { name: 'Наступна сторінка' }))
    expect(within(pager).getByRole('status')).toHaveTextContent('З 51 до 100 із 120')
    fireEvent.click(within(pager).getByRole('button', { name: 'Сторінка 3' }))
    expect(within(pager).getByRole('status')).toHaveTextContent('З 101 до 120 із 120')
    expectEnd('Наступна сторінка', 'З 101 до 120 із 120')
    expect(edge('Попередня сторінка')).not.toHaveAttribute('aria-disabled')
    expect(names()).toHaveLength(20)
    fireEvent.click(within(pager).getByRole('button', { name: 'Попередня сторінка' }))
    expect(names()[0]).toBe('Файл 050.pdf')
  })

  it('marks one page as the current one and draws a gap as a gap', async () => {
    server.get['/documents'] = () => many(500)
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    const pager = screen.getByTestId('documents-pager')
    fireEvent.click(within(pager).getByRole('button', { name: 'Сторінка 2' }))
    const pages = within(pager)
      .getAllByRole('button')
      .slice(1, -1)
      .map((el) => el.getAttribute('aria-label'))
    expect(pages).toContain('Сторінка 10')
    expect(pages.length).toBeLessThan(10)
    for (const name of pages) expect(name).toMatch(/^Сторінка \d+$/)
    const current = within(pager)
      .getAllByRole('button')
      .filter((el) => el.hasAttribute('aria-current'))
    expect(current.map((el) => el.textContent)).toEqual(['2'])
  })

  it('goes to the top of the table on a new page', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    const card = screen.getByTestId('documents-scroller')
    card.scrollTop = 300
    fireEvent.click(screen.getByRole('button', { name: 'Сторінка 2' }))
    expect(card.scrollTop).toBe(0)
  })

  it('has no pager while every row fits one page', async () => {
    server.get['/documents'] = () => many(50)
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(screen.queryByTestId('documents-pager')).toBeNull()
  })

  it('falls back to the last page when the list gets shorter', async () => {
    const { client } = renderPage(DocumentsPage, 'ADMIN')
    await list()
    fireEvent.click(screen.getByRole('button', { name: 'Сторінка 3' }))
    server.get['/documents'] = () => many(60)
    await act(() => client.refetchQueries({ queryKey: ['documents'] }))
    await waitFor(() =>
      expect(within(screen.getByTestId('documents-pager')).getByRole('status')).toHaveTextContent(
        'З 51 до 60 із 60',
      ),
    )
  })
})

describe('one data set for every layout', () => {
  it('crossing a breakpoint keeps the filters and sends no request', async () => {
    const { refresh } = renderPage(DocumentsPage, 'ADMIN', { category: 'SCAN' })
    await list()
    const before = api.get.mock.calls.length
    for (const device of ['tablet', 'mobile', 'desktop'] as const) {
      screenState.device = device
      refresh()
      expect(names()).toEqual(['Паспорт.jpg'])
    }
    expect(api.get.mock.calls.length).toBe(before)
  })

  it('announces the result count', async () => {
    renderPage(DocumentsPage, 'ADMIN')
    await list()
    expect(screen.getByTestId('documents-counter-ALL')).toHaveTextContent('3 документи')
  })
})

describe('MANAGER', () => {
  const invoice = (n: number) => ({
    transactionId: `tx-${n}`,
    type: 'SALARY',
    status: 'PENDING',
    amount: '100.00',
    currency: 'USD',
    counterpartyName: n === 1 ? 'Клієнт Північ' : `Клієнт ${n}`,
    createdAt: '2026-11-11T10:00:00.000Z',
  })

  beforeEach(() => {
    server.get['/users'] = () => []
    server.get['/invoices'] = () => Array.from({ length: 60 }, (_, i) => invoice(i + 1))
  })

  it('reads invoices from the invoice feed, by counterparty, 50 at a time', async () => {
    renderPage(DocumentsPage, 'MANAGER', { category: 'INVOICE' })
    const feed = await screen.findByTestId('documents-invoice-feed')
    expect(within(feed).getAllByRole('button')).toHaveLength(50)
    expect(requests('/documents')).toHaveLength(0)
    expect(screen.queryByTestId('documents-owner-filter')).toBeNull()
    expect(screen.getByTestId('documents-search')).toHaveAttribute(
      'placeholder',
      'Пошук за контрагентом',
    )
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    fireEvent.click(screen.getByRole('button', { name: 'Показати ще 10' }))
    expect(within(feed).getAllByRole('button')).toHaveLength(60)
    expect(within(feed).getAllByRole('button')[49]).toHaveFocus()
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(screen.queryByRole('button', { name: /Показати ще/ })).toBeNull()
    fireEvent.change(screen.getByTestId('documents-search'), { target: { value: 'північ' } })
    await waitFor(() =>
      expect(
        within(screen.getByTestId('documents-invoice-feed')).getAllByRole('button'),
      ).toHaveLength(1),
    )
    fireEvent.click(screen.getByTestId('invoice-card-tx-1'))
    expect(screen.getByTestId('invoice-dialog')).toHaveTextContent('tx-1')
  })

  it('has no button when the feed is exactly one batch', async () => {
    server.get['/invoices'] = () => Array.from({ length: 50 }, (_, i) => invoice(i + 1))
    renderPage(DocumentsPage, 'MANAGER', { category: 'INVOICE' })
    await screen.findByTestId('documents-invoice-feed')
    expect(screen.queryByRole('button', { name: /Показати ще/ })).toBeNull()
  })

  it('an owner chosen on another tab does not narrow the empty invoice tab', async () => {
    server.get['/users'] = () => [
      { id: 'u1', displayName: 'Марта Демо', email: 'marta@example.com' },
    ]
    server.get['/invoices'] = () => []
    renderPage(DocumentsPage, 'MANAGER')
    await list()
    await pick('documents-owner-filter', 'Марта Демо (marta@example.com)')
    await pick('documents-category-filter', 'Рахунки')
    expect(await screen.findByTestId('documents-empty-invoices')).toBeInTheDocument()
  })

  it('has the owner filter and no archive on the other tabs', async () => {
    renderPage(DocumentsPage, 'MANAGER')
    await list()
    expect(screen.getByTestId('documents-owner-filter')).toBeInTheDocument()
    expect(screen.queryByTestId('documents-archive')).toBeNull()
  })
})

describe('a width that changes while somebody types', () => {
  it('keeps the search field, its focus and its text', async () => {
    screenState.device = 'tablet'
    const { refresh } = renderPage(DocumentsPage, 'ADMIN')
    await list()
    const field = screen.getByTestId('documents-search')
    await userEvent.type(field, 'дог')
    for (const device of ['desktop', 'mobile', 'desktop', 'tablet'] as const) {
      screenState.device = device
      refresh()
      expect(screen.getByTestId('documents-search')).toHaveFocus()
      expect(screen.getByTestId('documents-search')).toHaveValue('дог')
      // The very same field: a new one loses the place of the cursor and the keyboard of a tablet.
      expect(screen.getByTestId('documents-search')).toBe(field)
    }
  })
})
