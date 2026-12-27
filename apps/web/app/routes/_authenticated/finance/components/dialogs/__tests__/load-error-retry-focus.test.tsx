/**
 * PR #1996: the alert of a list that did not load. Where the keyboard focus goes when "retry" is
 * pressed (CR-L-5 / UX-L-4), and that a failure belongs to one opening of its dialog (UX-L-5). One
 * table over every place that shows `CashPartiesLoadError`, with real queries: only the API boundary
 * is mocked.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const ADMIN = { id: 'admin-1', role: 'ADMIN', displayName: 'Tester' }
const MANAGER = { id: 'manager-1', role: 'MANAGER', displayName: 'Tester' }
let currentUser = ADMIN
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: currentUser }) }))

/** The one request under test (`failing`) answers through `load`; every other list is empty. */
let failing = ''
const load = vi.fn<() => Promise<unknown>>()
const answer = (endpoint: string) => (endpoint === failing ? load() : Promise.resolve([]))

vi.mock('@/lib/axios', () => ({
  api: {
    get: (url: string) => answer(url).then((data) => ({ data })),
    post: vi.fn(),
    patch: vi.fn(),
  },
}))
vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: {
    getCashParties: () => answer('cash-parties'),
    getSalaryRecipients: () => answer('salary-recipients'),
    getSalaryMonthGap: () => answer('salary-month-gap'),
  },
}))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))

import { ConfirmPayoutDialog } from '@/components/finance/ConfirmPayoutDialog'
import { CreateTransactionDialog } from '../CreateTransactionDialog'
import { FundingSourceFields } from '../FundingSourceFields'
import { ManagerAttributionDialog } from '../ManagerAttributionDialog'
import { SalaryMonthGapDialog } from '../SalaryMonthGapDialog'

const noop = () => {}
const PEOPLE = [{ id: 'admin-2', displayName: 'Admin Two', role: 'ADMIN' }]
const create = <CreateTransactionDialog open onClose={noop} />
const createClosed = <CreateTransactionDialog open={false} onClose={noop} />
const payout = {
  id: 'tx-1',
  type: 'PAYOUT_REQUEST',
  status: 'PENDING',
  amount: '100.00',
  currency: 'USDT',
  txDate: '2026-11-10T00:00:00.000Z',
  createdAt: '2026-11-10T00:00:00.000Z',
} as unknown as TransactionDto
const salary = {
  ...payout,
  type: 'SALARY',
  description: 'November',
  receiverName: 'Junior',
} as TransactionDto

interface Place {
  place: string
  user: typeof ADMIN
  ui: ReactElement
  /** The page while the dialog is closed; absent where closing takes the component away. */
  closed?: ReactElement
  /** The card of the "Create transaction" dialog that shows the field. */
  type?: string
  endpoint: string
  data: unknown
  alert: string
  /** The control that must hold the focus once the list is here. */
  target: string
}

const PLACES: Place[] = [
  {
    place: 'income receiver',
    user: MANAGER,
    ui: create,
    closed: createClosed,
    endpoint: 'cash-parties',
    data: PEOPLE,
    alert: 'create-transaction-admin-income-parties-error',
    target: 'admin-income-receiver-trigger',
  },
  {
    place: 'expense payer',
    user: MANAGER,
    ui: create,
    closed: createClosed,
    type: 'expense',
    endpoint: 'cash-parties',
    data: PEOPLE,
    alert: 'create-transaction-expense-payers-error',
    target: 'create-transaction-expense-payer-trigger',
  },
  {
    place: 'salary recipient',
    user: MANAGER,
    ui: create,
    closed: createClosed,
    type: 'salary',
    endpoint: 'salary-recipients',
    data: [{ id: 'junior-1', displayName: 'Junior', role: 'JUNIOR' }],
    alert: 'create-transaction-salary-recipients-error',
    target: 'create-transaction-receiver-trigger',
  },
  {
    place: 'project',
    user: ADMIN,
    ui: create,
    closed: createClosed,
    endpoint: '/projects',
    data: [],
    alert: 'create-transaction-projects-error',
    target: 'create-transaction-project-trigger',
  },
  {
    place: 'archived projects',
    user: ADMIN,
    ui: create,
    closed: createClosed,
    endpoint: '/projects?archived=true',
    data: [],
    alert: 'create-transaction-archived-projects-error',
    target: 'create-transaction-project-trigger',
  },
  {
    // No select and, until the list is here, no other control in the field: the first payer card.
    place: 'funding source',
    user: ADMIN,
    ui: (
      <FundingSourceFields
        account=""
        onSelectAccount={noop}
        hideCurrency
        currency="UAH"
        testIdPrefix="fsf"
      />
    ),
    endpoint: 'cash-parties',
    data: PEOPLE,
    alert: 'fsf-payers-error',
    target: 'fsf-account-admin-admin-2',
  },
  {
    // The select is disabled while the list loads.
    place: 'payout recipient',
    user: ADMIN,
    ui: <ConfirmPayoutDialog tx={payout} onClose={noop} />,
    closed: <ConfirmPayoutDialog tx={null} onClose={noop} />,
    endpoint: 'cash-parties',
    data: PEOPLE,
    alert: 'confirm-payout-recipients-error',
    target: 'confirm-payout-admin-select',
  },
  {
    // The alert stands instead of the whole field, whose select is disabled while the list loads.
    place: 'manager of a transaction',
    user: ADMIN,
    ui: <ManagerAttributionDialog tx={salary} onClose={noop} />,
    closed: <ManagerAttributionDialog tx={null} onClose={noop} />,
    endpoint: '/users',
    data: [{ id: 'manager-1', displayName: 'Manager', role: 'MANAGER', isActive: true }],
    alert: 'manager-attribution-load-error',
    target: 'manager-attribution-manager-trigger',
  },
  {
    // The alert stands instead of the whole list, so the first control of the dialog takes over.
    place: 'missed salaries',
    user: ADMIN,
    ui: <SalaryMonthGapDialog onClose={noop} />,
    endpoint: 'salary-month-gap',
    data: { month: '2026-11', missing: [] },
    alert: 'salary-gap-error',
    target: 'salary-gap-month',
  },
]

