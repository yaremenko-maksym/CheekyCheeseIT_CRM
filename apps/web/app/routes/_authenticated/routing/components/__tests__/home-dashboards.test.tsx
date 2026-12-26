/**
 * The Home dashboards against a fake network: figures, lists, the dialogs they open, and every state
 * of a load. Which role gets which block is pinned in `../../../__tests__/index.role-blocks.test.tsx`.
 */
import type { ComponentType, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AdminActiveTransaction, TransactionDto } from '@crm/shared'

import { api } from '@/lib/axios'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false, refetch: vi.fn() }),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'me', role: 'SENIOR', seniorSharePercent: 80 } }),
}))

// The finance dialogs have their own tests: here only that they open, and with what.
const dialogs = vi.hoisted(() => ({ close: () => {} }))
vi.mock('@/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog', () => ({
  CreateTransactionDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) => {
    if (open) dialogs.close = onClose
    return open ? <input data-testid="create-dialog" /> : null
  },
}))
vi.mock('@/routes/_authenticated/finance/components/dialogs/CompanySharePayoutModal', () => ({
  CompanySharePayoutModal: (props: {
    open: boolean
    onClose: () => void
    preselectedTxIds: string[]
    validatedTxs: TransactionDto[]
  }) => {
    if (props.open) dialogs.close = props.onClose
    return props.open ? (
      <div data-testid="payout-dialog">
        {JSON.stringify([props.preselectedTxIds, props.validatedTxs.map((tx) => tx.id)])}
      </div>
    ) : null
  },
}))
vi.mock('@/routes/_authenticated/finance/components/dialogs/PayoutDetailDialog', () => ({
  PayoutDetailDialog: (props: { open: boolean; onClose: () => void; payoutId: string | null }) => {
    if (props.open) dialogs.close = props.onClose
    return props.open ? <div data-testid="payout-detail-dialog">{props.payoutId}</div> : null
  },
}))
const adminDialog = vi.hoisted(
  () =>
    (testId: string) =>
    ({ tx, onClose }: { tx: { id: string } | null; onClose: () => void }) => {
      if (tx) dialogs.close = onClose
      return tx ? <div data-testid={testId}>{tx.id}</div> : null
    },
)
vi.mock('@/routes/_authenticated/finance/components/dialogs/SettleSeniorPayoutDialog', () => ({
  SettleSeniorPayoutDialog: adminDialog('settle-dialog'),
}))
vi.mock('@/routes/_authenticated/finance/components/dialogs/PaySalaryDialog', () => ({
  PaySalaryDialog: adminDialog('salary-dialog'),
}))
vi.mock('@/components/finance/ConfirmPayoutDialog', () => ({
  ConfirmPayoutDialog: adminDialog('confirm-dialog'),
}))

import { AdminDashboard } from '../AdminDashboard'
import { DropDashboard } from '../DropDashboard'
import { HRDashboard } from '../HRDashboard'
import { SeniorDashboard } from '../SeniorDashboard'

const tx = (id: string, type: string, status: string, extra: Partial<TransactionDto> = {}) => ({
  id,
  type,
  status,
  amount: '1000',
  currency: 'USD',
  receiverId: 'me',
  projectId: 'p1',
  projectName: 'Альфа',
  payoutRequestId: null,
  seniorSharePercent: 40,
  createdAt: '2026-06-01T00:00:00.000Z',
  txDate: '2026-06-01T00:00:00.000Z',
  ...extra,
})

const UUID = '00000000-0000-4000-a000-000000000000'
const SENIOR = {
  activeProjects: {
    count: 2,
    items: [
      { id: UUID, name: 'Альфа', companyName: 'Схід', sharePercent: 40 },
      { id: UUID.replace(/0$/, '1'), name: 'Бета', companyName: 'Захід', sharePercent: 26 },
    ],
  },
  seniorShareIncome: { total: 5500, thisMonth: 1200, currency: 'USD' },
  pendingPayouts: { count: 3, amount: 2400 },
  mySalaryStatus: { amount: 50000, currency: 'UAH', status: 'PENDING' },
  mySalaryState: { state: 'EXISTS', amount: 50000, currency: 'UAH', status: 'PENDING' },
  mySalaryAggregateState: { state: 'NOT_CONFIGURED' },
  earningsStats: {
    lastMonthIncome: 900,
    monthlyHistory: [
      { month: '2026-05', amount: 900 },
      { month: '2026-06', amount: 1200 },
    ],
    companyIncomeProgress: { received: 1, total: 2 },
  },
}
const DROP_PROJECT = {
  id: UUID,
  companyName: 'Схід',
  seniorDisplayName: 'Олексій',
  incomesCount: 1,
  status: 'active',
}
const DROP = {
  balance: 3200,
  dropSharePercent: 30,
  pendingIncomesCount: 8,
  debtToCompany: 0,
  pendingObligationAmount: 800.48,
  pendingObligationCount: 2,
}
const HR = { openInterviews: 5, hiredThisMonth: 2, activeProjects: 9 }
const activeTx = (n: number, type: string, status: string): AdminActiveTransaction =>
  ({
    id: UUID.replace(/0$/, String(n)),
    type,
    status,
    senderId: null,
    senderName: null,
    senderLabel: 'COMPANY',
    receiverId: UUID,
    receiverName: 'Денис Мороз',
    receiverLabel: null,
    projectId: null,
    projectName: null,
    amount: '500',
    currency: 'USDT',
    txDate: '2026-06-01T10:00:00.000Z',
    payoutRequestId: null,
    canPay: true,
  }) as AdminActiveTransaction
