/** SP-H-1: the DROP lists by day on the phone, and a failed load that never reads as «nothing yet». */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { device, incomes, payments } = vi.hoisted(() => ({
  device: { current: 'mobile' },
  incomes: vi.fn(),
  payments: vi.fn(),
}))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<object>()),
  useDeviceClass: () => device.current,
}))
vi.mock('@/hooks/use-drop-summary', async (original) => ({
  ...(await original<object>()),
  useDropSummary: () => ({ data: undefined, isLoading: true, isError: false }),
}))
vi.mock('@/hooks/use-drop-incomes', async (original) => ({
  ...(await original<object>()),
  useDropIncomes: incomes,
  useDropPayments: payments,
}))
vi.mock('../components/dialogs/CreateTransactionDialog', () => ({
  CreateTransactionDialog: () => null,
}))

import { DropFinancePage } from '../components/DropFinancePage'

const HASH = `0x${'ab12'.repeat(16)}`
const NOW = Date.UTC(2026, 11, 20, 12)
const income = (id: string, day: string, over = {}) => ({
  id,
  companyName: `Компанія ${id}`,
  amount: 1000,
  currency: 'USD',
  createdAt: `${day}T12:00:00.000Z`,
  txDate: null,
  status: 'validated',
  model: 'declared',
  ...over,
})
const payment = (id: string, over = {}) => ({
  id,
  amount: 700,
  currency: 'USD',
  status: 'confirmed',
  txHash: HASH,
  createdAt: '2026-12-20T12:00:00.000Z',
  txDate: null,
  ...over,
})
const read = (data: unknown, over = {}) => ({
  data,
  isLoading: false,
  isError: false,
  dataUpdatedAt: data ? NOW : 0,
  refetch: vi.fn(),
  ...over,
})
const page = (items: unknown[]) => read({ items, total: items.length })
const show = (search = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DropFinancePage search={search} onSearchChange={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')

beforeEach(async () => {
  await loadCatalog('uk')
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  device.current = 'mobile'
  incomes.mockReturnValue(page([]))
  payments.mockReturnValue(read([]))
  return () => vi.useRealTimers()
})

describe.each(['mobile', 'desktop'])('a failed load on %s', (kind) => {
  beforeEach(() => {
    device.current = kind
  })

  it('incomes: the error with a retry, not «no incomes yet»', () => {
    const failed = read(undefined, { isError: true })
    incomes.mockReturnValue(failed)
    show()
    const card = within(screen.getByTestId('drop-incomes-table'))
    expect(card.getByRole('alert')).toHaveTextContent('Не вдалося завантажити доходи')
    expect(card.getByRole('alert')).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    expect(card.queryByText('Доходів ще немає')).toBeNull()
    fireEvent.click(card.getByRole('button', { name: 'Повторити' }))
    expect(failed.refetch).toHaveBeenCalledOnce()
  })

  it('transfers: the error with a retry, not nothing', () => {
    const failed = read(undefined, { isError: true })
    payments.mockReturnValue(failed)
    show()
    const card = within(screen.getByTestId('drop-payments-history'))
    expect(card.getByRole('alert')).toHaveTextContent('Не вдалося завантажити перекази')
    expect(card.queryByText('Переказів ще не було')).toBeNull()
    fireEvent.click(card.getByRole('button', { name: 'Повторити' }))
    expect(failed.refetch).toHaveBeenCalledOnce()
  })

  it('a failed refetch keeps the rows and says how old they are', () => {
    incomes.mockReturnValue({ ...page([income('a', '2026-12-20')]), isError: true })
    show()
    const card = within(screen.getByTestId('drop-incomes-table'))
    expect(card.getByTestId('finance-refetch-failed')).toBeInTheDocument()
    expect(card.getByTestId('drop-income-row-a')).toBeInTheDocument()
  })

  it('the hash of a transfer is there in full, without a tooltip', () => {
    payments.mockReturnValue(read([payment('p')]))
    show()
    expect(screen.getByText(HASH)).toBeVisible()
  })

  it('a transfer that did not go through says what to do', () => {
    payments.mockReturnValue(read([payment('p', { status: 'failed', txHash: null })]))
    show()
    expect(screen.getByTestId('drop-payment-row-p')).toHaveTextContent(
      'Переказ не пройшов. Зверніться до адміністратора',
    )
  })
})

describe('the lists on the phone', () => {
  it('incomes stand under their day, two lines each, with the sign and the kind of the amount', () => {
    incomes.mockReturnValue(
      page([
        income('a', '2026-12-20'),
        income('b', '2026-12-19', { model: 'obligation', status: 'paid' }),
        income('c', '2026-11-14'),
      ]),
    )
    show()
    const card = within(screen.getByTestId('drop-incomes-table'))
    expect(card.queryByRole('table')).toBeNull()
    expect(card.getAllByRole('region').map((el) => el.getAttribute('aria-label'))).toEqual([
      'Сьогодні',
      'Вчора',
      '14 листопада',
    ])
    expect(plain(card.getByTestId('drop-income-row-a'))).toBe(
      'Компанія a+$1 000,00Валовий дохідВалідовано',
    )
    expect(plain(card.getByTestId('drop-income-row-b'))).toBe(
      'Компанія b+$1 000,00Ваша часткаОплачено',
    )
  })

  it('transfers stand under their day, money going out', () => {
    payments.mockReturnValue(read([payment('p')]))
    show()
    const card = within(screen.getByTestId('drop-payments-history'))
    expect(card.getByRole('region', { name: 'Сьогодні' })).toBeInTheDocument()
    expect(plain(card.getByTestId('drop-payment-row-p'))).toBe(`Переказ−$700,00Підтверджено${HASH}`)
  })

  it('the desktop keeps the table with the date in the row', () => {
    device.current = 'desktop'
    incomes.mockReturnValue(page([income('a', '2026-12-20')]))
    show()
    expect(within(screen.getByTestId('drop-incomes-table')).getByRole('table')).toBeInTheDocument()
    expect(screen.getByTestId('drop-income-row-a')).toHaveTextContent('20.12.2026')
  })
})

describe('touch sizes', () => {
  const COARSE = 'pointer-coarse:h-11'

  it.each(['mobile', 'desktop'])('every control of the page is 44 px on touch (%s)', (kind) => {
    device.current = kind
    incomes.mockReturnValue(read({ items: [income('a', '2026-12-20')], total: 45 }))
    show({ income: 'paid' })
    for (const name of ['Попередня', 'Наступна', 'Скинути фільтри'])
      expect(screen.getByRole('button', { name })).toHaveClass(COARSE)
    for (const id of ['drop-register-income-btn', 'drop-filter-status', 'drop-filter-period'])
      expect(screen.getByTestId(id)).toHaveClass(COARSE)
  })

  it('so is the reset under an empty filtered list', () => {
    show({ income: 'paid' })
    const resets = screen.getAllByRole('button', { name: 'Скинути фільтри' })
    expect(resets).toHaveLength(2)
    for (const reset of resets) expect(reset).toHaveClass(COARSE)
  })
})

describe('the room a row has', () => {
  const LISTS = ['drop-incomes-table', 'drop-payments-history']
  beforeEach(() => {
    incomes.mockReturnValue(page([income('a', '2026-12-20')]))
    payments.mockReturnValue(read([payment('p')]))
  })

  it.each(['mobile', 'tablet'])('no card and no page padding around the lists on a %s', (kind) => {
    device.current = kind
    show()
    for (const id of LISTS) {
      expect(screen.getByTestId(id)).toHaveClass('-mx-6')
      expect(screen.getByTestId(id)).not.toHaveClass('bg-card')
    }
    expect(screen.getByTestId('drop-income-status-a')).toHaveClass('h-[18px]')
  })

  it('the desktop keeps the cards and the full badge', () => {
    device.current = 'desktop'
    show()
    for (const id of LISTS) expect(screen.getByTestId(id)).toHaveClass('bg-card')
    expect(screen.getByTestId('drop-income-status-a')).not.toHaveClass('h-[18px]')
  })
})

describe('a transfer', () => {
  it.each(['mobile', 'desktop'])('its hash can be copied (%s)', (kind) => {
    device.current = kind
    payments.mockReturnValue(read([payment('p'), payment('q', { txHash: null })]))
    show()
    const row = within(screen.getByTestId('drop-payment-row-p'))
    expect(row.getByRole('button', { name: 'Копіювати хеш' })).toBeInTheDocument()
    expect(within(screen.getByTestId('drop-payment-row-q')).queryByTestId('copy-hash')).toBeNull()
  })

  it('a confirmed one reads «Confirmed» in English', async () => {
    await loadCatalog('en')
    payments.mockReturnValue(read([payment('p')]))
    show()
    expect(screen.getByTestId('drop-payment-row-p')).toHaveTextContent('Confirmed')
  })
})
