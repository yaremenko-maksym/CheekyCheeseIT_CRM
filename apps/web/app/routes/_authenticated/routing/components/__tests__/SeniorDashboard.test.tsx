/**
 * SeniorDashboard.test.tsx — unit tests for the SENIOR рабочий хаб (senior dashboard).
 *
 * Covers:
 *   - loading skeleton state
 *   - error state
 *   - renders 3 KPI cards (active projects / income this month / pending payouts)
 *   - «Мои проекты» panel: rows with share %, empty-state
 *   - «Статус моих выплат» panel: salary status (currency-aware) + total income
 *   - salary status variants (PENDING / PAID / null → «Нет начисления»)
 *   - salary-currency fix: a UAH salary renders «50 000,00 UAH», NOT a $-figure
 *   - «Транзакции в работе» panel: only PENDING/VALIDATED SENIOR_INCOME (NOT
 *     PAID), «Добавить приход» + «Создать выплату» actions, empty-state
 *
 * `useSeniorSummary`, the shared finance dialogs, and `financeApi` are mocked so
 * the component renders in isolation; the transactions query runs through a real
 * QueryClient seeded via the mocked `financeApi.getTransactions`.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { SeniorSummaryDto, TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const useSeniorSummaryMock = vi.fn()
const getTransactionsMock = vi.fn()
const createDialogSpy = vi.fn()
const payoutDialogSpy = vi.fn()
const payoutDetailDialogSpy = vi.fn()

vi.mock('@/hooks/use-senior-summary', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/use-senior-summary')>(
    '@/hooks/use-senior-summary',
  )
  return {
    ...actual,
    useSeniorSummary: () => useSeniorSummaryMock(),
  }
})

vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: {
    getTransactions: () => getTransactionsMock(),
  },
}))

// Stub the shared finance dialogs — they have their own tests. We only assert
// that the dashboard opens them (open=true) on the toolbar / row actions.
vi.mock('@/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog', () => ({
  CreateTransactionDialog: ({ open }: { open: boolean }) => {
    createDialogSpy(open)
    return open ? <div data-testid="mock-create-dialog" /> : null
  },
}))
vi.mock('@/routes/_authenticated/finance/components/dialogs/CompanySharePayoutModal', () => ({
  CompanySharePayoutModal: ({
    open,
    preselectedTxIds,
  }: {
    open: boolean
    preselectedTxIds?: string[]
  }) => {
    payoutDialogSpy(open, preselectedTxIds)
    return open ? <div data-testid="mock-payout-dialog" /> : null
  },
}))
vi.mock('@/routes/_authenticated/finance/components/dialogs/PayoutDetailDialog', () => ({
  PayoutDetailDialog: ({ open, payoutId }: { open: boolean; payoutId: string | null }) => {
    payoutDetailDialogSpy(open, payoutId)
    return open ? <div data-testid="mock-payout-detail-dialog" /> : null
  },
}))

import { resetRowWrites, trackRowWrite } from '@/routes/_authenticated/finance/row-writes'
import { SeniorDashboard } from '../SeniorDashboard'

/** `formatMoney`'s uk amount, computed from `Intl`; whitespace as `toHaveTextContent` normalizes it. */
const uk2dp = (n: number): string =>
  new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .format(n)
    .replace(/\s/g, ' ')

function makeSummary(overrides: Partial<SeniorSummaryDto> = {}): SeniorSummaryDto {
  return {
    activeProjects: {
      count: 2,
      items: [
        { id: 'p1', name: 'Acme Migration', companyName: 'Acme Corp', sharePercent: 40 },
        { id: 'p2', name: 'Globex Platform', companyName: 'Globex', sharePercent: 26 },
      ],
    },
    seniorShareIncome: { total: 5500, thisMonth: 1200, currency: 'USD' },
    pendingPayouts: { count: 3, amount: 2400 },
    // Salary is now currency-aware — UAH proves the bug fix end-to-end.
    // `mySalaryStatus` — DEPRECATED, kept byte-identical to the pre-E-6 shape
    // (security-review MED-3); `mySalaryState` is the new, disambiguated field.
    mySalaryStatus: { amount: 50000, currency: 'UAH', status: 'PENDING' },
    mySalaryState: {
      state: 'EXISTS',
      amount: 50000,
      currency: 'UAH',
      status: 'PENDING',
    },
    mySalaryAggregateState: {
      state: 'EXISTS',
      amount: 50000,
      currency: 'UAH',
      status: 'PENDING',
      transactionCount: 1,
      totals: [
        {
          currency: 'UAH',
          amount: 50000,
          paidAmount: 0,
          pendingAmount: 50000,
          lockedAmount: 0,
        },
      ],
    },
    // task-senior-stats-block — «Статистика заработка» (additive). 8-month
    // history (oldest → newest); newest = «this month», prev = «last month».
    earningsStats: {
      lastMonthIncome: 900,
      monthlyHistory: [
        { month: '2025-11', amount: 300 },
        { month: '2025-12', amount: 450 },
        { month: '2026-01', amount: 0 },
        { month: '2026-02', amount: 700 },
        { month: '2026-03', amount: 1100 },
        { month: '2026-04', amount: 850 },
        { month: '2026-05', amount: 900 },
        { month: '2026-06', amount: 1200 },
      ],
      companyIncomeProgress: { received: 1, total: 2 },
    },
    ...overrides,
  }
}

