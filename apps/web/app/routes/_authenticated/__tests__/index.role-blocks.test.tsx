/**
 * Home: which role gets which blocks, figures and actions, and which requests it makes.
 * Only the network is replaced, so nothing here depends on how the blocks are drawn.
 */
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser, TransactionDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const mockNavigate = vi.fn()
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useNavigate: () => mockNavigate,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))
const auth = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: auth.user }) }))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false, refetch: vi.fn() }),
}))

import { Route } from '../index'

const CrmDashboard = Route.options.component!

const uuid = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const ME = uuid(1)
const DATE = '2026-06-01T00:00:00.000Z'

const activeTx = (n: number, type: string, status: string, name: string) => ({
  id: uuid(n),
  type,
  status,
  // A payout names the person who pays it, every other row the person who is paid.
  ...(type === 'PAYOUT'
    ? { senderId: uuid(n + 100), senderName: name, senderLabel: null }
    : { senderId: null, senderName: null, senderLabel: 'COMPANY' }),
  ...(type === 'PAYOUT'
    ? { receiverId: null, receiverName: null, receiverLabel: 'COMPANY' }
    : { receiverId: uuid(n + 100), receiverName: name, receiverLabel: null }),
  projectId: uuid(n + 200),
  projectName: 'Альфа',
  amount: '2400',
  currency: 'USD',
  txDate: DATE,
  payoutRequestId: type === 'PAYOUT' ? uuid(n + 300) : null,
  canPay: status === 'PENDING_PAYMENT',
})

