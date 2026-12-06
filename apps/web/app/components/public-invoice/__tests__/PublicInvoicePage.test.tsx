import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { Toaster, toast } from 'sonner'
import type { InvoiceVerifyResponse } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { PublicInvoicePage } from '../PublicInvoicePage'

const TX = '00000000-0000-4000-8000-000000000104'

const VALID: InvoiceVerifyResponse = {
  transactionId: TX,
  status: 'SIGNED',
  type: 'SENIOR_INCOME',
  amount: '2480.00',
  currency: 'USD',
  mixedCurrency: false,
  signatures: [
    {
      role: 'COMPANY',
      signerName: 'CheekyCheeseIT',
      signedAt: '2026-11-27T08:24:00.000Z',
      pdfHashShort: 'f1a0c2b3',
    },
    {
      role: 'COUNTERPARTY',
      signerName: 'Marta Levcheska',
      signedAt: '2026-11-27T10:08:00.000Z',
      pdfHashShort: 'a9f12c0d',
    },
  ],
} as InvoiceVerifyResponse

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const fetchMock = vi.fn<typeof fetch>()

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })
  return Object.assign(renderClient(client), { client })
}

function renderClient(client: QueryClient) {
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <PublicInvoicePage transactionId={TX} />
        <Toaster />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PublicInvoicePage — valid', () => {
  it('requests the public endpoint once, without credentials', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await screen.findByTestId('invoice-verify-success')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe(`http://localhost:3001/api/invoices/verify/${TX}`)
    expect(init).toMatchObject({ method: 'GET', credentials: 'omit' })
  })

  it('shows status, amount, type, full id, signatures and the check line', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await screen.findByTestId('invoice-verify-success')
    expect(screen.getByRole('heading', { level: 1, name: 'Перевірка рахунку' })).toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-status-heading')).toHaveTextContent(
      'Підписано повністю',
    )
    expect(screen.getByTestId('invoice-verify-amount')).toHaveTextContent(/USD/)
    expect(screen.getByText('Акт виконаних робіт (дохід сеньйора)')).toBeInTheDocument()
    expect(screen.getByText('Тип')).toBeInTheDocument()
    expect(screen.getByText('ID транзакції')).toBeInTheDocument()
    expect(screen.getByText(TX)).toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-signatures-count')).toHaveTextContent(
      'Підписи (2 з 2)',
    )
    const table = screen.getByTestId('invoice-verify-signatures-table')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(4)
    expect(within(table).getByText('Marta Levcheska')).toBeInTheDocument()
    expect(within(table).getByText('f1a0c2b3')).toBeInTheDocument()
    expect(screen.getByText('Перевірено системою CheekyCheeseIT CRM')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Поділитися' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Друк' })).toBeInTheDocument()
  })

  it('labels a salary invoice', async () => {
    fetchMock.mockResolvedValue(json({ ...VALID, type: 'SALARY' }))
    renderPage()
    expect(await screen.findByText('Виплата зарплати')).toBeInTheDocument()
  })

  it('shows the actual count for a one-signature response', async () => {
    fetchMock.mockResolvedValue(json({ ...VALID, signatures: [VALID.signatures[1]] }))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-signatures-count')).toHaveTextContent(
      'Підписи (1 з 2)',
    )
  })

  it('never renders the mixed-currency flag', async () => {
    fetchMock.mockResolvedValue(json({ ...VALID, mixedCurrency: true }))
    renderPage()
    const doc = await screen.findByTestId('invoice-verify-success')
    expect(doc.textContent).not.toMatch(/валют|currenc/i)
  })
})

describe('PublicInvoicePage — loading', () => {
  it('announces loading, marks the result busy and keeps actions inert', () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(screen.getByRole('status')).toHaveTextContent('Перевіряємо рахунок')
    expect(screen.getByRole('main')).toHaveAttribute('aria-busy', 'true')
    // The placeholder is on screen and hidden from assistive technology.
    expect(screen.getByTestId('invoice-verify-loading')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByRole('button', { name: 'Поділитися' })).not.toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-actions')).toHaveAttribute('inert')
  })
})