// Minimal TransactionDto fixture — the dashboard reads only id / type / status /
// amount / currency / projectName / payoutRequestId / createdAt. Other fields
// are filled to satisfy the type; the cast keeps the fixture concise.
function makeTx(overrides: Partial<TransactionDto>): TransactionDto {
  return {
    id: 't1',
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    amount: '1000',
    currency: 'USD',
    senderId: null,
    senderLabel: null,
    senderName: null,
    receiverId: '00000000-0000-4000-a000-000000000001',
    receiverLabel: null,
    receiverName: null,
    projectId: '00000000-0000-4000-b000-000000000001',
    projectName: 'Acme Migration',
    payoutRequestId: null,
    seniorSharePercent: 40,
    seniorSharePercentSource: 'PROJECT',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    txFromAddress: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    txDate: '2026-06-01T00:00:00.000Z',
    createdBy: '00000000-0000-4000-a000-000000000001',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  }
}

function renderDashboard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // task-i18n-stage3a (Task 1) blast-radius: `SeniorDashboard` renders the
  // shared `InProgressPanel`/`EarningsSparkline` (`routing/components/`),
  // which now call `useLingui()` — outside this file's own perimeter
  // (`_authenticated/finance/**` migrates in a later wave).
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nTestProvider>
  )
  return render(<SeniorDashboard />, { wrapper })
}

beforeEach(async () => {
  useSeniorSummaryMock.mockReset()
  getTransactionsMock.mockReset()
  await loadCatalog('uk')
  createDialogSpy.mockReset()
  payoutDialogSpy.mockReset()
  payoutDetailDialogSpy.mockReset()
  getTransactionsMock.mockResolvedValue([])
})

