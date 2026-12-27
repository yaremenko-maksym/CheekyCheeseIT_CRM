/**
 * stats.test.tsx — role split, figures and states of /stats.
 *
 * ADMIN sees: all-time KPIs, the monthly chart, the partner accounts, the month KPIs that follow
 * the chart period, and the income control section (own suite: income-compliance.test.tsx).
 * A MANAGER sees only the own-account view; every other role renders nothing and is sent to /.
 *
 * Heavy dependencies (router file-route, query client, the chart, finance api) are mocked so the
 * component renders in isolation.
 */
import { describe, expect, it, vi, beforeEach, beforeAll } from 'vitest'
import { act, render as rtlRender, screen, within, type RenderResult } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import type { FinanceSummaryDto, IncomeComplianceReceiverDto, SessionUser } from '@crm/shared'
import { FOURTEEN_MONTHS_SUMMARY } from '@/test/fixtures/fourteen-months'
import type { ChartPeriod } from '@/components/stats/chart-months'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

// `StatsPage` calls `useLingui()`/`<Trans>` now — wrap every render (same
// pattern as `cascade-impact-panel.test.tsx`).
function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

// ── Mocks ─────────────────────────────────────────────────────────────────────

const navigateMock = vi.fn()
const useAuthMock = vi.fn()
const useQueryMock = vi.fn()
const network = vi.hoisted(() => ({ online: true, listeners: new Set<() => void>() }))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (opts: unknown) => opts,
  useNavigate: () => navigateMock,
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: unknown) => useQueryMock(opts),
  onlineManager: {
    isOnline: () => network.online,
    subscribe: (cb: () => void) => {
      network.listeners.add(cb)
      return () => network.listeners.delete(cb)
    },
  },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => useAuthMock(),
}))

// The chart has its own suite; the stub shows what the page passes and switches the period.
vi.mock('@/components/stats/FinanceChart', () => ({
  FinanceChart: ({
    months,
    period,
    onPeriodChange,
  }: {
    months: unknown[] | undefined
    period: ChartPeriod
    onPeriodChange: (p: ChartPeriod) => void
  }) => (
    <div data-testid="chart-stub" data-period={period} data-months={String(months?.length)}>
      {(['6', '12', 'all'] as const).map((p) => (
        <button key={p} type="button" onClick={() => onPeriodChange(p)}>
          {p}
        </button>
      ))}
    </div>
  ),
}))

vi.mock('./finance/api', () => ({
  financeApi: { getSummary: vi.fn(), getIncomeCompliance: vi.fn() },
}))

vi.mock('./stats/components/partner-accounts/PartnerAccountsSection', () => ({
  PartnerAccountsSection: () => <div data-testid="stats-partner-accounts" />,
}))
vi.mock('./stats/components/partner-accounts/ManagerStatsView', () => ({
  ManagerStatsView: () => <div data-testid="stats-page-manager" />,
}))

import { StatsPage, receiverStatus } from './stats'

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeUser(role: SessionUser['role']): SessionUser {
  return {
    id: '00000000-0000-4000-a000-000000000001',
    email: `${role.toLowerCase()}@test.spec`,
    displayName: `Test ${role}`,
    avatarUrl: null,
    avatarDocumentId: null,
    role,
    seniorSharePercent: 26,
    locale: 'uk',
    legalFullName: null,
  }
}

function makeSummary(): FinanceSummaryDto {
  return {
    totalIncome: 10000,
    totalExpenses: 2000,
    totalSalaries: 3000,
    netBalance: 5000,
    adminBalances: [
      { userId: 'admin-1', displayName: 'Admin One', balance: 4000 },
      { userId: 'admin-2', displayName: 'Admin Two', balance: 1000 },
    ],
    dropBalances: [],
    monthly: [
      { month: '2026-05', income: 4000, expenses: 800, salaries: 1200, profit: 2000 },
      { month: '2026-06', income: 6000, expenses: 1200, salaries: 1800, profit: 3000 },
    ],
  }
}

const refetch = vi.fn()
const IDLE = { isLoading: false, isFetching: false, errorUpdateCount: 0, refetch }

