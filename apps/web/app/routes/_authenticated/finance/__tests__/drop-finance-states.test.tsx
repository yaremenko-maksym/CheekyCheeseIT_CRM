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

describe('a transfer without a hash', () => {
  const row = () => screen.getByTestId('drop-payment-row-p')

  it('on the phone it has no second line', () => {
    payments.mockReturnValue(read([payment('p', { txHash: null })]))
    show()
    expect(plain(row())).toBe('Переказ−$700,00Підтверджено')
  })

  it('on the desktop it says so, and nothing about a failure', () => {
    device.current = 'desktop'
    payments.mockReturnValue(read([payment('p', { txHash: null })]))
    show()
    expect(plain(row())).toBe('20.12.2026−$700,00Без хешуПідтверджено')
  })
})

it('without a connection from the start one notice stands for both lists', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  incomes.mockReturnValue(read(undefined, { isLoading: true }))
  payments.mockReturnValue(read(undefined, { isLoading: true }))
  show()
  expect(screen.getAllByTestId('finance-offline-cold')).toHaveLength(1)
  expect(screen.queryByTestId('drop-payments-history')).not.toBeInTheDocument()
  vi.restoreAllMocks()
  incomes.mockReturnValue(page([]))
  payments.mockReturnValue(read([]))
})

it('the transfers that loaded before stay without a connection', () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  payments.mockReturnValue(read([payment('p')]))
  show()
  expect(screen.getByTestId('drop-payment-row-p')).toBeInTheDocument()
  online.mockRestore()
})

describe('the lists on the phone', () => {
  it('incomes stand under their day, each with the sign and the kind of the amount', () => {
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
      expect(screen.getByTestId(id)).toHaveClass('-mx-4')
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

describe.each(['mobile', 'tablet', 'desktop'])('the currency of an amount on %s', (kind) => {
  it.each([
    ['uk', 'USD', '$1 000,00'],
    ['uk', 'USDT', '1 000,00 USDT'],
    ['uk', 'EUR', '1 000,00 EUR'],
    ['uk', 'UAH', '1 000,00 UAH'],
    ['en', 'USD', '$1,000.00'],
    ['en', 'USDT', '1,000.00 USDT'],
    ['en', 'EUR', '1,000.00 EUR'],
    ['en', 'UAH', '1,000.00 UAH'],
  ] as const)('%s: 1000 %s reads «%s»', async (locale, currency, text) => {
    await loadCatalog(locale)
    device.current = kind
    incomes.mockReturnValue(page([income('a', '2026-12-20', { currency })]))
    payments.mockReturnValue(read([payment('p', { amount: 1000, currency })]))
    show()
    const amount = (id: string, sign: string) =>
      within(screen.getByTestId(id)).getByText(
        (_, el) => plain(el as HTMLElement) === sign + text,
        {
          selector: 'span, p, div',
        },
      )
    expect(plain(screen.getByTestId('drop-income-row-a'))).toContain(`+${text}`)
    expect(amount('drop-payment-row-p', '−')).toBeInTheDocument()
  })
})

describe('the parts of an income by touch', () => {
  const at = (id: string) => screen.getByTestId(`drop-income-row-${id}`)
  const PARTS = 'drop-income-parts'

  it('on a phone every row has the same parts, read as name, amount, type, status', () => {
    incomes.mockReturnValue(
      page([
        income('a', '2026-12-20', { status: 'pending' }),
        income('b', '2026-12-20', { status: 'paid' }),
      ]),
    )
    show()
    expect(plain(at('a'))).toBe('Компанія a+$1 000,00Валовий дохідОчікує валідації')
    expect(plain(at('b'))).toBe('Компанія b+$1 000,00Валовий дохідОплачено')
    for (const id of ['a', 'b']) {
      expect(within(at(id)).getByTestId(PARTS)).toBeInTheDocument()
      // The name has the whole width, so nothing beside it makes it wrap sooner.
      expect(within(at(id)).getByText(`Компанія ${id}`)).toHaveClass('col-span-2')
    }
  })

  it('a tablet keeps the two lines of the shared row', () => {
    device.current = 'tablet'
    incomes.mockReturnValue(page([income('a', '2026-12-20')]))
    show()
    expect(plain(at('a'))).toBe('Компанія a+$1 000,00Валовий дохідВалідовано')
    expect(screen.queryByTestId(PARTS)).toBeNull()
    // The column of the shared `type` is too narrow for these words: they would take two lines.
    expect(screen.getByText('Валовий дохід')).toBeInTheDocument()
    expect(screen.queryByText('Валовий дохід', { selector: '[class*="w-18"] *' })).toBeNull()
  })

  it.each([
    ['mobile', 3],
    ['tablet', 0],
  ])('the skeleton on a %s is made of the rows it has there', (kind, n) => {
    device.current = kind
    incomes.mockReturnValue(read(undefined, { isLoading: true }))
    show()
    const skeleton = screen.getByTestId('drop-incomes-skeleton')
    expect(skeleton).toHaveAttribute('aria-hidden', 'true')
    expect(within(skeleton).queryAllByTestId(PARTS)).toHaveLength(n)
  })

  it.each(['mobile', 'tablet'])(
    'the skeleton of the transfers on a %s is a day of rows',
    (kind) => {
      device.current = kind
      payments.mockReturnValue(read(undefined, { isLoading: true }))
      show()
      const skeleton = screen.getByTestId('drop-payments-history-skeleton')
      expect(skeleton).toHaveAttribute('aria-hidden', 'true')
      expect(within(skeleton).getAllByRole('listitem', { hidden: true })).toHaveLength(3)
      // The shared row, not the four parts of an income.
      expect(within(skeleton).queryByTestId(PARTS)).toBeNull()
    },
  )

  it('the desktop keeps the bars of the transfers', () => {
    device.current = 'desktop'
    payments.mockReturnValue(read(undefined, { isLoading: true }))
    show()
    const skeleton = screen.getByTestId('drop-payments-history-skeleton')
    expect(within(skeleton).queryByRole('listitem', { hidden: true })).toBeNull()
    expect(skeleton.innerHTML.match(/animate-pulse/g)).toHaveLength(3)
  })

  it('the desktop keeps the skeleton of its table', () => {
    device.current = 'desktop'
    incomes.mockReturnValue(read(undefined, { isLoading: true }))
    show()
    expect(screen.queryByTestId('drop-incomes-skeleton')).toBeNull()
    expect(screen.getByTestId('drop-incomes-bars').innerHTML.match(/animate-pulse/g)).toHaveLength(
      3,
    )
  })
})