const ADMIN = {
  kpis: { activeProjects: 5, employees: 12, projectsUnpaidThisMonth: 2, activeInterviews: 3 },
  activeTransactions: [
    activeTx(1, 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT'),
    activeTx(2, 'PAYOUT', 'PENDING_PAYMENT'),
    activeTx(3, 'SALARY', 'PENDING'),
  ],
}

let answers: Record<string, unknown> = {}
let requests: string[] = []
const FAIL = Symbol('fail')
const HANG = Symbol('hang')

beforeEach(async () => {
  await loadCatalog('uk')
  requests = []
  answers = {
    '/admin/summary': ADMIN,
    '/finance/senior-summary': SENIOR,
    '/finance/drop/me/summary': DROP,
    '/projects/drop/me': [DROP_PROJECT, DROP_PROJECT, DROP_PROJECT],
    '/interviews/hr-summary': HR,
    '/pending': { mine: [], proposedByMe: [] },
    '/transactions': [],
  }
  api.defaults.adapter = (config) => {
    const url = config.url!
    requests.push(url)
    const data = answers[url]
    if (data === HANG) return new Promise(() => {})
    if (data === FAIL) return Promise.reject(new Error('down'))
    return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
  }
})
afterEach(() => act(() => onlineManager.setOnline(true)))

function show(Dashboard: ComponentType) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } })
  render(
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <Dashboard />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return client
}
const plain = (el: HTMLElement) => el.textContent.replace(/\s/g, ' ')
const tile = async (testId: string) => {
  await screen.findByTestId(/^\w+-kpi-grid$/)
  return plain(screen.getByTestId(testId))
}

const ROLES = [
  ['ADMIN', AdminDashboard, 'admin', '/admin/summary'],
  ['SENIOR', SeniorDashboard, 'senior', '/finance/senior-summary'],
  ['DROP', DropDashboard, 'drop', '/finance/drop/me/summary'],
  ['HR', HRDashboard, 'hr', '/interviews/hr-summary'],
] as const