const ADMIN_SUMMARY = {
  kpis: { activeProjects: 14, employees: 37, projectsUnpaidThisMonth: 3, activeInterviews: 6 },
  activeTransactions: [
    activeTx(10, 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', 'Олексій Коваленко'),
    activeTx(11, 'PAYOUT', 'PENDING_PAYMENT', 'Денис Мороз'),
    activeTx(12, 'SALARY', 'PENDING', 'Ігор Сидоренко'),
    activeTx(13, 'SENIOR_INCOME', 'PENDING', 'Марта Литвин'),
  ],
}

const SENIOR_SUMMARY = {
  activeProjects: {
    count: 2,
    items: [{ id: uuid(20), name: 'Альфа', companyName: 'Схід', sharePercent: 20 }],
  },
  seniorShareIncome: { total: 18640, thisMonth: 1320, currency: 'USD' },
  pendingPayouts: { count: 4, amount: 3150 },
  mySalaryStatus: null,
  mySalaryState: { state: 'NOT_CONFIGURED' },
  mySalaryAggregateState: { state: 'NOT_CONFIGURED' },
  earningsStats: {
    lastMonthIncome: 900,
    monthlyHistory: [
      { month: '2026-05', amount: 900 },
      { month: '2026-06', amount: 1320 },
    ],
    companyIncomeProgress: { received: 1, total: 2 },
  },
}

const tx = (n: number, type: string, status: string, extra: Partial<TransactionDto> = {}) => ({
  id: uuid(n),
  type,
  status,
  amount: '4800',
  currency: 'USD',
  receiverId: ME,
  projectId: uuid(n + 200),
  projectName: `Проєкт ${n}`,
  payoutRequestId: null,
  seniorSharePercent: 80,
  createdAt: DATE,
  txDate: DATE,
  ...extra,
})

const feed = (income: string) => [
  tx(30, income, 'VALIDATED'),
  tx(31, income, 'PENDING'),
  tx(32, 'PAYOUT', 'PENDING_PAYMENT', { payoutRequestId: uuid(332), senderId: ME }),
  tx(33, income, 'PAID'),
  tx(34, income, 'VALIDATED', { payoutRequestId: uuid(334) }),
]

const PENDING = {
  mine: [
    {
      approvalId: uuid(40),
      kind: 'PROJECT_APPROVAL',
      subjectType: 'PROJECT',
      subjectId: uuid(41),
      titleKind: 'PROJECT_APPROVAL',
      titleParams: { projectName: 'Дельта' },
      proposedBy: 'Віктор Кравець',
      seniorName: 'Олексій Коваленко',
      viewerSharePercent: 18,
      createdAt: DATE,
      actions: ['approve', 'reject'],
      link: '/projects',
    },
  ],
  proposedByMe: [],
}

const RESPONSES: Record<string, () => unknown> = {
  '/admin/summary': () => ADMIN_SUMMARY,
  '/finance/senior-summary': () => SENIOR_SUMMARY,
  '/interviews/hr-summary': () => ({ openInterviews: 5, hiredThisMonth: 2, activeProjects: 9 }),
  '/finance/drop/me/summary': () => ({
    balance: 2740,
    dropSharePercent: 10,
    pendingIncomesCount: 8,
    debtToCompany: 0,
    pendingObligationAmount: 410,
    pendingObligationCount: 2,
  }),
  '/projects/drop/me': () => [],
  '/pending': () => PENDING,
  '/transactions': () => feed(auth.user?.role === 'DROP' ? 'DROP_INCOME' : 'SENIOR_INCOME'),
}

let requests: string[] = []

const show = (role: SessionUser['role']) => {
  auth.user = { id: ME, role, displayName: 'Я', seniorSharePercent: 80 }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <CrmDashboard />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
}
const buttons = () => screen.queryAllByRole('button').map((b) => b.textContent)
const text = () => document.body.textContent.replace(/\s/g, ' ')

beforeEach(async () => {
  await loadCatalog('uk')
  mockNavigate.mockReset()
  requests = []
  api.defaults.adapter = async (config) => {
    const url = config.url ?? ''
    requests.push(`${config.method?.toUpperCase()} ${url}`)
    const answer = RESPONSES[url]
    if (!answer) throw new Error(`no answer for ${url}`)
    return { data: answer(), status: 200, statusText: 'OK', headers: {}, config }
  }
})

// What each role asks for when it opens Home: every request once, nothing of another role.
const REQUESTS: Record<SessionUser['role'], string[]> = {
  ADMIN: ['GET /admin/summary'],
  SENIOR: ['GET /finance/senior-summary', 'GET /pending', 'GET /transactions'],
  DROP: [
    'GET /finance/drop/me/summary',
    'GET /pending',
    'GET /projects/drop/me',
    'GET /transactions',
  ],
  HR: ['GET /interviews/hr-summary'],
  JUNIOR: [],
  MANAGER: [],
}
const SETTLED: Record<SessionUser['role'], string> = {
  ADMIN: 'admin-active-tx-table',
  SENIOR: 'senior-in-progress-list',
  DROP: 'drop-in-progress-list',
  HR: 'hr-kpi-grid',
  JUNIOR: 'junior-hub-pending',
  MANAGER: 'role-home-pending',
}

describe('Home by role', () => {
  it.each(Object.keys(REQUESTS) as SessionUser['role'][])('%s: the requests', async (role) => {
    show(role)
    expect(await screen.findByTestId(SETTLED[role])).toBeInTheDocument()
    await waitFor(() => expect([...requests].sort()).toEqual(REQUESTS[role]))
  })

  it('ADMIN: four figures, every active transaction, one action where the row can be paid', async () => {
    show('ADMIN')
    await screen.findByTestId('admin-active-tx-table')
    for (const figure of ['14', '37', '3', '6'])
      expect(screen.getByText(figure, { exact: true })).toBeInTheDocument()
    for (const name of ['Олексій Коваленко', 'Денис Мороз', 'Ігор Сидоренко', 'Марта Литвин'])
      expect(screen.getByText(name)).toBeInTheDocument()
    expect(buttons()).toEqual(['Розрахуватися', 'Підтвердити оплату', 'Розрахуватися'])
  })

  it.each([
    [10, 'tx-row-settle-senior-payout'],
    [11, 'confirm-payout-button'],
    [12, 'tx-row-pay-salary'],
  ])('ADMIN: the action of row %d opens one dialog', async (n, testId) => {
    show('ADMIN')
    await userEvent.click(await screen.findByTestId(`${testId}-${uuid(n)}`))
    expect(await screen.findAllByRole('dialog')).toHaveLength(1)
  })

  it('SENIOR: share strip, decision, figures, earnings and the rows in progress', async () => {
    show('SENIOR')
    const list = await screen.findByTestId('senior-in-progress-list')
    expect(await screen.findByTestId('company-share-cta-strip')).toBeInTheDocument()
    expect(await screen.findByTestId('pending-project-approvals-panel')).toHaveTextContent('Дельта')
    expect(screen.getByTestId('pending-project-approvals-panel')).toHaveTextContent(/18\s?%/)
    expect(text()).toContain('1 320,00 USD')
    expect(text()).toContain('18 640,00 USD')
    expect(text()).toContain('3 150,00 USD')
    expect(screen.getByTestId('earnings-company-progress')).toBeInTheDocument()
    expect(screen.getByTestId(`senior-project-row-${uuid(20)}`)).toHaveTextContent(/Альфа.*20\s?%/)
    // Paid income is finished; the one already in a payout stays, without an action.
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(screen.getAllByTestId(/^senior-in-progress-payout-/)).toHaveLength(1)
    expect(screen.getAllByTestId(/^senior-pay-payout-/)).toHaveLength(1)
    expect(screen.getByTestId('senior-add-income')).toBeInTheDocument()
    expect(screen.getByTestId('senior-create-payout-batch')).toBeInTheDocument()
    expect(screen.getByTestId(`project-approval-approve-${uuid(41)}`)).toBeInTheDocument()
    expect(screen.getByTestId(`project-approval-reject-${uuid(41)}`)).toBeInTheDocument()
  })

  it('DROP: figures, decision and the rows in progress; no share strip, no earnings', async () => {
    show('DROP')
    const list = await screen.findByTestId('drop-in-progress-list')
    expect(await screen.findByTestId('pending-project-approvals-panel')).toHaveTextContent('Дельта')
    expect(text()).toContain('2 740,00 USD')
    expect(text()).toContain('410,00 USD')
    expect(text()).toContain('2 зобов’язання')
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(screen.getAllByTestId(/^drop-in-progress-payout-/)).toHaveLength(1)
    expect(screen.getAllByTestId(/^drop-pay-payout-/)).toHaveLength(1)
    expect(screen.getByTestId('drop-add-income')).toBeInTheDocument()
    expect(screen.getByTestId('drop-create-payout-batch')).toBeInTheDocument()
    expect(screen.queryByTestId('company-share-cta-strip')).not.toBeInTheDocument()
    expect(screen.queryByTestId('earnings-company-progress')).not.toBeInTheDocument()
  })

  it('HR: three figures and nothing to press', async () => {
    show('HR')
    const grid = await screen.findByTestId('hr-kpi-grid')
    for (const [testId, value] of [
      ['kpi-open-interviews', '5'],
      ['kpi-hired-month', '2'],
      ['kpi-active-projects', '9'],
    ] as const)
      expect(screen.getByTestId(testId)).toHaveTextContent(value)
    expect(grid).toBeInTheDocument()
    expect(buttons()).toEqual([])
  })
})