describe('PublicInvoicePage — failures', () => {
  it.each([404, 400])('%i is unavailable with no retry and no invoice data', async (status) => {
    fetchMock.mockResolvedValue(
      json({ statusCode: status, message: 'secret backend text' }, status),
    )
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Рахунок недоступний',
    )
    expect(screen.queryByRole('button', { name: 'Повторити' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Поділитися' })).not.toBeInTheDocument()
    expect(screen.queryByText(/secret backend text/)).not.toBeInTheDocument()
    expect(screen.queryByText('Перевірено системою CheekyCheeseIT CRM')).not.toBeInTheDocument()
  })

  it.each([409, 500])('%i is a service error with retry', async (status) => {
    fetchMock.mockResolvedValue(json({ message: 'secret backend text' }, status))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Сервіс перевірки тимчасово недоступний',
    )
    expect(screen.getByRole('button', { name: 'Повторити' })).toBeInTheDocument()
    expect(screen.queryByText(/secret backend text/)).not.toBeInTheDocument()
  })

  it('treats unusable response data as a service error', async () => {
    fetchMock.mockResolvedValue(json({ transactionId: TX, amount: 'oops' }))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Сервіс перевірки тимчасово недоступний',
    )
  })

  it('network failure offers retry that sends one request and recovers', async () => {
    const user = userEvent.setup()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    let resolve!: (r: Response) => void
    fetchMock.mockReturnValueOnce(new Promise((r) => (resolve = r)))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Немає з’єднання',
    )
    const retry = screen.getByRole('button', { name: 'Повторити' })
    await user.click(retry)
    await user.click(retry)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    // Pending button rule: the label stays, a spinner shows inside, the -ing word is only in the status region.
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveAccessibleName('Повторити')
    expect(within(retry).getByTestId('invoice-verify-retry-spinner')).toHaveClass('animate-spin')
    expect(screen.getByRole('status')).toHaveTextContent('Перевіряємо рахунок')
    resolve(json(VALID))
    await screen.findByTestId('invoice-verify-success')
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })
})