describe.each(ROLES)('Home of %s: the states of a load', (_role, Dashboard, prefix, summary) => {
  it('nothing at first, then the blocks with placeholders', async () => {
    answers[summary] = HANG
    show(Dashboard)
    // A fast load must not flash the skeleton.
    expect(screen.queryByTestId(`${prefix}-kpi-loading`)).not.toBeInTheDocument()
    const grid = await screen.findByTestId(`${prefix}-kpi-loading`)
    expect(within(grid).getAllByRole('term')).toHaveLength(
      _role === 'SENIOR' || _role === 'HR' ? 3 : 4,
    )
    expect(plain(grid)).not.toMatch(/\d/)
    expect(screen.queryByTestId(`${prefix}-kpi-grid`)).not.toBeInTheDocument()
  })

  it('a screen reader hears that the page loads, until it has loaded or failed', async () => {
    answers[summary] = HANG
    show(Dashboard)
    const hub = screen.getByTestId(`${prefix}-dashboard-hub`)
    expect(screen.getByRole('status')).toHaveTextContent(/^Завантаження дашборда$/)
    expect(hub).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Дашборд$/)
    cleanup()

    answers[summary] = { ADMIN, SENIOR, DROP, HR }[_role]
    show(Dashboard)
    await screen.findByTestId(`${prefix}-kpi-grid`)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByTestId(`${prefix}-dashboard-hub`)).not.toHaveAttribute('aria-busy')
    cleanup()

    answers[summary] = FAIL
    show(Dashboard)
    await screen.findByTestId(`${prefix}-kpi-error`)
    expect(screen.queryByText('Завантаження дашборда')).not.toBeInTheDocument()
  })

  // A DROP keeps the tiles: one of them does not come from the summary (see below).
  it.skipIf(prefix === 'drop')(
    'error: one card in place of the figures; the retry brings them',
    async () => {
      answers[summary] = FAIL
      show(Dashboard)
      const card = await screen.findByTestId(`${prefix}-kpi-error`)
      // eslint-disable-next-line testing-library/no-node-access -- the look of the card has no role
      expect(card.firstElementChild).toHaveClass('text-center')
      expect(card).toHaveAttribute('role', 'alert')
      expect(card).toHaveTextContent(
        /^Не вдалося завантажити зведенняСпробуйте ще раз трохи пізніше\.Повторити$/,
      )
      // Without a connection the notice of the page says it alone.
      act(() => onlineManager.setOnline(false))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.getByTestId('home-offline')).toBeInTheDocument()
      act(() => onlineManager.setOnline(true))
      const back = await screen.findByTestId(`${prefix}-kpi-error`)
      expect(screen.queryByTestId(`${prefix}-kpi-grid`)).not.toBeInTheDocument()

      answers[summary] = { ADMIN, SENIOR, DROP, HR }[_role]
      await userEvent.click(within(back).getByRole('button', { name: 'Повторити' }))
      expect(await screen.findByTestId(`${prefix}-kpi-grid`)).toBeInTheDocument()
      expect(back).not.toBeInTheDocument()
    },
  )

  it('a failed refresh keeps the figures and says so, with a retry', async () => {
    const client = show(Dashboard)
    const grid = await screen.findByTestId(`${prefix}-kpi-grid`)
    const before = plain(grid)
    expect(screen.queryByTestId(`${prefix}-stale`)).not.toBeInTheDocument()

    const good = answers[summary]
    answers[summary] = FAIL
    await act(() => client.refetchQueries())
    const stale = await screen.findByTestId(`${prefix}-stale`)
    expect(stale).toHaveTextContent('Не оновлено')
    expect(plain(grid)).toBe(before)

    answers[summary] = good
    await userEvent.click(within(stale).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(stale).not.toBeInTheDocument())
  })

  it('offline: a notice above the figures already loaded', async () => {
    show(Dashboard)
    await screen.findByTestId(`${prefix}-kpi-grid`)
    expect(screen.queryByTestId('home-offline')).not.toBeInTheDocument()
    act(() => onlineManager.setOnline(false))
    expect(screen.getByTestId('home-offline')).toHaveTextContent(
      /^Немає з’єднання\. Показано останні завантажені дані\.$/,
    )
    expect(screen.getByTestId(`${prefix}-kpi-grid`)).toBeInTheDocument()
  })

  it('opened without a connection: nothing is loaded and nothing is called empty', () => {
    onlineManager.setOnline(false)
    show(Dashboard)
    expect(screen.getByTestId('home-offline')).toHaveTextContent(
      /^Немає з’єднання\. Дані ще не завантажено\.$/,
    )
    // The notice says it alone: nothing was asked of the server. A DROP keeps the tiles, marked
    // «Не завантажено», which is true here too.
    expect(screen.queryAllByTestId(`${prefix}-kpi-error`)).toHaveLength(prefix === 'drop' ? 1 : 0)
    expect(screen.getByTestId(`${prefix}-dashboard-hub`)).not.toHaveAttribute('aria-busy')
    expect(screen.queryByTestId(`${prefix}-in-progress-empty`)).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-active-tx-empty')).not.toBeInTheDocument()
    expect(requests).toEqual([])
  })

  it('the connection is back: the wait is said again, the tiles wait for the figures, nothing is called failed', async () => {
    onlineManager.setOnline(false)
    let answer = () => {}
    const network = api.defaults.adapter as (config: { url?: string }) => Promise<unknown>
    api.defaults.adapter = async (config) => {
      if (config.url === summary) await new Promise<void>((resolve) => (answer = resolve))
      return network(config) as never
    }
    show(Dashboard)
    act(() => onlineManager.setOnline(true))
    expect(screen.queryByTestId('home-offline')).not.toBeInTheDocument()
    // Longer than the delay after which a first load shows its placeholders.
    await act(() => new Promise((resolve) => setTimeout(resolve, 250)))
    expect(screen.queryAllByTestId(`${prefix}-kpi-error`)).toHaveLength(prefix === 'drop' ? 1 : 0)
    const tiles = () => plain(screen.getByTestId(new RegExp(`^${prefix}-kpi-(loading|grid)$`)))
    const waiting = tiles()
    const hub = screen.getByTestId(`${prefix}-dashboard-hub`)
    expect(hub).toHaveAttribute('aria-busy', 'true')
    expect(within(hub).getByText('Завантаження дашборда')).toHaveAttribute('role', 'status')
    act(() => answer())
    await waitFor(() => expect(tiles()).not.toBe(waiting))
    expect(hub).not.toHaveAttribute('aria-busy')
    expect(screen.queryByText('Завантаження дашборда')).not.toBeInTheDocument()
    expect(screen.getByTestId(`${prefix}-kpi-grid`)).toBeInTheDocument()
  })
})

describe('Home of ADMIN', () => {
  it('the figures', async () => {
    show(AdminDashboard)
    expect(await tile('kpi-active-projects')).toBe('Активних проєктів5')
    expect(await tile('kpi-employees')).toBe('Співробітників12')
    expect(await tile('kpi-projects-unpaid')).toBe('Проєктів не оплачено цього місяця2')
    expect(await tile('kpi-active-interviews')).toBe('Співбесід3')
  })

  it('the transactions wait in their own placeholder, not as an empty list', async () => {
    answers['/admin/summary'] = HANG
    show(AdminDashboard)
    expect(await screen.findByTestId('admin-active-tx-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-active-tx-empty')).not.toBeInTheDocument()
  })

  it.each([
    [1, 'tx-row-settle-senior-payout', 'settle-dialog'],
    [2, 'confirm-payout-button', 'confirm-dialog'],
    [3, 'tx-row-pay-salary', 'salary-dialog'],
  ])(
    'transaction %d opens its own window; closing it asks for the list again',
    async (n, button, dialog) => {
      const id = UUID.replace(/0$/, String(n))
      const invalidate = vi.spyOn(show(AdminDashboard), 'invalidateQueries')
      await userEvent.click(await screen.findByTestId(`${button}-${id}`))
      const all = ['settle-dialog', 'confirm-dialog', 'salary-dialog']
      expect(all.filter((testId) => screen.queryByTestId(testId))).toEqual([dialog])
      expect(screen.getByTestId(dialog)).toHaveTextContent(id)

      requests = []
      act(() => dialogs.close())
      expect(screen.queryByTestId(dialog)).not.toBeInTheDocument()
      await waitFor(() => expect(requests).toEqual(['/admin/summary']))
      expect(invalidate.mock.calls).toEqual([[{ queryKey: ['admin', 'summary'] }]])
    },
  )
})