/** The summary query in one state; the income control query stays unanswered. */
function setupQuery(role: SessionUser['role'], state: Record<string, unknown>) {
  useAuthMock.mockReturnValue({ user: makeUser(role), isLoading: false })
  useQueryMock.mockImplementation((opts: { queryKey?: unknown[] }) =>
    opts?.queryKey?.[0] === 'finance-summary'
      ? { ...IDLE, data: undefined, ...state }
      : { ...IDLE, data: undefined },
  )
  return render(<StatsPage />)
}
const setup = (role: SessionUser['role'], over: Partial<FinanceSummaryDto> = {}) =>
  setupQuery(role, { data: { ...makeSummary(), ...over } })

/** `[label, value, third line]` of every KPI in a group, as shown. */
function kpis(testId: string): (string | undefined)[][] {
  const group = screen.getByTestId(testId)
  const labels = within(group).getAllByRole('term')
  return labels.map((label) => {
    // eslint-disable-next-line testing-library/no-node-access -- a KPI is its <dt> plus the <dd>s beside it
    const row = label.parentElement!
    return [
      label.textContent ?? '',
      ...within(row)
        .getAllByRole('definition')
        .map((dd) => dd.textContent?.replace(/\s/g, ' ').trim()),
    ]
  })
}

beforeEach(() => {
  network.online = true
  navigateMock.mockReset()
  useAuthMock.mockReset()
  useQueryMock.mockReset()
  refetch.mockReset()
})

// ── Tests ─────────────────────────────────────────────────────────────────────

/**
 * Money parity. The amounts below were printed by the previous /stats screen (origin/main at
 * 5ea6f6c8a) for `FOURTEEN_MONTHS_SUMMARY`; the redesigned one must print the same for the whole
 * history. Deliberate differences: the shared money format (was "$252,601.64"), a plus on a profit,
 * the minus of the trend is U+2212 (was "-8.0%") and the average is labelled «Середній дохід на
 * місяць» (was «Середній дохід / міс.»).
 */
describe('StatsPage — the same figures as before the redesign', () => {
  it('all time', () => {
    setup('ADMIN', FOURTEEN_MONTHS_SUMMARY)
    expect(kpis('stats-kpis-all-time')).toEqual([
      ['Загальний дохід', '252 601,64 USD', '−8,0 % проти жовтня 2026'],
      ['Витрати', '77 201,34 USD'],
      ['Зарплати', '95 900,20 USD'],
      ['Чистий баланс', '79 500,10 USD'],
    ])
  })

  it('months, with the period «Усі»', async () => {
    setup('ADMIN', FOURTEEN_MONTHS_SUMMARY)
    await userEvent.click(screen.getByRole('button', { name: 'all' }))
    expect(kpis('stats-kpis-months')).toEqual([
      ['Дохід за останній місяць', '19 600,40 USD', 'листопад 2026 р.'],
      ['Чистий прибуток за останній місяць', '+6 500,10 USD', 'Маржа: 33,2 %'],
      ['Середній дохід на місяць', '18 042,97 USD', '14 місяців з даними'],
      ['Найкращий місяць', '24 123,45 USD', 'жовтень 2025 р.'],
    ])
  })
})

