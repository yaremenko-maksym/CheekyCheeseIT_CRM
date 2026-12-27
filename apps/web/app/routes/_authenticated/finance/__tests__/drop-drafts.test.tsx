/** The finance page of a DROP and his creates on their way (Task 1.3, slice 1b). */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'drp', role: 'DROP', displayName: 'Павло' } }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  useRouterState: () => '/finance',
}))
const { get, device } = vi.hoisted(() => ({ get: vi.fn(), device: { current: 'desktop' } }))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => device.current,
}))
vi.mock('@/lib/axios', () => ({ api: { get } }))

import { DropFinancePage } from '../components/DropFinancePage'
import { resetCreateDrafts, sendCreate } from '../create-drafts'
import type { FinanceSearch } from '../finance-search'
import { answers, content, http, tx } from './draft-fixtures'

const page = (search: FinanceSearch = {}, client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <DropFinancePage search={search} onSearchChange={vi.fn()} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
const OLD = '00000000-0000-4000-8000-00000000000a'
const INC = '00000000-0000-4000-8000-00000000000b'
const YESTERDAY = '00000000-0000-4000-8000-00000000000c'
const income = (over: object = {}) => ({
  id: INC,
  companyName: 'Orbit LLC',
  amount: 100,
  currency: 'USD',
  createdAt: new Date().toISOString(),
  txDate: '2026-12-20T12:00:00.000Z',
  status: 'pending',
  model: 'declared',
  ...over,
})
/** The answers of the page: his incomes, and his records for the check sheet. */
function serve(incomes: object[], records: object[] = [], total = incomes.length) {
  get.mockImplementation((url: string) =>
    url === '/finance/drop/me/incomes'
      ? Promise.resolve({ data: { items: incomes, total, page: 1, limit: 20 } })
      : url === '/transactions'
        ? Promise.resolve({ data: records, headers: {} })
        : new Promise(() => {}),
  )
}
const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
const register = () => screen.getByTestId('drop-register-income-btn')

beforeEach(async () => {
  await loadCatalog('uk')
  localStorage.clear()
  device.current = 'desktop'
  resetCreateDrafts()
  get.mockReset().mockReturnValue(new Promise(() => {}))
})
afterEach(() => vi.useRealTimers())

it('a refused income is named on the button and waits above his list', async () => {
  page()
  expect(register()).toHaveAccessibleName('Зареєструвати дохід')
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  const server = answers()
  act(() => void sendCreate('drp', content({ type: 'DROP_INCOME', send: server.send })))
  await server.fail(http(500))
  expect(register()).toHaveAccessibleName('Зареєструвати дохід 1 чернетка потребує уваги')
  expect(screen.getAllByTestId('draft-row')).toHaveLength(1)
})

it('an income a closed tab lost leads to his fresh records past the filters; only then it is forgotten', async () => {
  const KEY = 'crm:new-transaction-sent:drp'
  const sentAt = Date.now() - 200_000
  localStorage.setItem(
    KEY,
    JSON.stringify({ k1: { t: sentAt, phase: 'sent', amount: 90, currency: 'USDT' } }),
  )
  // The filters of the page hide the booked income.
  serve(
    [],
    [
      tx({
        id: 'booked',
        type: 'DROP_INCOME',
        amount: '90.00',
        currency: 'USDT',
        createdBy: 'drp',
        createdAt: new Date(sentAt + 1000).toISOString(),
      }),
    ],
  )
  page({ income: 'paid', period: 'prev' })
  await screen.findByRole('alertdialog')
  fireEvent.click(screen.getByRole('button', { name: 'Оновити список' }))
  expect(await screen.findByTestId('check-list-row')).toHaveAttribute('data-tag', 'similar')
  expect(get).toHaveBeenCalledWith('/transactions')
  expect(localStorage.getItem(KEY)).not.toBeNull()
  await waitFor(() => expect(screen.getByTestId('lost-check-close')).toHaveTextContent('Зрозуміло'))
  fireEvent.click(screen.getByTestId('lost-check-close'))
  expect(localStorage.getItem(KEY)).toBeNull()
})

describe('an income on its way in his list', () => {
  const NOW = Date.parse('2026-12-20T10:00:00Z')
  const send = (over: Parameters<typeof content>[0] = {}) => {
    const server = answers()
    act(
      () =>
        void sendCreate(
          'drp',
          content({
            type: 'DROP_INCOME',
            send: server.send,
            names: { project: 'Альфа', receiver: 'Павло', payer: null },
            refresh: () => new Promise(() => {}),
            ...over,
            form: { projectId: 'p1', receiverId: '', ...over.form },
          }),
        ),
    )
    return server
  }
  const waiting = () => screen.queryAllByTestId('drop-income-waiting')
  const table = () => screen.getByTestId('drop-incomes-table')
  beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }))

  it('stands above his rows and gives its place to the row of the server', async () => {
    serve([income({ id: OLD, amount: 7 })])
    page()
    await within(table()).findByText('Orbit LLC')
    const server = send()
    const [row] = waiting()
    expect(plain(row!)).toBe('20.12.2026Альфа+$100,00Валовий дохідДохідЗберігаємо')
    expect(row).toHaveAttribute('aria-busy', 'true')
    expect(row!.compareDocumentPosition(screen.getByTestId(`drop-income-row-${OLD}`))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    await server.ok(0, { id: OLD })
    expect(waiting()).toHaveLength(0)
  })

  it('names the company of the project, as the booked row will', async () => {
    serve([])
    const client = new QueryClient()
    client.setQueryData(
      ['projects'],
      [
        { id: 'p0', companyName: 'Vega LLC' },
        { id: 'p1', companyName: 'Orbit LLC' },
      ],
    )
    page({}, client)
    await within(table()).findByText('Доходів ще немає')
    send()
    expect(waiting()[0]).toHaveTextContent('Orbit LLC')
    expect(waiting()[0]).not.toHaveTextContent('Альфа')
  })

  it('a project that the loaded list does not have is named by itself', async () => {
    serve([])
    const client = new QueryClient()
    client.setQueryData(['projects'], [{ id: 'p0', companyName: 'Vega LLC' }])
    page({}, client)
    await within(table()).findByText('Доходів ще немає')
    send()
    expect(waiting()[0]).toHaveTextContent('Альфа')
    expect(waiting()[0]).not.toHaveTextContent('Vega LLC')
  })

  it.each([
    ['another company', 'Vega LLC', 1],
    ['the same company', 'Orbit LLC', 0],
  ])('an equal income of %s in the list (M-2)', async (_what, companyName, n) => {
    serve([income({ companyName })])
    const client = new QueryClient()
    client.setQueryData(['projects'], [{ id: 'p1', companyName: 'Orbit LLC' }])
    page({}, client)
    await screen.findByTestId(`drop-income-row-${INC}`)
    send()
    expect(waiting()).toHaveLength(n)
  })

  it('once answered its own row is found, whatever company it names', async () => {
    serve([income({ companyName: 'Orbit Group' })])
    const client = new QueryClient()
    client.setQueryData(['projects'], [{ id: 'p1', companyName: 'Orbit LLC' }])
    page({}, client)
    await screen.findByTestId(`drop-income-row-${INC}`)
    const server = send()
    expect(waiting()).toHaveLength(1)
    await server.ok(0, { id: INC })
    expect(waiting()).toHaveLength(0)
  })

  it('shows also in an empty list, in the currency it was sent in', async () => {
    serve([])
    page()
    await within(table()).findByText('Доходів ще немає')
    send({ currency: 'EUR' })
    expect(plain(waiting()[0]!)).toContain('100,00 EUR')
    expect(within(table()).queryByText('Доходів ще немає')).not.toBeInTheDocument()
  })

  it.each([
    ['the same income', {}, 0],
    ['another amount', { amount: 100.5 }, 1],
    ['a share the company booked', { model: 'obligation' }, 1],
  ])('beside %s in the list, before the answer', async (_what, over, n) => {
    serve([income(over)])
    page()
    await screen.findByTestId(`drop-income-row-${INC}`)
    send()
    expect(waiting()).toHaveLength(n)
  })

  it.each<[string, FinanceSearch, string, number]>([
    ['a status', { income: 'pending' }, '2026-12-20', 0],
    ['this month', { period: 'current' }, '2026-12-20', 1],
    ['this month, its first day', { period: 'current' }, '2026-12-01', 1],
    ['this month, a day of the last one', { period: 'current' }, '2026-11-30', 0],
    ['the last month', { period: 'prev' }, '2026-12-20', 0],
    ['the last month, its last day', { period: 'prev' }, '2026-11-30', 1],
  ])('narrowed by %s it does not contradict the filter', async (_what, search, txDate, n) => {
    serve([income({ id: OLD, amount: 7 })])
    page(search)
    await screen.findByTestId(`drop-income-row-${OLD}`)
    send({ form: { txDate } })
    expect(waiting()).toHaveLength(n)
  })

  it.each(
    (['mobile', 'tablet', 'desktop'] as const).flatMap((kind) =>
      (
        [
          ['uk', 'USD', '+$100,00'],
          ['uk', 'USDT', '+100,00 USDT'],
          ['uk', 'EUR', '+100,00 EUR'],
          ['uk', 'UAH', '+100,00 UAH'],
          ['en', 'USD', '+$100.00'],
          ['en', 'UAH', '+100.00 UAH'],
        ] as const
      ).map((row) => [kind, ...row] as const),
    ),
  )(
    'on %s in %s an income in %s reads «%s», on its way and booked',
    async (kind, locale, currency, text) => {
      await loadCatalog(locale)
      device.current = kind
      serve([income({ id: OLD, amount: 7 })])
      const client = new QueryClient()
      page({}, client)
      await screen.findByTestId(`drop-income-row-${OLD}`)
      const server = send({ currency })
      expect(plain(waiting()[0]!)).toContain(text)
      serve([income({ currency }), income({ id: OLD, amount: 7 })])
      await server.ok(0, { id: INC })
      act(() => void client.invalidateQueries())
      expect(plain(await screen.findByTestId(`drop-income-row-${INC}`))).toContain(text)
      expect(waiting()).toHaveLength(0)
    },
  )

  it('by touch a backdated one stands under its own day, and leaves it once it is booked', async () => {
    device.current = 'mobile'
    const today = income({ id: OLD, amount: 7 })
    const yesterday = income({ id: YESTERDAY, amount: 8, txDate: '2026-12-19T12:00:00.000Z' })
    serve([today, yesterday])
    const client = new QueryClient()
    page({}, client)
    await screen.findByTestId(`drop-income-row-${OLD}`)
    const days = () =>
      within(screen.getByTestId('drop-incomes-table'))
        .getAllByRole('region')
        .map((day) => day.getAttribute('aria-label'))
    const server = send({ form: { txDate: '2026-12-19' } })
    expect(waiting()).toHaveLength(1)
    expect(plain(waiting()[0]!)).toBe('Альфа+$100,00Валовий дохідЗберігаємо')
    expect(days()).toEqual(['Сьогодні', 'Вчора'])
    serve([today, income({ txDate: '2026-12-19T12:00:00.000Z' }), yesterday])
    await server.ok(0, { id: INC })
    act(() => void client.invalidateQueries())
    await screen.findByTestId(`drop-income-row-${INC}`)
    expect(days()).toEqual(['Сьогодні', 'Вчора'])
    expect(waiting()).toHaveLength(0)
  })

  it('by touch it names the company of the project, as the booked row will', async () => {
    device.current = 'mobile'
    serve([])
    const client = new QueryClient()
    client.setQueryData(['projects'], [{ id: 'p1', companyName: 'Orbit LLC' }])
    page({}, client)
    await within(table()).findByText('Доходів ще немає')
    send()
    expect(plain(waiting()[0]!)).toBe('Orbit LLC+$100,00Валовий дохідЗберігаємо')
  })

  it('is not repeated on the next page', async () => {
    serve([income({ id: OLD, amount: 7 })], [], 21)
    page()
    await screen.findByTestId(`drop-income-row-${OLD}`)
    send()
    fireEvent.click(screen.getByRole('button', { name: 'Наступна' }))
    await screen.findByTestId(`drop-income-row-${OLD}`)
    expect(waiting()).toHaveLength(0)
  })
})