describe('Home of ADMIN: a late answer', () => {
  const press = async (button: string, n: number) =>
    userEvent.click(await screen.findByTestId(`${button}-${UUID.replace(/0$/, String(n))}`))

  it.each([
    ['another action', 'confirm-payout-button', 2, 'confirm-dialog'],
    ['another row, the same action', 'tx-row-pay-salary', 4, 'salary-dialog'],
  ])('leaves the window of %s open; the list is asked for again', async (_n, button, n, dialog) => {
    answers['/admin/summary'] = {
      ...ADMIN,
      activeTransactions: [...ADMIN.activeTransactions, activeTx(4, 'SALARY', 'PENDING')],
    }
    show(AdminDashboard)
    await press('tx-row-pay-salary', 3)
    const answerOfRow3 = dialogs.close
    act(() => dialogs.close())
    await press(button, n)
    await waitFor(() => expect(requests).toHaveLength(2))

    requests = []
    act(answerOfRow3)
    expect(screen.getByTestId(dialog)).toHaveTextContent(UUID.replace(/0$/, String(n)))
    await waitFor(() => expect(requests).toEqual(['/admin/summary']))

    act(() => dialogs.close())
    expect(screen.queryByTestId(dialog)).not.toBeInTheDocument()
  })
})

describe('Home of SENIOR', () => {
  it('the figures', async () => {
    show(SeniorDashboard)
    expect(await tile('kpi-active-projects')).toBe('Активні проєкти2Проєкти, де ви сеньйор')
    expect(await tile('kpi-senior-income')).toBe('Дохід за місяць1 200,00 USDУсього 5 500,00 USD')
    expect(await tile('kpi-pending-payouts')).toBe('Очікують виплати32 400,00 USD')
  })

  it('no salary block, whatever the summary says about the salary', async () => {
    show(SeniorDashboard)
    await screen.findByTestId('senior-kpi-grid')
    expect(document.body).not.toHaveTextContent(/50.000|зарплат/i)
  })

  it('the share strip opens the payout window with every payable income', async () => {
    answers['/transactions'] = [
      tx('a', 'SENIOR_INCOME', 'VALIDATED'),
      tx('b', 'SENIOR_INCOME', 'VALIDATED', { payoutRequestId: 'pr' }),
      tx('c', 'SENIOR_INCOME', 'VALIDATED'),
    ]
    show(SeniorDashboard)
    await userEvent.click(await screen.findByTestId('company-share-cta-button'))
    expect(screen.getByTestId('payout-dialog')).toHaveTextContent('[[],["a","c"]]')
  })

  it('the placeholder has the blocks of the page; what may be absent is not promised', async () => {
    answers['/finance/senior-summary'] = HANG
    answers['/pending'] = { mine: [DECISION], proposedByMe: [] }
    answers['/transactions'] = [tx('a', 'SENIOR_INCOME', 'VALIDATED')]
    show(SeniorDashboard)
    const earnings = await screen.findByTestId('earnings-loading')
    // Beside the list from 1280 px, as when loaded: both stand in one grid.
    /* eslint-disable testing-library/no-node-access -- the grid has no role or label */
    const grid = earnings.parentElement!
    expect(grid).toContainElement(screen.getByTestId('senior-in-progress-panel'))
    expect(screen.queryByTestId('company-share-cta-strip')).not.toBeInTheDocument()
    expect(screen.queryByText('Очікують вашого рішення')).not.toBeInTheDocument()
    cleanup()

    answers['/finance/senior-summary'] = SENIOR
    show(SeniorDashboard)
    const loaded = (await screen.findByTestId('earnings-stats-grid')).parentElement!
    expect(loaded.className).toBe(grid.className)
    /* eslint-enable testing-library/no-node-access */
    expect(screen.queryByTestId('earnings-loading')).not.toBeInTheDocument()
  })

  it('without the summary the share strip stays; the earnings, which need it, do not', async () => {
    answers['/finance/senior-summary'] = FAIL
    answers['/transactions'] = [tx('a', 'SENIOR_INCOME', 'VALIDATED')]
    show(SeniorDashboard)
    expect(await screen.findByTestId('senior-kpi-error')).toBeInTheDocument()
    expect(screen.getByTestId('company-share-cta-strip')).toBeInTheDocument()
    expect(screen.queryByTestId('earnings-stats-grid')).not.toBeInTheDocument()
  })
})

const DECISION = {
  kind: 'PROJECT_APPROVAL',
  subjectType: 'PROJECT',
  subjectId: UUID,
  titleKind: 'PROJECT_APPROVAL',
  titleParams: { projectName: 'Дельта' },
  proposedBy: 'Віктор',
  createdAt: '2026-06-01T00:00:00.000Z',
  approvalId: UUID,
  viewerSharePercent: 18,
  seniorName: null,
  actions: ['approve', 'reject', 'open'],
  link: `/projects/${UUID}`,
}

