/**
 * The create form converts at the rate of the chosen day, so the hint under the amount must show that
 * day's rate, and a stand-in rate must say so. Real react-query + dialog; only the API is mocked.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { kyivToday } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN', displayName: 'Tester' } }),
}))

/** Answers of the rate endpoint by requested day (YYYYMMDD); any other request gets 99.00. */
let ratesByDay: Record<string, object> = {}
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockImplementation((url: string) => {
      if (!url.startsWith('/finance/exchange-rate')) return Promise.resolve({ data: [] })
      const day = url.split('date=')[1] ?? ''
      return Promise.resolve({
        data: ratesByDay[day] ?? { ...RATE, usdUah: '99.00', rateDate: day },
      })
    }),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
vi.mock('../../../api', () => ({
  financeApi: {
    getSalaryParts: vi.fn().mockResolvedValue({ parts: [] }),
    getCashParties: vi.fn().mockResolvedValue([]),
  },
}))
vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({ value, onChange }: { value: string; onChange: (day: string) => void }) => (
    <input data-testid="tx-date" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

import { CreateTransactionDialog } from '../CreateTransactionDialog'

const RATE = { usdUah: '40.00', usdtUah: '40.00', eurUah: '44.00', date: '' }
const inDays = (days: number) =>
  new Date(Date.parse(kyivToday()) + days * 86_400_000).toISOString().slice(0, 10)
const compact = (day: string) => day.replaceAll('-', '')

async function openSalary(day: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <CreateTransactionDialog open onClose={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  fireEvent.click(await screen.findByTestId('create-transaction-type-salary'))
  fireEvent.change(screen.getByTestId('tx-date'), { target: { value: day } })
  fireEvent.change(screen.getByTestId('amount-currency-amount-input'), { target: { value: '500' } })
}

async function pickCurrency(code: string) {
  fireEvent.click(screen.getByRole('combobox', { name: 'Валюта' }))
  fireEvent.click(await screen.findByRole('option', { name: code }))
}

const note = () => screen.queryByTestId('create-transaction-rate-date-note')

beforeEach(async () => {
  await loadCatalog('uk')
  ratesByDay = {}
})

describe('CreateTransactionDialog: the rate of the chosen day', () => {
  it('shows the rate of that day in the hint, without a note', async () => {
    const day = inDays(-3)
    ratesByDay = { [compact(day)]: { ...RATE, rateDate: compact(day) } }
    await openSalary(day)
    await pickCurrency('UAH')

    expect(await screen.findByText('1 USD = 40.00 UAH')).toBeInTheDocument()
    expect(note()).toBeNull()
  })

  it('says that a planned day has only an approximate rate', async () => {
    const day = inDays(5)
    ratesByDay = { [compact(day)]: { ...RATE, stale: true } }
    await openSalary(day)
    await pickCurrency('UAH')

    await waitFor(() => expect(note()).toHaveTextContent('застосовано приблизний курс'))
    expect(screen.getByText('1 USD = 40.00 UAH')).toBeInTheDocument()

    // A USD amount is not converted, so there is no rate to explain.
    await pickCurrency('USD')
    expect(await screen.findByText('1 USD = 1 USD')).toBeInTheDocument()
    expect(note()).toBeNull()

    await pickCurrency('USDT')
    expect(screen.queryByText(/1 USD =/)).toBeNull()
    expect(note()).toBeNull()
  })
})