describe('StatsPage — the chart period', () => {
  // Counted by hand: 212601.64 / 12 and 110200.40 / 6. October 2025 is outside both periods.
  it.each([
    ['12', '17 716,80 USD', '12 місяців з даними', 'за останні 12 місяців з даними'],
    ['6', '18 366,73 USD', '6 місяців з даними', 'за останні 6 місяців з даними'],
  ])(
    '%s months: scopes the average and the best month only',
    async (period, avg, caption, scope) => {
      setup('ADMIN', FOURTEEN_MONTHS_SUMMARY)
      await userEvent.click(screen.getByRole('button', { name: period }))
      expect(screen.getByTestId('chart-stub')).toHaveAttribute('data-months', period)
      expect(kpis('stats-kpis-months')).toEqual([
        ['Дохід за останній місяць', '19 600,40 USD', 'листопад 2026 р.'],
        ['Чистий прибуток за останній місяць', '+6 500,10 USD', 'Маржа: 33,2 %'],
        ['Середній дохід на місяць', avg, caption],
        ['Найкращий місяць', '21 300,00 USD', 'жовтень 2026 р.'],
      ])
      expect(screen.getByTestId('stats-months-section')).toHaveTextContent(scope)
      expect(kpis('stats-kpis-all-time')).toEqual([
        ['Загальний дохід', '252 601,64 USD', '−8,0 % проти жовтня 2026'],
        ['Витрати', '77 201,34 USD'],
        ['Зарплати', '95 900,20 USD'],
        ['Чистий баланс', '79 500,10 USD'],
      ])
    },
  )

  it('opens on 12 months', () => {
    setup('ADMIN', FOURTEEN_MONTHS_SUMMARY)
    expect(screen.getByTestId('chart-stub')).toHaveAttribute('data-period', '12')
    expect(screen.getByTestId('chart-stub')).toHaveAttribute('data-months', '12')
  })
})

describe('StatsPage — signs and missing captions', () => {
  it.each(['uk', 'en'] as const)(
    'a negative total has one minus before its digits on every KPI (%s)',
    async (locale) => {
      await loadCatalog(locale)
      try {
        setup('ADMIN', {
          totalIncome: -1,
          totalExpenses: -2,
          totalSalaries: -3,
          netBalance: -67985724,
          monthly: [{ month: '2026-06', income: -4, expenses: 0, salaries: 0, profit: -5 }],
        })
        const figures = [...kpis('stats-kpis-all-time'), ...kpis('stats-kpis-months')]
        const [big, dot] = locale === 'uk' ? ['67 985 724', ','] : ['67,985,724', '.']
        expect(figures.map((k) => k[1])).toEqual(
          ['1', '2', '3', big, '4', '5', '4', '4'].map((n) => `−${n}${dot}00 USD`),
        )
      } finally {
        await loadCatalog('uk')
      }
    },
  )

  it('only the net balance and the last profit take the loss colour, by their shown cents', () => {
    setup('ADMIN', {
      totalExpenses: -2,
      netBalance: -5,
      monthly: [{ month: '2026-06', income: 4, expenses: 0, salaries: 0, profit: -0.004 }],
    })
    expect(screen.getByText('−5,00 USD')).toHaveClass('text-red-400')
    expect(screen.getByText('−2,00 USD')).toHaveClass('text-foreground')
    expect(screen.getByText('0,00 USD')).toHaveClass('text-foreground')
  })

  it('a loss last month takes the loss colour, a positive balance does not', () => {
    setup('ADMIN', {
      monthly: [{ month: '2026-06', income: 4, expenses: 0, salaries: 0, profit: -7 }],
    })
    expect(screen.getByText('−7,00 USD')).toHaveClass('text-red-400')
    expect(screen.getByText('5 000,00 USD')).toHaveClass('text-foreground')
  })

  it('a profit has a plus, a zero one and a positive balance have no sign', () => {
    const { unmount } = setup('ADMIN')
    expect(kpis('stats-kpis-months')[1]![1]).toBe('+3 000,00 USD')
    expect(kpis('stats-kpis-all-time')[3]![1]).toBe('5 000,00 USD')
    unmount()
    setup('ADMIN', {
      monthly: [{ month: '2026-06', income: 4, expenses: 4, salaries: 0, profit: 0 }],
    })
    expect(kpis('stats-kpis-months')[1]![1]).toBe('0,00 USD')
  })

  it('growth has a plus; no previous month and no income leave the line empty, not missing', () => {
    const { unmount } = setup('ADMIN')
    // (6000 - 4000) / 4000
    expect(screen.getByText('+50,0 % проти травня 2026')).toBeInTheDocument()
    unmount()
    setup('ADMIN', {
      monthly: [{ month: '2026-06', income: 0, expenses: 5, salaries: 0, profit: -5 }],
    })
    expect(kpis('stats-kpis-all-time')[0]).toEqual(['Загальний дохід', '10 000,00 USD', ''])
    expect(kpis('stats-kpis-months')[1]).toEqual([
      'Чистий прибуток за останній місяць',
      '−5,00 USD',
      '',
    ])
  })

  it('names the month it is compared with, also across a gap and a year', async () => {
    const month = { expenses: 0, salaries: 0, profit: 0 }
    const monthly = [
      { month: '2025-11', income: 100, ...month },
      { month: '2026-06', income: 150, ...month },
    ]
    const { unmount } = setup('ADMIN', { monthly })
    expect(screen.getByText('+50,0 % проти листопада 2025')).toBeInTheDocument()
    unmount()
    await loadCatalog('en')
    setup('ADMIN', { monthly })
    expect(screen.getByText('+50.0% vs. November 2025')).toBeInTheDocument()
    await loadCatalog('uk')
  })

  it('an unchanged income is a zero without a sign', () => {
    const month = { income: 10, expenses: 0, salaries: 0, profit: 10 }
    setup('ADMIN', {
      monthly: [
        { month: '2026-05', ...month },
        { month: '2026-06', ...month },
      ],
    })
    expect(screen.getByText('0,0 % проти травня 2026')).toBeInTheDocument()
  })
})