describe.each([
  ['SENIOR', SeniorDashboard, 'senior', '/finance/senior-summary', 'SENIOR_INCOME'],
  ['DROP', DropDashboard, 'drop', '/finance/drop/me/summary', 'DROP_INCOME'],
] as const)('Home of %s: one request fails', (_role, Dashboard, prefix, summary, income) => {
  const decision = () => screen.getByTestId(`pending-project-approval-${UUID}`)
  const row = () => screen.getByTestId(`${prefix}-in-progress-row-a`)
  beforeEach(() => {
    answers['/pending'] = { mine: [DECISION], proposedByMe: [] }
    answers['/transactions'] = [tx('a', income, 'VALIDATED')]
  })

  it('the figures wait for the slowest block, so nothing on the page moves', async () => {
    answers['/transactions'] = HANG
    const client = show(Dashboard)
    const grid = await screen.findByTestId(`${prefix}-kpi-loading`)
    await waitFor(() => expect(client.isFetching()).toBe(1))
    expect(plain(grid)).not.toMatch(/\d/)
  })

  it('opened offline: the notice alone, with no block called failed and no empty heading', () => {
    onlineManager.setOnline(false)
    show(Dashboard)
    // A DROP keeps the tiles, marked «Не завантажено».
    expect(screen.getAllByRole('heading').map((el) => el.textContent)).toEqual(
      prefix === 'drop' ? ['Дашборд', 'Зведення'] : ['Дашборд'],
    )
    expect(screen.queryByTestId(`${prefix}-in-progress-panel`)).not.toBeInTheDocument()
    expect(screen.queryByTestId('pending-project-approvals-error')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('the connection is back: each block waits for its own first answer and is not called failed', async () => {
    onlineManager.setOnline(false)
    answers['/pending'] = HANG
    answers['/transactions'] = HANG
    show(Dashboard)
    act(() => onlineManager.setOnline(true))
    const hub = screen.getByTestId(`${prefix}-dashboard-hub`)
    await waitFor(() => expect(hub).toHaveAttribute('aria-busy', 'true'))
    expect(await screen.findByTestId(`${prefix}-kpi-grid`)).toBeInTheDocument()
    const panel = screen.getByTestId(`${prefix}-in-progress-panel`)
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByTestId(`${prefix}-in-progress-empty`)).not.toBeInTheDocument()
    expect(screen.queryByTestId('pending-project-approvals-error')).not.toBeInTheDocument()
    expect(hub).toHaveAttribute('aria-busy', 'true')
  })

  it('the connection goes and comes back: a form keeps its text, and the failed blocks are back', async () => {
    answers['/pending'] = FAIL
    answers['/transactions'] = FAIL
    show(Dashboard)
    await screen.findByTestId(`${prefix}-in-progress-error`)
    await userEvent.click(screen.getByTestId(`${prefix}-add-income`))
    await userEvent.type(screen.getByTestId('create-dialog'), '1200')
    act(() => onlineManager.setOnline(false))
    expect(screen.queryByTestId(`${prefix}-in-progress-panel`)).not.toBeInTheDocument()
    expect(screen.queryByTestId('pending-project-approvals-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-dialog')).toHaveValue('1200')

    act(() => onlineManager.setOnline(true))
    expect(await screen.findByTestId(`${prefix}-in-progress-error`)).toBeInTheDocument()
    expect(screen.getByTestId('pending-project-approvals-error')).toBeInTheDocument()
    expect(screen.getByTestId('create-dialog')).toHaveValue('1200')
  })

  it('the connection is lost with only the summary loaded: its figures are the last data', async () => {
    for (const url of ['/pending', '/transactions', '/projects/drop/me']) answers[url] = FAIL
    show(Dashboard)
    await screen.findByTestId(`${prefix}-kpi-grid`)
    act(() => onlineManager.setOnline(false))
    expect(screen.getByTestId('home-offline')).toHaveTextContent(
      'Показано останні завантажені дані',
    )
  })

  it('the block that waits for the viewer has an orange heading, the others do not', async () => {
    show(Dashboard)
    expect(await screen.findByRole('heading', { name: 'Очікують вашого рішення' })).toHaveClass(
      'text-orange-400',
    )
    const figures = screen.getByRole('heading', { name: 'Зведення' })
    expect(figures).toHaveClass('text-muted-foreground')
    expect(figures).not.toHaveClass('text-orange-400')
  })

  it('no summary: the decision and the transactions stay, also while the retry runs', async () => {
    answers[summary] = FAIL
    show(Dashboard)
    const card = await screen.findByTestId(`${prefix}-kpi-error`)
    expect(decision()).toBeInTheDocument()
    expect(row()).toBeInTheDocument()
    expect(screen.getByTestId(`${prefix}-create-payout-batch`)).toBeInTheDocument()
    expect(screen.queryByTestId(`${prefix}-stale`)).not.toBeInTheDocument()
    expect(card).not.toHaveTextContent('Не оновлено')

    await userEvent.click(screen.getByTestId(`project-approval-reject-${UUID}`))
    await userEvent.type(screen.getByTestId('project-approval-reject-reason'), 'Дорого')
    answers[summary] = HANG
    // fireEvent: the open form makes the page behind it inert for userEvent.
    fireEvent.click(screen.getByTestId(`${prefix}-kpi-error-retry`))
    await waitFor(() =>
      expect(screen.getByTestId(`${prefix}-kpi-error-retry`)).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )
    expect(card).toBeInTheDocument()
    expect(screen.getByTestId('project-approval-reject-reason')).toHaveValue('Дорого')
  })

  it.each([
    ['the decisions', '/pending', true],
    ['the transactions', '/transactions', true],
    ['the decisions, with no summary', '/pending', false],
    ['the transactions, with no summary', '/transactions', false],
  ])(
    '%s not refreshed: they stay with a warning; its retry asks again',
    async (_n, url, hasSummary) => {
      if (!hasSummary) answers[summary] = FAIL
      // A DROP has one notice for both: it already says that the figures did not load.
      const oneNotice = prefix === 'drop' && !hasSummary
      const notice = oneNotice ? 'drop-kpi-error' : `${prefix}-stale`
      const client = show(Dashboard)
      await screen.findByTestId(`${prefix}-kpi-${hasSummary ? 'grid' : 'error'}`)
      expect(screen.queryByTestId(`${prefix}-stale`)).not.toBeInTheDocument()
      const good = answers[url]
      answers[url] = FAIL
      await act(() => client.refetchQueries({ queryKey: [url.slice(1)] }))
      const stale = await screen.findByTestId(notice)
      expect(stale).toHaveTextContent(oneNotice ? 'Не завантажено' : 'Не оновлено')
      expect(decision()).toBeInTheDocument()
      expect(row()).toBeInTheDocument()
      // The money controls stay usable with the warning.
      expect(screen.getByTestId(`${prefix}-create-payout-batch`)).toBeEnabled()
      expect(screen.getByTestId(`${prefix}-in-progress-payout-a`)).toBeEnabled()
      const strip = screen.queryAllByTestId('company-share-cta-button')
      expect(strip.map((el) => el.hasAttribute('disabled'))).toEqual(
        prefix === 'senior' ? [false] : [],
      )

      answers[url] = good
      requests = []
      await userEvent.click(within(stale).getByRole('button', { name: 'Повторити' }))
      await waitFor(() => expect(screen.queryByTestId(`${prefix}-stale`)).not.toBeInTheDocument())
      // A failing summary is asked more than once: its hook retries by itself.
      await waitFor(() => expect([...new Set(requests)].sort()).toEqual([summary, url].sort()))
    },
  )

  it('decisions never loaded: a line with its own retry, which asks only for them', async () => {
    answers['/pending'] = FAIL
    show(Dashboard)
    const line = await screen.findByTestId('pending-project-approvals-error')
    expect(screen.getByTestId(`${prefix}-kpi-grid`)).toBeInTheDocument()

    answers['/pending'] = { mine: [DECISION], proposedByMe: [] }
    requests = []
    await userEvent.click(within(line).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId(`pending-project-approval-${UUID}`)).toBeInTheDocument()
    expect(line).not.toBeInTheDocument()
    expect(requests).toEqual(['/pending'])
  })

  it.each([['/pending'], ['/transactions']])(
    'a slow retry of %s hides nothing else',
    async (url) => {
      answers[url] = FAIL
      show(Dashboard)
      const grid = await screen.findByTestId(`${prefix}-kpi-grid`)
      answers[url] = HANG
      const testId =
        url === '/pending' ? 'pending-project-approvals-retry' : `${prefix}-in-progress-retry`
      await userEvent.click(screen.getByTestId(testId))
      await waitFor(() =>
        expect(screen.getByTestId(testId)).toHaveAttribute('aria-disabled', 'true'),
      )
      expect(grid).toBeInTheDocument()
    },
  )
})

it('Home of HR: the figures', async () => {
  show(HRDashboard)
  expect(await tile('kpi-open-interviews')).toBe('Відкриті співбесіди5В активних стадіях')
  expect(await tile('kpi-hired-month')).toBe('Найнято за місяць2Перейшли в «Найнято»')
  expect(await tile('kpi-active-projects')).toBe('Активні проєкти9Проєкти сеньйорів команд')
  // The salary figure and the link to the board were removed on purpose.
  expect(screen.getAllByRole('term')).toHaveLength(3)
  expect(screen.queryAllByRole('link')).toHaveLength(0)
})

describe('Home of DROP', () => {
  it('no summary: the count of projects stays in the same grid, only the summary figures are unknown', async () => {
    answers['/finance/drop/me/summary'] = FAIL
    show(DropDashboard)
    const notice = await screen.findByTestId('drop-kpi-error')
    expect(notice).toHaveTextContent('Не завантажено')
    const grid = screen.getByTestId('drop-kpi-grid')
    expect(within(grid).getAllByRole('term')).toHaveLength(4)
    const count = await tile('drop-kpi-active-projects')
    expect(count).toBe('Активні проєкти3Проєкти, де ви дроп')
    // The empty second line keeps the height of the tile.
    expect(await tile('drop-kpi-balance')).toBe('Мій баланс (частка)Невідомо ')
    expect(await tile('drop-kpi-pending-obligation')).toBe('Очікує виплатиНевідомо ')
    expect(await tile('drop-kpi-pending')).toBe(
      'Доходи в роботіНевідомоОчікують валідації або виплати',
    )

    answers['/finance/drop/me/summary'] = DROP
    await userEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(notice).not.toBeInTheDocument())
    // The same grid, not a new one: nothing moved.
    expect(screen.getByTestId('drop-kpi-grid')).toBe(grid)
    expect(await tile('drop-kpi-active-projects')).toBe(count)
    expect(plain(grid)).not.toContain('Невідомо')
  })

  it('no summary: the count of projects has its own loading', async () => {
    answers['/finance/drop/me/summary'] = FAIL
    answers['/projects/drop/me'] = HANG
    const client = show(DropDashboard)
    const grid = await screen.findByTestId('drop-kpi-loading')
    await waitFor(() => expect(client.isFetching()).toBe(1))
    expect(plain(grid)).not.toMatch(/\d|Невідомо/)
    expect(screen.queryByTestId('drop-kpi-error')).not.toBeInTheDocument()
  })

  it('the figures; what the company owes is never added to the balance', async () => {
    show(DropDashboard)
    expect(await tile('drop-kpi-active-projects')).toBe('Активні проєкти3Проєкти, де ви дроп')
    expect(await tile('drop-kpi-balance')).toBe('Мій баланс (частка)3 200,00 USDЧастка 30 %')
    expect(await tile('drop-kpi-pending-obligation')).toBe('Очікує виплати800,48 USD2 зобов’язання')
    // the count holds the PENDING and the VALIDATED incomes, so its caption names both
    expect(await tile('drop-kpi-pending')).toBe('Доходи в роботі8Очікують валідації або виплати')
  })

  it('DROP: every tile keeps room for the longest caption, so the figures stand on one line', async () => {
    show(DropDashboard)
    for (const caption of [/де ви дроп/, /Частка 30/, /зобов’язання/, /валідації або виплати/])
      expect(await screen.findByText(caption)).toHaveAttribute('data-long', 'longest')
  })

  it('a saved income of the DROP: its figures and its projects are read again', async () => {
    const client = show(DropDashboard)
    expect(await tile('drop-kpi-pending')).toContain('8')
    answers['/finance/drop/me/summary'] = { ...DROP, pendingIncomesCount: 9 }
    answers['/projects/drop/me'] = []
    // what the form of an income asks for (`useCreateTransactionMutation`)
    await act(() => client.invalidateQueries({ queryKey: ['drop'] }))
    await waitFor(async () => expect(await tile('drop-kpi-pending')).toContain('9'))
    expect(await tile('drop-kpi-active-projects')).toContain('0')
  })

  it.each([
    [0, 'Немає зобов’язань'],
    [1, '1 зобов’язання'],
    [5, '5 зобов’язань'],
    [11, '11 зобов’язань'],
  ])('%d obligations: «%s»', async (count, text) => {
    answers['/finance/drop/me/summary'] = { ...DROP, pendingObligationCount: count }
    show(DropDashboard)
    expect(await tile('drop-kpi-pending-obligation')).toBe(`Очікує виплати800,48 USD${text}`)
  })

  it('an unknown count of projects is not a zero, and the retry asks for both', async () => {
    answers['/projects/drop/me'] = FAIL
    show(DropDashboard)
    expect(await tile('drop-kpi-active-projects')).toContain('Невідомо')
    answers['/projects/drop/me'] = []
    requests = []
    await userEvent.click(screen.getByTestId('drop-stale-retry'))
    await waitFor(async () => expect(await tile('drop-kpi-active-projects')).toContain('проєкти0'))
    expect(requests.sort()).toEqual(['/finance/drop/me/summary', '/projects/drop/me'])
    expect(screen.queryByTestId('drop-stale')).not.toBeInTheDocument()
  })
})

describe.each([
  ['SENIOR', SeniorDashboard, 'senior', 'SENIOR_INCOME'],
  ['DROP', DropDashboard, 'drop', 'DROP_INCOME'],
] as const)('Home of %s: transactions in progress', (_role, Dashboard, prefix, income) => {
  const list = () => screen.findByTestId(`${prefix}-in-progress-list`)

  it('nothing in progress: a sentence and the one way to start', async () => {
    answers['/transactions'] = [
      tx('paid', income, 'PAID'),
      tx('done', 'PAYOUT', 'PAID', { payoutRequestId: 'pr' }),
      tx('other', 'ADMIN_INCOME', 'PENDING'),
      tx('settlement', 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT'),
    ]
    show(Dashboard)
    expect(await screen.findByTestId(`${prefix}-in-progress-empty`)).toHaveTextContent(
      'Немає транзакцій у роботі. Додайте дохід, щоб почати.',
    )
    expect(screen.getAllByRole('button')).toHaveLength(1)
    await userEvent.click(screen.getByTestId(`${prefix}-add-income`))
    expect(screen.getByTestId('create-dialog')).toBeInTheDocument()
  })

  it('while it loads: three placeholder rows, and the button stands where it will stay', async () => {
    answers['/transactions'] = HANG
    show(Dashboard)
    const panel = await screen.findByTestId(`${prefix}-in-progress-panel`)
    // eslint-disable-next-line testing-library/no-node-access -- a placeholder has no role or label
    expect(panel.querySelectorAll('[data-slot="skeleton-row"]')).toHaveLength(3)
    expect(within(panel).getByTestId(`${prefix}-add-income`)).toBeInTheDocument()
  })

  it('newest first, with the project or a word for none, and the date', async () => {
    answers['/transactions'] = [
      tx('old', income, 'PENDING', { createdAt: '2026-05-01T00:00:00.000Z', projectName: null }),
      tx('new', income, 'VALIDATED'),
      tx('payout', 'PAYOUT', 'PENDING_PAYMENT', {
        payoutRequestId: 'pr',
        createdAt: '2026-05-20T00:00:00.000Z',
      }),
    ]
    show(Dashboard)
    const rows = within(await list())
      .getAllByRole('listitem')
      .map(plain)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatch(/^Альфа.*1 000,00 USD.*01\.06\.26/)
    expect(rows[1]).toMatch(/^Виплата \(USDT\).*20\.05\.26/)
    expect(rows[2]).toMatch(/^Без проєкту.*01\.05\.26/)
  })

  it('only a validated income without a payout may start one; the footer takes them all', async () => {
    answers['/transactions'] = [
      tx('a', income, 'VALIDATED'),
      tx('b', income, 'VALIDATED', { payoutRequestId: 'pr' }),
      tx('c', income, 'PENDING'),
    ]
    show(Dashboard)
    await list()
    expect(screen.getAllByTestId(new RegExp(`^${prefix}-in-progress-payout-`))).toHaveLength(1)
    expect(screen.getByTestId(`${prefix}-in-progress-payout-a`)).toHaveTextContent(
      'Створити заявку на виплату',
    )
    expect(screen.getByTestId(`${prefix}-in-progress-status-c`)).toHaveTextContent(
      'Очікує валідації',
    )
    await userEvent.click(screen.getByTestId(`${prefix}-in-progress-payout-a`))
    expect(screen.getByTestId('payout-dialog')).toHaveTextContent('[["a"],["a"]]')
    act(() => dialogs.close())
    expect(screen.queryByTestId('payout-dialog')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId(`${prefix}-create-payout-batch`))
    expect(screen.getByTestId('payout-dialog')).toHaveTextContent('[[],["a"]]')
  })

  it('no footer when nothing may be paid out', async () => {
    answers['/transactions'] = [tx('c', income, 'PENDING')]
    show(Dashboard)
    await list()
    expect(screen.queryByTestId(`${prefix}-create-payout-batch`)).not.toBeInTheDocument()
  })

  it('an unpaid payout opens its request; without a request there is nothing to press', async () => {
    answers['/transactions'] = [
      tx('p1', 'PAYOUT', 'PENDING_PAYMENT', { payoutRequestId: 'request-1' }),
      tx('p2', 'PAYOUT', 'PENDING_PAYMENT'),
    ]
    show(Dashboard)
    await list()
    expect(screen.queryByTestId(`${prefix}-pay-payout-p2`)).not.toBeInTheDocument()
    const pay = screen.getByTestId(`${prefix}-pay-payout-p1`)
    expect(pay).toHaveTextContent('Оплатити')
    await userEvent.click(pay)
    expect(screen.getByTestId('payout-detail-dialog')).toHaveTextContent('request-1')
  })

  it.each([
    ['the income form', `${prefix}-add-income`, 'create-dialog'],
    ['a payout', `${prefix}-pay-payout-p1`, 'payout-detail-dialog'],
    ['the payout window', `${prefix}-create-payout-batch`, 'payout-dialog'],
  ])('closing %s loads the list and the figures again', async (_name, opener, dialog) => {
    answers['/transactions'] = [
      tx('a', income, 'VALIDATED'),
      tx('p1', 'PAYOUT', 'PENDING_PAYMENT', { payoutRequestId: 'request-1' }),
    ]
    show(Dashboard)
    await list()
    await userEvent.click(screen.getByTestId(opener))
    requests = []
    act(() => dialogs.close())
    expect(screen.queryByTestId(dialog)).not.toBeInTheDocument()
    const summary = prefix === 'drop' ? '/finance/drop/me/summary' : '/finance/senior-summary'
    await waitFor(() => expect(requests.sort()).toEqual([summary, '/transactions']))
  })

  it('a list that could not be loaded is not called empty', async () => {
    answers['/transactions'] = FAIL
    show(Dashboard)
    const error = await screen.findByTestId(`${prefix}-in-progress-error`)
    expect(error).toHaveTextContent('Не вдалося завантажити транзакції')
    expect(screen.queryByTestId(`${prefix}-in-progress-empty`)).not.toBeInTheDocument()
    expect(screen.getByTestId(`${prefix}-add-income`)).toBeInTheDocument()
    expect(screen.getByTestId(`${prefix}-kpi-grid`)).toBeInTheDocument()
    answers['/transactions'] = [tx('a', income, 'PENDING')]
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    expect(within(await list()).getAllByRole('listitem')).toHaveLength(1)
  })
})