describe('SeniorDashboard', () => {
  it('renders loading skeletons while fetching', async () => {
    useSeniorSummaryMock.mockReturnValue({ data: undefined, isLoading: true, isError: false })
    renderDashboard()
    // A fast load must not flash the skeleton: nothing shows before the pending delay.
    expect(screen.queryByTestId('senior-kpi-loading')).not.toBeInTheDocument()
    expect(await screen.findByTestId('senior-kpi-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('senior-kpi-grid')).not.toBeInTheDocument()
  })

  it('renders error state on fetch failure', () => {
    useSeniorSummaryMock.mockReturnValue({ data: undefined, isLoading: false, isError: true })
    renderDashboard()
    expect(screen.getByTestId('senior-kpi-error')).toBeInTheDocument()
    expect(screen.getByText('Не вдалося завантажити зведення')).toBeInTheDocument()
  })

  describe('KPI cards', () => {
    beforeEach(() => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary(),
        isLoading: false,
        isError: false,
      })
    })

    it('paints the KPI grid at full opacity, with no entrance fade', () => {
      renderDashboard()
      expect(screen.getByTestId('senior-kpi-grid').style.opacity).toBe('1')
      expect(screen.getByTestId('senior-in-progress-panel').parentElement?.style.opacity).toBe('1')
    })

    it('renders all 3 KPI cards', () => {
      renderDashboard()
      expect(screen.getByTestId('kpi-active-projects')).toBeInTheDocument()
      expect(screen.getByTestId('kpi-senior-income')).toBeInTheDocument()
      expect(screen.getByTestId('kpi-pending-payouts')).toBeInTheDocument()
    })

    it('shows active-projects count', () => {
      renderDashboard()
      const cardEl = screen.getByTestId('kpi-active-projects')
      expect(cardEl).toHaveTextContent('2')
      expect(cardEl).toHaveTextContent('Активні проєкти')
      // Mutation gate (StringLiteral): the card's `sub` had no assertion.
      expect(cardEl).toHaveTextContent('Проєкти, де ви сеньйор')
    })

    it('shows income this month + total sub-label (senior-share aggregate stays USD)', () => {
      renderDashboard()
      const cardEl = screen.getByTestId('kpi-senior-income')
      // Mutation gate (StringLiteral): the card's `title` had no assertion.
      expect(cardEl).toHaveTextContent('Дохід за місяць')
      // Independent of the component's own implementation — computed straight
      // from `Intl`, the same source `format.spec.ts` uses (formatMoney is
      // `<amount> <CODE>`, not the old $-prefixed toLocaleString). jest-dom's
      // `toHaveTextContent` normalizes ALL whitespace in the rendered DOM
      // text — including uk-UA's U+00A0 grouping separator — to a plain
      // space, so the expected string is normalized the same way here.
      expect(cardEl).toHaveTextContent(`${uk2dp(1200)} USD`)
      expect(cardEl).toHaveTextContent(`Всього: ${uk2dp(5500)} USD`)
    })

    it('shows pending-payouts count + amount', () => {
      renderDashboard()
      const cardEl = screen.getByTestId('kpi-pending-payouts')
      // Mutation gate (StringLiteral): the card's `title` had no assertion.
      expect(cardEl).toHaveTextContent('Очікують виплати')
      expect(cardEl).toHaveTextContent('3')
      expect(cardEl).toHaveTextContent(`${uk2dp(2400)} USD`)
    })
  })

  describe('«Мои проекты» panel', () => {
    it('renders each own project with its share %', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary(),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      const p1 = screen.getByTestId('senior-project-row-p1')
      expect(p1).toHaveTextContent('Acme Migration')
      expect(p1).toHaveTextContent('Acme Corp')
      expect(screen.getByTestId('senior-project-share-p1')).toHaveTextContent('40%')
      expect(screen.getByTestId('senior-project-share-p2')).toHaveTextContent('26%')
    })

    it('shows empty-state when no active projects', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary({ activeProjects: { count: 0, items: [] } }),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      expect(screen.getByTestId('senior-projects-empty')).toHaveTextContent(
        'Немає активних проєктів',
      )
    })
  })

  describe('«Статус моих выплат» panel — removed (§3 refactor)', () => {
    // Panel was removed in §3 detitle/dashboard refactor.
    // Guard: the panel must NOT appear in the DOM regardless of mySalaryStatus
    // / mySalaryState.
    it('does NOT render the «Статус моих выплат» panel', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary(),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      expect(screen.queryByTestId('senior-salary-status')).not.toBeInTheDocument()
    })

    it('does NOT render salary panel even with mySalaryState EXISTS data', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary({
          mySalaryStatus: { amount: 2000, currency: 'USD', status: 'PAID' },
          mySalaryState: {
            state: 'EXISTS',
            amount: 2000,
            currency: 'USD',
            status: 'PAID',
          },
          mySalaryAggregateState: {
            state: 'EXISTS',
            amount: 2000,
            currency: 'USD',
            status: 'PAID',
            transactionCount: 1,
            totals: [
              {
                currency: 'USD',
                amount: 2000,
                paidAmount: 2000,
                pendingAmount: 0,
                lockedAmount: 0,
              },
            ],
          },
        }),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      expect(screen.queryByTestId('senior-salary-status')).not.toBeInTheDocument()
    })

    // task-salary-month-gap-and-status (E-6): `mySalaryState` is no longer a
    // bare nullable — NOT_CONFIGURED / NOT_CRON_ELIGIBLE / AWAITING_CREATION
    // are the three "no row" states now (see mySalaryStateSchema in
    // @crm/shared). The guard must hold for all of them, since the panel
    // reads neither field.
    it('does NOT render salary panel when mySalaryState is NOT_CONFIGURED', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary({
          mySalaryStatus: null,
          mySalaryState: { state: 'NOT_CONFIGURED' },
        }),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      expect(screen.queryByTestId('senior-salary-status')).not.toBeInTheDocument()
    })

    it('does NOT render salary panel when mySalaryState is NOT_CRON_ELIGIBLE', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary({
          mySalaryStatus: null,
          mySalaryState: { state: 'NOT_CRON_ELIGIBLE' },
        }),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      expect(screen.queryByTestId('senior-salary-status')).not.toBeInTheDocument()
    })

    it('does NOT render salary panel when mySalaryState is AWAITING_CREATION', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary({
          mySalaryStatus: null,
          mySalaryState: { state: 'AWAITING_CREATION' },
        }),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      expect(screen.queryByTestId('senior-salary-status')).not.toBeInTheDocument()
    })
  })

  describe('«Статистика заработка» block (task-senior-stats-block)', () => {
    function mountWith(overrides: Partial<SeniorSummaryDto> = {}) {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary(overrides),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
    }

    it('renders total tile with sparkline (no section heading — §3 removed)', () => {
      mountWith()
      // «СТАТИСТИКА ЗАРАБОТКА» section-heading was removed in §3 refactor.
      expect(screen.queryByTestId('earnings-stats-heading')).not.toBeInTheDocument()
      expect(screen.getByTestId('earnings-total-tile')).toBeInTheDocument()
      // Total reuses seniorShareIncome.total (5500), in the app's money format.
      expect(screen.getByTestId('earnings-total-value')).toHaveTextContent(`${uk2dp(5500)} USD`)
      // Sparkline rendered (non-empty history).
      expect(screen.getByTestId('earnings-sparkline')).toBeInTheDocument()
      expect(screen.queryByTestId('earnings-sparkline-empty')).not.toBeInTheDocument()
    })

    it('shows the «+$X цього місяця» badge when this-month income > 0', () => {
      mountWith()
      const badge = screen.getByTestId('earnings-total-month-badge')
      expect(badge).toHaveTextContent(`+${uk2dp(1200)} USD цього місяця`)
    })

    it('hides the month badge when this-month income is 0', () => {
      mountWith({ seniorShareIncome: { total: 5500, thisMonth: 0, currency: 'USD' } })
      expect(screen.queryByTestId('earnings-total-month-badge')).not.toBeInTheDocument()
    })

    it('does NOT render «Прошлый месяц» tile — replaced by projects list (§3 refactor)', () => {
      mountWith()
      // «Прошлый месяц» tile was removed in §3; projects list is shown instead.
      expect(screen.queryByTestId('earnings-last-month-tile')).not.toBeInTheDocument()
      // Projects tile is present instead.
      expect(screen.getByTestId('earnings-projects-tile')).toBeInTheDocument()
    })

    it('renders «Цей місяць» with the X/N arrival progress bar (NO money expected)', () => {
      mountWith()
      const tile = screen.getByTestId('earnings-this-month-tile')
      expect(tile).toHaveTextContent('Цей місяць')
      // Independent of the component's own implementation — computed straight
      // from `Intl`, the same source-of-truth `format.spec.ts` uses, not by
      // re-deriving the value the same way the component does. Last history
      // entry is '2026-06' (June), see `monthlyHistory` above.
      expect(tile).toHaveTextContent(
        new Intl.DateTimeFormat('uk-UA', {
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        }).format(new Date(Date.UTC(2026, 5, 1))),
      )
      expect(screen.getByTestId('earnings-this-month-value')).toHaveTextContent(
        `${uk2dp(1200)} USD`,
      )
      // Progress: received 1 / total 2 → «1/2 ... 50%».
      expect(screen.getByTestId('earnings-progress-fraction')).toHaveTextContent('1/2')
      expect(screen.getByTestId('earnings-company-progress')).toHaveTextContent(
        'надходжень від компаній',
      )
      // Mutation gate (StringLiteral): the `{' '}` between the fraction span
      // and "надходжень…" had no assertion strict enough to require the
      // space itself — a plain substring match still finds "надходжень…"
      // even with the space removed, since the missing space sits BEFORE
      // it. A regex requiring at least one whitespace char between "1/2"
      // and "надходжень" distinguishes "1/2надходжень" (mutant) from
      // "1/2 надходжень" (real behavior).
      expect(screen.getByTestId('earnings-company-progress')).toHaveTextContent(/1\/2\s+надходжень/)
      expect(screen.getByTestId('earnings-company-progress')).toHaveTextContent('50%')
      const bar = screen.getByRole('progressbar', {
        name: 'Надходження від компаній за цей місяць',
      })
      expect(bar).toHaveAttribute('aria-valuenow', '1')
      expect(bar).toHaveAttribute('aria-valuemax', '2')
    })

    it('does NOT render any money "ожидается получить" / expected-money figure', () => {
      mountWith()
      // The forbidden money-expected wording must never appear in the stats block.
      expect(screen.queryByText(/ожидается получить/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/ожидается ещё получить/i)).not.toBeInTheDocument()
    })

    it('empty state: zero income → flat sparkline still rendered, 0/0 progress 0%', () => {
      mountWith({
        seniorShareIncome: { total: 0, thisMonth: 0, currency: 'USD' },
        earningsStats: {
          lastMonthIncome: 0,
          monthlyHistory: [
            { month: '2026-05', amount: 0 },
            { month: '2026-06', amount: 0 },
          ],
          companyIncomeProgress: { received: 0, total: 0 },
        },
      })
      expect(screen.getByTestId('earnings-total-value')).toHaveTextContent(`${uk2dp(0)} USD`)
      // Non-empty array → sparkline (flat), not the empty placeholder.
      expect(screen.getByTestId('earnings-sparkline')).toBeInTheDocument()
      expect(screen.getByTestId('earnings-progress-fraction')).toHaveTextContent('0/0')
      expect(screen.getByTestId('earnings-company-progress')).toHaveTextContent('0%')
    })
  })

  describe('No finance CTA (removed)', () => {
    it('does NOT render the «Открыть финансы» CTA', () => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary(),
        isLoading: false,
        isError: false,
      })
      renderDashboard()
      expect(screen.queryByTestId('senior-finance-cta')).not.toBeInTheDocument()
    })
  })

  describe('«Транзакции в работе» panel', () => {
    beforeEach(() => {
      useSeniorSummaryMock.mockReturnValue({
        data: makeSummary(),
        isLoading: false,
        isError: false,
      })
    })

    it('shows empty-state when the senior has no in-progress income', async () => {
      getTransactionsMock.mockResolvedValue([])
      renderDashboard()
      expect(await screen.findByTestId('senior-in-progress-empty')).toBeInTheDocument()
    })

    it('lists ONLY PENDING/VALIDATED SENIOR_INCOME — PAID is excluded', async () => {
      getTransactionsMock.mockResolvedValue([
        makeTx({ id: 'pending-1', status: 'PENDING' }),
        makeTx({ id: 'validated-1', status: 'VALIDATED' }),
        makeTx({ id: 'paid-1', status: 'PAID' }),
      ])
      renderDashboard()
      expect(await screen.findByTestId('senior-in-progress-row-pending-1')).toBeInTheDocument()
      expect(screen.getByTestId('senior-in-progress-row-validated-1')).toBeInTheDocument()
      // PAID (terminal / «зелёные») must NOT appear in the in-progress list.
      expect(screen.queryByTestId('senior-in-progress-row-paid-1')).not.toBeInTheDocument()
    })

    // Mutation gate (InProgressPanel.tsx's `t.projectName ?? '—'` row title):
    // no test previously asserted the row's actual displayed project name —
    // `?? '—'` and `&& '—'` produce IDENTICAL results only when
    // `projectName` is falsy; with a real name they diverge (`??` keeps the
    // name, `&&` would show the em-dash instead).
    it('shows the transaction project name (not the em-dash fallback) when present', async () => {
      getTransactionsMock.mockResolvedValue([makeTx({ id: 'pending-1', status: 'PENDING' })])
      renderDashboard()
      const row = await screen.findByTestId('senior-in-progress-row-pending-1')
      expect(row).toHaveTextContent('Acme Migration')
    })

    it('falls back to an em-dash when a non-payout row has no project name', async () => {
      getTransactionsMock.mockResolvedValue([
        makeTx({ id: 'pending-noname', status: 'PENDING', projectName: null }),
      ])
      renderDashboard()
      const row = await screen.findByTestId('senior-in-progress-row-pending-noname')
      expect(row).toHaveTextContent('—')
      expect(row).not.toHaveTextContent('Acme Migration')
    })

    it('renders the row createdAt date with the shortYY style ("01.06.26")', async () => {
      getTransactionsMock.mockResolvedValue([makeTx({ id: 'pending-1', status: 'PENDING' })])
      renderDashboard()
      const row = await screen.findByTestId('senior-in-progress-row-pending-1')
      expect(row).toHaveTextContent('01.06.26')
    })

    it('renders «Создать выплату» ONLY on VALIDATED rows without a payout', async () => {
      getTransactionsMock.mockResolvedValue([
        makeTx({ id: 'pending-1', status: 'PENDING' }),
        makeTx({ id: 'validated-1', status: 'VALIDATED', payoutRequestId: null }),
        makeTx({ id: 'validated-2', status: 'VALIDATED', payoutRequestId: 'pr-existing' }),
      ])
      renderDashboard()
      await screen.findByTestId('senior-in-progress-row-validated-1')
      expect(screen.getByTestId('senior-in-progress-payout-validated-1')).toBeInTheDocument()
      // PENDING row has no payout action.
      expect(screen.queryByTestId('senior-in-progress-payout-pending-1')).not.toBeInTheDocument()
      // VALIDATED row already in a payout has no action.
      expect(screen.queryByTestId('senior-in-progress-payout-validated-2')).not.toBeInTheDocument()
    })

    it('«Добавить приход» opens the (reused) CreateTransactionDialog', async () => {
      getTransactionsMock.mockResolvedValue([])
      renderDashboard()
      await screen.findByTestId('senior-in-progress-empty')
      fireEvent.click(screen.getByTestId('senior-add-income'))
      expect(await screen.findByTestId('mock-create-dialog')).toBeInTheDocument()
    })

    it('«Создать выплату» on a VALIDATED row opens PayoutDialog preselecting that tx', async () => {
      getTransactionsMock.mockResolvedValue([
        makeTx({ id: 'validated-1', status: 'VALIDATED', payoutRequestId: null }),
      ])
      renderDashboard()
      const payoutBtn = await screen.findByTestId('senior-in-progress-payout-validated-1')
      fireEvent.click(payoutBtn)
      expect(await screen.findByTestId('mock-payout-dialog')).toBeInTheDocument()
      await waitFor(() => {
        expect(payoutDialogSpy).toHaveBeenCalledWith(true, ['validated-1'])
      })
    })

    // AC1: PAYOUT PENDING_PAYMENT rows appear in the list with «Оплатить».
    it('renders PAYOUT PENDING_PAYMENT row with «Оплатить» button', async () => {
      getTransactionsMock.mockResolvedValue([
        makeTx({
          id: 'payout-1',
          type: 'PAYOUT',
          status: 'PENDING_PAYMENT',
          payoutRequestId: 'pr-abc',
          projectName: null,
        }),
      ])
      renderDashboard()
      expect(await screen.findByTestId('senior-in-progress-row-payout-1')).toBeInTheDocument()
      expect(screen.getByTestId('senior-pay-payout-payout-1')).toBeInTheDocument()
      expect(screen.getByTestId('senior-pay-payout-payout-1')).toHaveTextContent('Оплатити')
    })

    it('«Оплатить» on a PAYOUT row opens PayoutDetailDialog with correct payoutRequestId', async () => {
      getTransactionsMock.mockResolvedValue([
        makeTx({
          id: 'payout-1',
          type: 'PAYOUT',
          status: 'PENDING_PAYMENT',
          payoutRequestId: 'pr-abc',
          projectName: null,
        }),
      ])
      renderDashboard()
      const payBtn = await screen.findByTestId('senior-pay-payout-payout-1')
      fireEvent.click(payBtn)
      expect(await screen.findByTestId('mock-payout-detail-dialog')).toBeInTheDocument()
      await waitFor(() => {
        expect(payoutDetailDialogSpy).toHaveBeenCalledWith(true, 'pr-abc')
      })
    })

    it('PAYOUT PAID row does NOT appear in the list', async () => {
      getTransactionsMock.mockResolvedValue([
        makeTx({ id: 'payout-paid', type: 'PAYOUT', status: 'PAID', payoutRequestId: 'pr-xyz' }),
      ])
      renderDashboard()
      // Only PENDING_PAYMENT payouts appear; PAID is terminal.
      expect(await screen.findByTestId('senior-in-progress-empty')).toBeInTheDocument()
      expect(screen.queryByTestId('senior-in-progress-row-payout-paid')).not.toBeInTheDocument()
    })

    it('a payment with an unknown result is told on the row and held, until a fresh list', async () => {
      const row = { id: 'payout-1', type: 'PAYOUT', status: 'PENDING_PAYMENT' } as const
      resetRowWrites()
      await trackRowWrite(row, () =>
        Promise.reject(Object.assign(new Error('x'), { isAxiosError: true })),
      ).catch(() => undefined)
      getTransactionsMock.mockResolvedValue([makeTx({ ...row, payoutRequestId: 'pr-1' })])
      renderDashboard()
      const pay = await screen.findByTestId('senior-pay-payout-payout-1')
      expect(screen.getByRole('alert')).toHaveTextContent('Результат невідомий')
      expect(pay).toHaveAttribute('aria-disabled', 'true')
      expect(pay).toHaveAccessibleDescription(/результат попередньої дії ще невідомий/)
      fireEvent.click(screen.getByRole('button', { name: 'Зрозуміло' }))
      expect(pay).not.toHaveAttribute('aria-disabled')
      resetRowWrites()
    })
  })
})