describe('StatsPage — layout', () => {
  it('one block order: all time, chart, partner accounts, months, income control', () => {
    setup('ADMIN')
    const order = [
      'stats-kpis-all-time',
      'chart-stub',
      'stats-partner-accounts',
      'stats-kpis-months',
      'income-compliance-section',
    ].map((id) => screen.getByTestId(id))
    for (const [i, el] of order.slice(1).entries())
      expect(order[i]!.compareDocumentPosition(el)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'За весь час',
      'Місяці',
      'Контроль доходів',
    ])
  })

  it('no removed block is back: company account, admin settlement, "other sections"', () => {
    setup('ADMIN')
    for (const text of [
      'Рахунок компанії',
      'Баланси партнерів',
      'Для вирівнювання',
      'Інші розділи',
    ])
      expect(screen.queryByText(new RegExp(text))).not.toBeInTheDocument()
  })
})

describe('StatsPage — loading', () => {
  it('is the loaded tree with placeholders: every label at once, every figure a bar', () => {
    vi.useFakeTimers()
    try {
      setupQuery('ADMIN', { isLoading: true, isFetching: true })
      expect(kpis('stats-kpis-all-time')).toEqual([
        ['Загальний дохід', '', ''],
        ['Витрати', ''],
        ['Зарплати', ''],
        ['Чистий баланс', ''],
      ])
      expect(kpis('stats-kpis-months')).toEqual([
        ['Дохід за останній місяць', '', ''],
        ['Чистий прибуток за останній місяць', '', ''],
        ['Середній дохід на місяць', '', ''],
        ['Найкращий місяць', '', ''],
      ])
      expect(screen.getByTestId('chart-stub')).toHaveAttribute('data-months', 'undefined')
      expect(screen.getByRole('status')).toHaveTextContent('Завантаження статистики')
      const body = screen.getByTestId('stats-body')
      expect(body).toHaveAttribute('aria-busy', 'true')
      // The bars shimmer only on a load slower than the pending delay.
      const hidden = '**:data-[slot=value-skeleton]:invisible'
      expect(body).toHaveClass(hidden)
      act(() => vi.advanceTimersByTime(180))
      expect(body).not.toHaveClass(hidden)
    } finally {
      vi.useRealTimers()
    }
  })

  it('loaded: not busy, no loading status', () => {
    setup('ADMIN')
    expect(screen.getByTestId('stats-body')).not.toHaveAttribute('aria-busy')
    expect(screen.queryByText('Завантаження статистики')).not.toBeInTheDocument()
  })
})