/** Shows the place with its failed list; every later request waits for `settle`. */
async function showFailed({ user, ui, closed, type, endpoint, alert }: Place) {
  currentUser = user
  failing = endpoint
  let request!: { resolve: (data: unknown) => void; reject: (reason: Error) => void }
  const settle = {
    resolve: (data: unknown) => act(async () => request.resolve(data)),
    reject: () => act(async () => request.reject(new Error('offline'))),
  }
  load.mockRejectedValueOnce(new Error('offline'))
  load.mockImplementation(() => new Promise((resolve, reject) => (request = { resolve, reject })))
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = (content?: ReactElement) => (
    <QueryClientProvider client={qc}>{content}</QueryClientProvider>
  )
  const pickType = (card = type) => {
    if (card) fireEvent.click(screen.getByTestId(`create-transaction-type-${card}`))
  }
  const { rerender } = render(page(ui), { wrapper: I18nTestProvider })
  pickType()
  const box = await screen.findByTestId(alert)
  const reopen = () => {
    rerender(page(closed))
    expect(screen.queryByTestId(alert)).not.toBeInTheDocument()
    rerender(page(ui))
    pickType()
  }
  return { box, settle, reopen, pickType }
}

async function failThenPress(place: Place) {
  const { box, settle } = await showFailed(place)
  const button = within(box).getByRole('button', { name: 'Спробувати ще раз' })
  act(() => button.focus())
  fireEvent.click(button)
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  return { button, settle }
}

beforeEach(async () => {
  await loadCatalog('uk')
  load.mockReset()
})

describe.each(PLACES)('retry in the load alert: $place', (place) => {
  it('a list that loads moves the focus to the field', async () => {
    const { settle } = await failThenPress(place)
    await settle.resolve(place.data)
    await waitFor(() => expect(screen.queryByTestId(place.alert)).not.toBeInTheDocument())
    const field = screen.getByTestId(place.target)
    // The month picker is a group: its first select stands for it.
    const control = field.matches('button') ? field : within(field).getAllByRole('combobox')[0]
    await waitFor(() => expect(control).toHaveFocus())
    expect(control).toBeEnabled()
  })

  it('a second failure keeps the focus on the retry button', async () => {
    const { button, settle } = await failThenPress(place)
    expect(button).toHaveFocus()
    // A loading row next to the alert would push the button away from under the pointer.
    expect(screen.queryByText(/^Завантажуємо/)).not.toBeInTheDocument()
    // The button stays, so it says that its press was heard.
    expect(button).toHaveTextContent('Завантаження…')
    await settle.reject()
    await waitFor(() => expect(button).toHaveTextContent('Спробувати ще раз'))
    expect(button).toBeInTheDocument()
    expect(button).toHaveFocus()
  })
})

describe.each(PLACES)('a failure of an earlier opening: $place', (place) => {
  it('is not shown while the reopened dialog loads; a new failure is', async () => {
    const { settle, reopen, pickType } = await showFailed(place)
    const expectOnlyNewFailure = async (loads: number) => {
      expect(screen.queryByTestId(place.alert)).not.toBeInTheDocument()
      await waitFor(() => expect(load).toHaveBeenCalledTimes(loads))
      expect(screen.queryByTestId(place.alert)).not.toBeInTheDocument()
      await settle.reject()
      expect(await screen.findByTestId(place.alert)).toBeInTheDocument()
    }
    reopen()
    await expectOnlyNewFailure(2)
    if (!place.type) return
    // The dialog closes on its first card, so the reopened one asks only when the card is picked.
    pickType('admin_income')
    reopen()
    await expectOnlyNewFailure(3)
  })
})

// The two places whose alert stands instead of the whole field or list.
it.each(PLACES.filter(({ alert }) => /^(manager-attribution|salary-gap)/.test(alert)))(
  'a list that is shown stays when its refresh fails: $place',
  async ({ user, ui, endpoint, data, alert, target }) => {
    currentUser = user
    failing = endpoint
    load.mockResolvedValueOnce(data)
    load.mockRejectedValue(new Error('offline'))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>, {
      wrapper: I18nTestProvider,
    })
    await waitFor(() => expect(qc.isFetching()).toBe(0))
    await act(() => qc.refetchQueries())
    expect(load).toHaveBeenCalledTimes(2)
    // react-query tells the dialog in the next task.
    await act(() => new Promise((resolve) => setTimeout(resolve)))
    expect(screen.queryByTestId(alert)).not.toBeInTheDocument()
    expect(screen.getByTestId(target)).toBeInTheDocument()
  },
)