describe('PublicInvoicePage — share and print', () => {
  it('copies the canonical url when the picker is unavailable', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText } })
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Поділитися' }))
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/invoice/v/${TX}`)
    expect(await screen.findByText('Посилання скопійовано')).toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-success')).toBeInTheDocument()
  })

  it('points to the address bar when sharing and copying fail', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText } })
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Поділитися' }))
    expect(
      await screen.findByText('Не вдалося поділитися. Скопіюйте посилання з адресного рядка.'),
    ).toBeInTheDocument()
  })

  it('prints the current view without a second request', async () => {
    const user = userEvent.setup()
    const print = vi.fn()
    vi.stubGlobal('print', print)
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Друк' }))
    expect(print).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  })
})

describe('PublicInvoicePage — details', () => {
  it('labels both signature roles and keeps the year in dates', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    const table = await screen.findByTestId('invoice-verify-signatures-table')
    expect(within(table).getByText('Компанія')).toBeInTheDocument()
    expect(within(table).getByText('Контрагент')).toBeInTheDocument()
    expect(within(table).getAllByText(/2026/)).toHaveLength(2)
    const year = String(new Date().getFullYear())
    expect(screen.getByTestId('invoice-verify-checked-at')).toHaveTextContent(year)
  })

  it('a not fully signed invoice names the awaited party and makes no verified claim', async () => {
    fetchMock.mockResolvedValue(json({ ...VALID, status: 'PENDING' }))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-status-heading')).toHaveTextContent(
      /^Очікує підпису контрагента$/,
    )
    expect(screen.queryByTestId('invoice-verify-icon-signed')).not.toBeInTheDocument()
    expect(screen.getByText('Дані з CheekyCheeseIT CRM')).toBeInTheDocument()
    expect(screen.queryByText(/Перевірено системою/)).not.toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-checked-at')).toHaveTextContent(/\d{1,2}:\d{2}/)
  })

  it('a fully signed invoice keeps the verified line and no data-only line', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    expect(await screen.findByText('Перевірено системою CheekyCheeseIT CRM')).toBeInTheDocument()
    expect(screen.queryByText(/Дані з CheekyCheeseIT CRM/)).not.toBeInTheDocument()
  })

  it('shows the signed icon for a signed invoice', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await screen.findByTestId('invoice-verify-success')
    expect(screen.getByTestId('invoice-verify-icon-signed')).toBeInTheDocument()
  })

  it('shows its own message and no table for an empty signature list', async () => {
    fetchMock.mockResolvedValue(json({ ...VALID, signatures: [] }))
    renderPage()
    expect(await screen.findByText('Підписів немає')).toBeInTheDocument()
    expect(screen.queryByTestId('invoice-verify-signatures-table')).not.toBeInTheDocument()
  })

  it('accepts a response without the mixed-currency flag', async () => {
    const { mixedCurrency: _drop, ...rest } = VALID
    fetchMock.mockResolvedValue(json(rest))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-success')).toBeInTheDocument()
  })

  it('treats a non-OK status with a valid body as a service error', async () => {
    fetchMock.mockResolvedValue(json(VALID, 503))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Сервіс перевірки тимчасово недоступний',
    )
  })

  it('treats a non-JSON body as a service error', async () => {
    fetchMock.mockResolvedValue(new Response('<html>', { status: 200 }))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Сервіс перевірки тимчасово недоступний',
    )
  })

  it('after success: actions are live, nothing is busy, the live region is empty, focus stays put', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await screen.findByTestId('invoice-verify-success')
    const actions = screen.getByTestId('invoice-verify-actions')
    expect(actions).not.toHaveAttribute('inert')
    expect(actions).not.toHaveAttribute('aria-hidden')
    expect(actions).not.toHaveClass('invisible')
    expect(screen.getByRole('main')).not.toHaveAttribute('aria-busy')
    expect(screen.getByRole('status')).toHaveTextContent(/^$/)
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).toHaveAttribute('tabindex', '-1')
    expect(h1).not.toHaveFocus()
  })

  it('while loading the actions are visually hidden', () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(screen.getByTestId('invoice-verify-actions')).toHaveClass('invisible')
  })
})

describe('PublicInvoicePage — failure copy and retry state', () => {
  it.each([
    [
      404,
      'Перевірте посилання або QR-код. За потреби попросіть відправника надіслати актуальне посилання.',
    ],
    [500, 'Спробуйте ще раз пізніше.'],
  ])('%i shows its help text', async (status, help) => {
    fetchMock.mockResolvedValue(json({}, status))
    renderPage()
    expect(await screen.findByText(help)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/\S/)
  })

  it('network failure shows its help text and an enabled retry', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    renderPage()
    expect(
      await screen.findByText('Перевірте інтернет-з’єднання та спробуйте ще раз.'),
    ).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).not.toHaveAttribute('aria-disabled')
    expect(retry).not.toHaveAttribute('aria-busy')
    expect(within(retry).queryByTestId('invoice-verify-retry-spinner')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Немає з’єднання')
  })

  it('a background refresh after a recovered retry keeps the invoice on screen', async () => {
    const user = userEvent.setup()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fetchMock.mockResolvedValueOnce(json(VALID))
    fetchMock.mockReturnValueOnce(new Promise(() => {}))
    const { client } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Повторити' }))
    await screen.findByTestId('invoice-verify-success')
    void client.refetchQueries({ queryKey: ['invoice-verify', TX] })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    expect(screen.getByTestId('invoice-verify-success')).toBeInTheDocument()
    expect(screen.queryByTestId('invoice-verify-error')).not.toBeInTheDocument()
  })
})

describe('PublicInvoicePage — share outcomes without feedback', () => {
  it.each([
    ['shared', () => Promise.resolve()],
    ['cancelled', () => Promise.reject(new DOMException('cancel', 'AbortError'))],
  ])('%s shows no toast', async (_label, shareImpl) => {
    const user = userEvent.setup()
    const success = vi.spyOn(toast, 'success')
    const error = vi.spyOn(toast, 'error')
    vi.stubGlobal('navigator', { ...navigator, share: vi.fn(shareImpl), clipboard: undefined })
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Поділитися' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(success).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    success.mockRestore()
    error.mockRestore()
  })
})

describe('PublicInvoicePage — focus after retry', () => {
  it('moves focus to the heading only once, not on a later refresh', async () => {
    const user = userEvent.setup()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fetchMock.mockResolvedValueOnce(json(VALID))
    // A changed payload, so the refresh produces a new data reference.
    fetchMock.mockResolvedValueOnce(json({ ...VALID, signatures: [VALID.signatures[1]] }))
    const { client } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Повторити' }))
    await screen.findByTestId('invoice-verify-success')
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
    const share = screen.getByRole('button', { name: 'Поділитися' })
    share.focus()
    await client.refetchQueries({ queryKey: ['invoice-verify', TX] })
    await waitFor(() =>
      expect(screen.getByTestId('invoice-verify-signatures-count')).toHaveTextContent('(1 з 2)'),
    )
    expect(share).toHaveFocus()
  })
})

describe('PublicInvoicePage — table semantics and formats', () => {
  it('keeps explicit table roles and column scope once CSS changes display', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    const table = await screen.findByTestId('invoice-verify-signatures-table')
    expect(table).toHaveAttribute('role', 'table')
    const groups = within(table).getAllByRole('rowgroup')
    expect(groups).toHaveLength(2)
    for (const g of groups) expect(g).toHaveAttribute('role', 'rowgroup')
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)
    for (const r of rows) expect(r).toHaveAttribute('role', 'row')
    for (const h of within(table).getAllByRole('columnheader')) {
      expect(h).toHaveAttribute('role', 'columnheader')
      expect(h).toHaveAttribute('scope', 'col')
    }
    const cells = within(table).getAllByRole('cell')
    expect(cells).toHaveLength(8)
    for (const c of cells) expect(c).toHaveAttribute('role', 'cell')
  })

  it('formats signing and check times with year and time of day', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    const table = await screen.findByTestId('invoice-verify-signatures-table')
    for (const time of within(table).getAllByText(/2026/)) {
      expect(time).toHaveTextContent(/\d{1,2}:\d{2}/)
    }
    expect(screen.getByTestId('invoice-verify-checked-at')).toHaveTextContent(
      new RegExp(`${new Date().getFullYear()}.*\\d{1,2}:\\d{2}`),
    )
  })
})

describe('PublicInvoicePage — API base URL', () => {
  it('uses VITE_API_URL when the build sets it', async () => {
    vi.stubEnv('VITE_API_URL', 'https://api.example.test/api')
    vi.resetModules()
    try {
      const { PublicInvoicePage: Page } = await import('../PublicInvoicePage')
      fetchMock.mockResolvedValue(json(VALID))
      render(
        <I18nTestProvider>
          <QueryClientProvider client={new QueryClient()}>
            <Page transactionId={TX} />
          </QueryClientProvider>
        </I18nTestProvider>,
      )
      await screen.findByTestId('invoice-verify-success')
      expect(String(fetchMock.mock.calls[0]![0])).toBe(
        `https://api.example.test/api/invoices/verify/${TX}`,
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('PublicInvoicePage — column labels', () => {
  it('names the four signature columns without the hash length', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    const table = await screen.findByTestId('invoice-verify-signatures-table')
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Сторона', 'Підписант', 'Дата підпису', 'Хеш PDF'])
  })
})