describe('StatsPage — empty, error, offline', () => {
  it('empty: zero totals and a state card in the chart’s place; no month block', () => {
    setup('ADMIN', {
      totalIncome: 0,
      totalExpenses: 0,
      totalSalaries: 0,
      netBalance: 0,
      monthly: [],
    })
    expect(kpis('stats-kpis-all-time').map((k) => k[1])).toEqual(Array(4).fill('0,00 USD'))
    expect(screen.getByTestId('stats-empty')).toHaveTextContent(
      'Ще немає данихГрафік і підсумки з’являться після першого оплаченого доходу.',
    )
    expect(screen.queryByTestId('chart-stub')).not.toBeInTheDocument()
    expect(screen.queryByTestId('stats-kpis-months')).not.toBeInTheDocument()
    expect(screen.getByTestId('stats-partner-accounts')).toBeInTheDocument()
  })

  it('error: one alert and nothing else; the retry refetches', async () => {
    setupQuery('ADMIN', { errorUpdateCount: 1 })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Не вдалося завантажити статистикуСпробуйте ще раз трохи пізніше.',
    )
    for (const id of ['stats-kpis-all-time', 'stats-partner-accounts', 'income-compliance-section'])
      expect(screen.queryByTestId(id)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('a running retry keeps the alert and the button, which ignores more presses', async () => {
    setupQuery('ADMIN', { errorUpdateCount: 1, isLoading: true, isFetching: true })
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(retry)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('a failed refresh keeps the figures and says so beside the heading, with a retry', async () => {
    setupQuery('ADMIN', { data: makeSummary(), errorUpdateCount: 1, isRefetchError: true })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('10 000,00 USD')).toBeInTheDocument()
    const stale = screen.getByTestId('stats-stale')
    expect(stale).toHaveTextContent('Не оновлено')
    await userEvent.click(within(stale).getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('no such warning while the figures are fresh', () => {
    setup('ADMIN')
    expect(screen.queryByTestId('stats-stale')).not.toBeInTheDocument()
  })

  it('offline with data: a banner over the last figures, gone when the network is back', () => {
    network.online = false
    setup('ADMIN')
    expect(screen.getByTestId('stats-offline')).toHaveTextContent(
      'Немає з’єднання. Показано останні завантажені дані.',
    )
    expect(screen.getByText('10 000,00 USD')).toBeInTheDocument()
    network.online = true
    act(() => network.listeners.forEach((cb) => cb()))
    expect(screen.queryByTestId('stats-offline')).not.toBeInTheDocument()
  })

  it('offline with nothing loaded: the notice alone, no word about the server', () => {
    network.online = false
    setupQuery('ADMIN', { fetchStatus: 'paused' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByTestId('stats-body')).not.toBeInTheDocument()
    expect(screen.getByTestId('stats-offline')).toHaveTextContent(
      /^Немає з’єднання\. Дані ще не завантажено\.$/,
    )
  })

  it('the connection is lost while the first load runs: nothing is called loaded', () => {
    network.online = false
    setupQuery('ADMIN', { isLoading: true, isFetching: true, fetchStatus: 'fetching' })
    expect(screen.getByTestId('stats-body')).toBeInTheDocument()
    expect(screen.getByTestId('stats-offline')).toHaveTextContent('Дані ще не завантажено')
  })

  it.each([
    ['loaded', { data: makeSummary() }],
    ['loading', { isLoading: true, isFetching: true }],
    ['failed', { errorUpdateCount: 1 }],
  ])('%s: one hidden page heading', (_name, state) => {
    setupQuery('ADMIN', state)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Статистика$/)
  })
})

// backlog #132: `useMemo` used to sit AFTER `if (!user || !isAdmin)
// return null` — a hook declared past an early-return guard. `useAuth()`
// genuinely starts as `{ user: null, isLoading: true }` on the real page's
// FIRST render (the /auth/me query hasn't resolved yet) and later re-renders
// the SAME mounted instance with a resolved, privileged user — exactly the
// loading→resolved transition `rerender()` reproduces below. A hook that
// only runs on SOME renders of a component is a Rules-of-Hooks violation;
// React throws "Rendered more hooks than during the previous render" the
// instant it happens, which took the whole page down via the app's error
// boundary in production (see project_ui_perf_pass memory) — no lint rule
// and no code review caught it; only a live render transition does, which
// is why this pins the transition itself, not just a single static render.
describe('StatsPage — Rules of Hooks (backlog #132 regression)', () => {
  function mockLoadingQueries() {
    useQueryMock.mockReturnValue({ ...IDLE, data: undefined, isLoading: true })
  }

  function mockResolvedQueries() {
    useQueryMock.mockImplementation((opts: { queryKey?: unknown[] }) => {
      const key = opts?.queryKey?.[0]
      return { ...IDLE, data: key === 'finance-summary' ? makeSummary() : undefined }
    })
  }

  it('does not throw when auth resolves loading→ADMIN across renders of the same instance', () => {
    useAuthMock.mockReturnValue({ user: null, isLoading: true })
    mockLoadingQueries()
    const { rerender } = render(<StatsPage />)

    useAuthMock.mockReturnValue({ user: makeUser('ADMIN'), isLoading: false })
    mockResolvedQueries()

    expect(() => rerender(<StatsPage />)).not.toThrow()
    expect(screen.getByTestId('stats-page-admin')).toBeInTheDocument()
  })

  // The guard is `!user || !isAdmin` — the two cases below hit it
  // with exactly ONE side true each, which is what distinguishes `||` from
  // `&&`. Under `&&` a signed-in non-admin viewer (JUNIOR/SENIOR/HR/DROP)
  // would fall through the guard and render the finance page — the exact
  // leak this early return exists to prevent.
  it.each(['JUNIOR', 'SENIOR', 'HR', 'DROP'] as const)(
    'renders nothing for a signed-in viewer without /stats access (%s)',
    (role) => {
      useAuthMock.mockReturnValue({ user: makeUser(role), isLoading: false })
      mockResolvedQueries()

      render(<StatsPage />)

      expect(screen.queryByTestId('stats-page-admin')).not.toBeInTheDocument()
      // No partner account leaks to another role.
      expect(screen.queryByTestId('stats-partner-accounts')).not.toBeInTheDocument()
      expect(screen.queryByTestId('stats-page-manager')).not.toBeInTheDocument()
    },
  )

  it('renders nothing when there is no user at all (other side of the same guard)', () => {
    useAuthMock.mockReturnValue({ user: null, isLoading: false })
    mockResolvedQueries()

    render(<StatsPage />)

    expect(screen.queryByTestId('stats-page-admin')).not.toBeInTheDocument()
  })
})

// PR #1526 (ACCOUNTANT removal): /stats is ADMIN-only, so every other signed-in
// role is bounced to `/`. The bounce must also fire when auth resolves AFTER
// the first render (the real page starts with `user: null`).
describe('StatsPage — non-admin redirect', () => {
  function mockResolvedQueries() {
    useQueryMock.mockReturnValue({ ...IDLE, data: undefined })
  }

  it.each(['JUNIOR', 'SENIOR', 'HR', 'DROP'] as const)('%s is redirected to /', (role) => {
    useAuthMock.mockReturnValue({ user: makeUser(role), isLoading: false })
    mockResolvedQueries()
    render(<StatsPage />)
    expect(navigateMock).toHaveBeenCalledWith({ to: '/' })
  })

  it('MANAGER is not redirected', () => {
    useAuthMock.mockReturnValue({ user: makeUser('MANAGER'), isLoading: false })
    mockResolvedQueries()
    render(<StatsPage />)
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('ADMIN is not redirected', () => {
    useAuthMock.mockReturnValue({ user: makeUser('ADMIN'), isLoading: false })
    mockResolvedQueries()
    render(<StatsPage />)
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('no redirect while there is no user yet', () => {
    useAuthMock.mockReturnValue({ user: null, isLoading: true })
    mockResolvedQueries()
    render(<StatsPage />)
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('redirects once auth resolves to a non-admin on a later render', () => {
    useAuthMock.mockReturnValue({ user: null, isLoading: true })
    mockResolvedQueries()
    const { rerender } = render(<StatsPage />)
    expect(navigateMock).not.toHaveBeenCalled()

    useAuthMock.mockReturnValue({ user: makeUser('SENIOR'), isLoading: false })
    rerender(<StatsPage />)
    expect(navigateMock).toHaveBeenCalledWith({ to: '/' })
  })
})

// task-compliance-overview-pending-types (mutation-gate). `receiverStatus`
// decides the amber-vs-red false-positive-avoidance colour this task exists
// to fix — pinned directly (pure function), not only through rendered text,
// so the boundary arithmetic itself is provably exercised.
describe('receiverStatus (pure) — coverage boundary, mutation-gate', () => {
  function r(overrides: Partial<IncomeComplianceReceiverDto>): IncomeComplianceReceiverDto {
    return {
      userId: 'x',
      displayName: 'X',
      role: 'SENIOR',
      expected: 1,
      submitted: 0,
      pendingCount: 0,
      accruedCount: 0,
      missingProjects: [],
      ...overrides,
    }
  }

  it.each<[string, Partial<IncomeComplianceReceiverDto>, 'complete' | 'pending' | 'lagging']>([
    ['submitted === expected → complete', { expected: 1, submitted: 1 }, 'complete'],
    ['submitted > expected → still complete', { expected: 1, submitted: 2 }, 'complete'],
    [
      'no pending, no accrued at all → lagging',
      { expected: 3, submitted: 0, pendingCount: 0, accruedCount: 0 },
      'lagging',
    ],
    [
      'pending+accrued cover PART of the gap, not all of it → lagging',
      { expected: 3, submitted: 0, pendingCount: 1, accruedCount: 0 },
      'lagging',
    ],
    [
      'accruedCount ALONE exactly covers the gap → pending, never lagging (the reported regression)',
      { expected: 1, submitted: 0, pendingCount: 0, accruedCount: 1 },
      'pending',
    ],
    [
      'pendingCount ALONE exactly covers the gap → pending',
      { expected: 1, submitted: 0, pendingCount: 1, accruedCount: 0 },
      'pending',
    ],
    [
      'pendingCount + accruedCount SUM (not one alone) exactly covers a 2-project gap',
      { expected: 2, submitted: 0, pendingCount: 1, accruedCount: 1 },
      'pending',
    ],
    [
      'pendingCount + accruedCount SUM (not difference) covers a 3-project gap',
      { expected: 3, submitted: 0, pendingCount: 2, accruedCount: 1 },
      'pending',
    ],
    [
      'pending+accrued OVER-covers the gap → still pending, not lagging',
      { expected: 1, submitted: 0, pendingCount: 1, accruedCount: 1 },
      'pending',
    ],
    [
      // mutation-gate: submitted > 0 (not just 0) — proves the gap is
      // `expected - submitted`, not `expected + submitted` (which would give
      // the SAME number whenever submitted is 0, as every case above does).
      // Real gap = 3-1 = 2, exactly covered by pendingCount 2 → pending. The
      // `+` mutant would compute a gap of 4, NOT covered by 2 → lagging.
      'gap is expected MINUS submitted, not plus (submitted > 0 case)',
      { expected: 3, submitted: 1, pendingCount: 2, accruedCount: 0 },
      'pending',
    ],
  ])('%s', (_label, overrides, expectedStatus) => {
    expect(receiverStatus(r(overrides))).toBe(expectedStatus)
  })
})

// Manager-role plan PR 9 (AC 1, AC 3): ADMIN gets every partner account;
// a MANAGER gets only the manager's own account view and never fires the company-wide summary query.
describe('StatsPage — partner accounts role split', () => {
  it('ADMIN sees the partner-accounts section', () => {
    setup('ADMIN')
    expect(screen.getByTestId('stats-partner-accounts')).toBeInTheDocument()
    expect(screen.queryByTestId('stats-page-manager')).not.toBeInTheDocument()
  })

  it("MANAGER sees only the manager's own account view, with the company-wide summary query disabled", () => {
    setup('MANAGER')
    expect(screen.getByTestId('stats-page-manager')).toBeInTheDocument()
    expect(screen.queryByTestId('stats-page-admin')).not.toBeInTheDocument()
    expect(screen.queryByTestId('stats-partner-accounts')).not.toBeInTheDocument()
    expect(useQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['finance-summary'], enabled: false }),
    )
    expect(useQueryMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['finance-summary'], enabled: true }),
    )
  })
})
