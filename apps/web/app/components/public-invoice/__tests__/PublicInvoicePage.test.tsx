import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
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
    expect(String(url)).toMatch(new RegExp(`/invoices/verify/${TX}$`))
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
      'Не вдалося перевірити рахунок',
    )
    expect(screen.getByRole('button', { name: 'Повторити' })).toBeInTheDocument()
    expect(screen.queryByText(/secret backend text/)).not.toBeInTheDocument()
  })

  it('treats unusable response data as a service error', async () => {
    fetchMock.mockResolvedValue(json({ transactionId: TX, amount: 'oops' }))
    renderPage()
    expect(await screen.findByTestId('invoice-verify-error-message')).toHaveTextContent(
      'Не вдалося перевірити рахунок',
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