// FID-H-1: every visible string of the page reaches the reader in en.
describe('PublicInvoicePage — en catalog', () => {
  beforeAll(async () => {
    await loadCatalog('en')
  })
  afterAll(async () => {
    await loadCatalog('uk')
  })

  it('renders the signed invoice in English only', async () => {
    fetchMock.mockResolvedValue(json(VALID))
    renderPage()
    const doc = await screen.findByTestId('invoice-verify-success')
    expect(screen.getByRole('heading', { level: 1, name: 'Invoice verification' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-status-heading')).toHaveTextContent('Fully signed')
    for (const text of [
      'Amount',
      'Invoice details',
      'Type',
      'Work completion act (senior income)',
      'Transaction ID',
      'Verified by CheekyCheeseIT CRM',
    ])
      expect(within(doc).getByText(text)).toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-signatures-count')).toHaveTextContent(
      'Signatures (2 of 2)',
    )
    const table = screen.getByTestId('invoice-verify-signatures-table')
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Party', 'Signer', 'Signed on', 'PDF hash'])
    expect(within(table).getByText('Counterparty')).toBeInTheDocument()
    expect(screen.getByTestId('invoice-verify-page').textContent).not.toMatch(/[а-яіїєґ]/i)
  })

  const noCyrillic = () =>
    // The page root only: sonner keeps toasts of earlier tests in a global store.
    expect(screen.getByTestId('invoice-verify-page').textContent).not.toMatch(/[а-яіїєґ]/i)

  it('a not fully signed invoice reads in English', async () => {
    fetchMock.mockResolvedValue(json({ ...VALID, status: 'PENDING' }))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-status-heading')).toHaveTextContent(
      /^Awaiting the counterparty’s signature$/,
    )
    expect(screen.getByText('Data from CheekyCheeseIT CRM')).toBeInTheDocument()
    expect(screen.queryByText(/Verified by/)).not.toBeInTheDocument()
    noCyrillic()
  })

  it('loading announces in English', () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(screen.getByRole('status')).toHaveTextContent(/^Verifying invoice$/)
    noCyrillic()
  })

  it('an unavailable link reads in English and offers no retry', async () => {
    fetchMock.mockResolvedValue(json({}, 404))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      /^Invoice unavailable$/,
    )
    expect(
      screen.getByText('Check the link or QR code. If needed, ask the sender for a current link.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^Invoice unavailable$/)
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    noCyrillic()
  })

  it.each([
    [
      () => Promise.reject(new TypeError('Failed to fetch')),
      'No connection',
      'Check your internet connection and try again.',
    ],
    [
      () => Promise.resolve(json({}, 500)),
      'The verification service is temporarily unavailable',
      'Try again later.',
    ],
  ])('failure %# reads in English, also while Try again is pending', async (impl, title, help) => {
    const user = userEvent.setup()
    fetchMock.mockImplementationOnce(impl)
    fetchMock.mockReturnValueOnce(new Promise(() => {}))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(title)
    expect(screen.getByText(help)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(title)
    noCyrillic()
    const retry = screen.getByRole('button', { name: 'Try again' })
    await user.click(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveAccessibleName('Try again')
    expect(screen.getByRole('status')).toHaveTextContent(/^Verifying invoice$/)
    noCyrillic()
  })
})

describe('PublicInvoicePage — offline', () => {
  afterEach(() => {
    onlineManager.setOnline(true)
  })

  it('a first load while offline ends in the network notice, not an endless skeleton', async () => {
    onlineManager.setOnline(false)
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Немає з’єднання',
    )
    expect(screen.queryByTestId('invoice-verify-loading')).not.toBeInTheDocument()
  })

  it('a retry while offline fails again: the button and its focus stay', async () => {
    const user = userEvent.setup()
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    renderPage()
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    onlineManager.setOnline(false)
    await user.click(retry)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
    expect(screen.getByTestId('invoice-verify-error-message')).toHaveTextContent('Немає з’єднання')
    expect(screen.queryByTestId('invoice-verify-loading')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Повторити' })).toBe(retry)
    expect(retry).toHaveFocus()
  })
})

describe('PublicInvoicePage — focus after a failed retry', () => {
  it('a later background refresh that succeeds does not move focus to the heading', async () => {
    const user = userEvent.setup()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fetchMock.mockResolvedValueOnce(json(VALID))
    const { client } = renderPage()
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    await user.click(retry)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
    await client.refetchQueries({ queryKey: ['invoice-verify', TX] })
    await screen.findByTestId('invoice-verify-success')
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus()
  })
})
