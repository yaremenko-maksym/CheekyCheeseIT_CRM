/**
 * DropFinancePage.test.tsx — unit tests for the drop finance cabinet's incomes
 * table (task-drop-sees-own-obligations §AC3).
 *
 * Covers:
 *   - a 'declared' (DROP_INCOME) row shows the «Приход» badge
 *   - an 'obligation' (DROP_PENDING_PAYOUT/PAYOUT_DROP) row shows the
 *     «Начисление» badge — the "понятное различение" the task requires so a
 *     drop can tell the two income models apart at a glance
 *   - both models render together in one table, side by side
 *
 * Hooks and the create-dialog are mocked so the component renders in
 * isolation (mirrors DropDashboard.test.tsx's pattern).
 *
 * task-i18n-stage3a (Task 1) blast-radius: `DropBalanceCard` (rendered by
 * this page) now calls `useLingui()` — this file is outside the wave's own
 * perimeter (`routes/_authenticated/finance/**` migrates in a later wave),
 * so only the render wrapper changes here, not any product code or copy
 * assertion (this page's own strings stay Russian until its wave).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { FinanceSearch } from '../finance-search'
import type { DropIncomeDto, DropSelfSummaryDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const useDropSummaryMock = vi.fn()
const useDropIncomesMock = vi.fn()
const useDropPaymentsMock = vi.fn()

vi.mock('@/hooks/use-drop-summary', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/use-drop-summary')>(
    '@/hooks/use-drop-summary',
  )
  return {
    ...actual,
    useDropSummary: () => useDropSummaryMock(),
  }
})

vi.mock('@/hooks/use-drop-incomes', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/use-drop-incomes')>(
    '@/hooks/use-drop-incomes',
  )
  return {
    ...actual,
    useDropIncomes: (...args: unknown[]) => useDropIncomesMock(...args),
    useDropPayments: (...args: unknown[]) => useDropPaymentsMock(...args),
  }
})

vi.mock('@/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog', () => ({
  CreateTransactionDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button data-testid="create-dialog" onClick={onClose} /> : null,
}))

import { DROP_SUMMARY_QUERY_KEY } from '@/hooks/use-drop-summary'
import { DropFinancePage } from '../components/DropFinancePage'

function makeSummary(): DropSelfSummaryDto {
  return {
    balance: 120.75,
    dropSharePercent: 5,
    pendingIncomesCount: 1,
    debtToCompany: 0,
    pendingObligationAmount: 300.48,
    pendingObligationCount: 1,
  }
}

function makeIncome(overrides: Partial<DropIncomeDto>): DropIncomeDto {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    companyName: 'TechCorp',
    amount: 1000,
    currency: 'USDT',
    createdAt: '2026-08-01T12:00:00.000Z',
    // CR-809-M-6: NULL by default — the shape of a row that predates #809.
    txDate: null,
    status: 'pending',
    model: 'declared',
    ...overrides,
  }
}

function renderPage(
  initial: FinanceSearch = {},
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nTestProvider>
  )
  return render(<UrlHarness initial={initial} />, { wrapper })
}

/** Stands in for the router: holds `/finance` search state the way `replace` navigation would. */
function UrlHarness({ initial }: { initial: FinanceSearch }) {
  const [search, setSearch] = useState(initial)
  return <DropFinancePage search={search} onSearchChange={setSearch} />
}

beforeEach(async () => {
  useDropSummaryMock.mockReset()
  useDropIncomesMock.mockReset()
  useDropPaymentsMock.mockReset()
  useDropSummaryMock.mockReturnValue({ data: makeSummary(), isLoading: false, isError: false })
  useDropPaymentsMock.mockReturnValue({ data: [], isLoading: false })
  await loadCatalog('uk')
})

describe('DropFinancePage — page frame (QA-LOW-11)', () => {
  it('scrolls and pads its content like the other /finance views', () => {
    useDropIncomesMock.mockReturnValue({
      data: { incomes: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
      isError: false,
    })
    renderPage()
    const scroller = screen.getByTestId('drop-finance-scroll')
    expect(scroller).toHaveClass('overflow-y-auto', 'px-4', 'lg:px-6', 'pt-4')
    // A message that stays in the corner gets its room at the end.
    expect(scroller).toHaveClass('pb-[calc(24px+var(--corner-room,0px))]')
    expect(scroller).toHaveStyle({ scrollbarGutter: 'stable' })
    expect(scroller).toContainElement(screen.getByTestId('drop-register-income-btn'))
  })
})

describe('DropFinancePage — page actions', () => {
  beforeEach(() => {
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
  })

  it('opens and closes the "register income" dialog', async () => {
    const user = userEvent.setup({ delay: null })
    renderPage()
    expect(screen.queryByTestId('create-dialog')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('drop-register-income-btn'))
    await user.click(screen.getByTestId('create-dialog'))
    expect(screen.queryByTestId('create-dialog')).not.toBeInTheDocument()
  })

  it('"retry" on a failed balance asks for the balance again', async () => {
    const user = userEvent.setup({ delay: null })
    const qc = new QueryClient()
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    useDropSummaryMock.mockReturnValue({ data: undefined, isLoading: false, isError: true })
    renderPage({}, qc)
    await user.click(within(screen.getByTestId('drop-balance-card')).getByRole('button'))
    expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: DROP_SUMMARY_QUERY_KEY })
  })
})

describe('DropFinancePage — incomes table model discriminator (§AC3)', () => {
  it('a declared DROP_INCOME row shows the «Приход» badge', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [makeIncome({ id: 'declared-1', model: 'declared' })],
        total: 1,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    const row = screen.getByTestId('drop-income-row-declared-1')
    expect(row).toHaveTextContent('Дохід')
    expect(row).not.toHaveTextContent('Нарахування')
  })

  it('an obligation row (company-booked IOU) shows the «Начисление» badge', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [
          makeIncome({
            id: 'obligation-1',
            model: 'obligation',
            companyName: 'GamingTec',
            amount: 800.48,
            status: 'pending',
          }),
        ],
        total: 1,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    const row = screen.getByTestId('drop-income-row-obligation-1')
    expect(row).toHaveTextContent('Нарахування')
    expect(row).not.toHaveTextContent('Дохід')
    // An accrual is booked in USDT, and the active catalog locale sets the separators.
    expect(row).toHaveTextContent('800,48 USDT')
  })

  it('BOTH models render together in the same table, each with its own badge', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [
          makeIncome({ id: 'declared-1', model: 'declared' }),
          makeIncome({ id: 'obligation-1', model: 'obligation', status: 'paid' }),
        ],
        total: 2,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByTestId('drop-income-row-declared-1')).toHaveTextContent('Дохід')
    expect(screen.getByTestId('drop-income-row-obligation-1')).toHaveTextContent('Нарахування')
  })

  it('shows «Приходов пока нет» when the feed is empty', () => {
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByText('Доходів ще немає')).toBeInTheDocument()
  })
})

// task-drop-sees-own-obligations (security-review PR #523 round 1, MED-5):
// `amount` means a DIFFERENT kind of number per model — a declared row's
// amount is the GROSS client payment; an obligation row's amount is already
// the drop's NET share. Both render under one "Сумма" column, so each row
// must label which kind of amount it is showing.
describe('DropFinancePage — amount-kind clarity (§MED-5)', () => {
  it('a declared row labels its amount «Валовый приход» (gross)', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [makeIncome({ id: 'declared-1', model: 'declared', amount: 5000 })],
        total: 1,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByTestId('drop-income-amount-kind-declared-1')).toHaveTextContent(
      'Валовий дохід',
    )
  })

  it('an obligation row labels its amount «Ваша доля» (net share), never «Валовый приход»', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [makeIncome({ id: 'obligation-1', model: 'obligation', amount: 40.02 })],
        total: 1,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    const label = screen.getByTestId('drop-income-amount-kind-obligation-1')
    expect(label).toHaveTextContent('Ваша частка')
    expect(label).not.toHaveTextContent('Валовий дохід')
  })

  it('a $5,000 gross row and a $40 share row never read as directly comparable amounts', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [
          makeIncome({ id: 'declared-1', model: 'declared', amount: 5000 }),
          makeIncome({ id: 'obligation-1', model: 'obligation', amount: 40.02 }),
        ],
        total: 2,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByTestId('drop-income-amount-kind-declared-1')).toHaveTextContent(
      'Валовий дохід',
    )
    expect(screen.getByTestId('drop-income-amount-kind-obligation-1')).toHaveTextContent(
      'Ваша частка',
    )
  })
})

// task-i18n-stage3d-pr2 (mutation gate, AC10). None of the labels below were
// asserted anywhere before this wave — table headers, section titles, status
// text, pagination, payment history, and the register-income CTA. Each
// StringLiteral mutant on them survived by construction (nothing looked at
// the text). One assertion per label, so a blanked-out or wrong translation
// fails a test instead of passing silently.
describe('DropFinancePage — labels with no prior assertion (mutation-gate coverage)', () => {
  it('table section title and column headers render', () => {
    useDropIncomesMock.mockReturnValue({
      data: { items: [makeIncome({ id: 'declared-1' })], total: 1, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByText('МОЇ ДОХОДИ')).toBeInTheDocument()
    expect(screen.getByText('Дата')).toBeInTheDocument()
    expect(screen.getByText('Компанія')).toBeInTheDocument()
    expect(screen.getByText('Сума')).toBeInTheDocument()
    expect(screen.getByText('Тип')).toBeInTheDocument()
    expect(screen.getByText('Статус')).toBeInTheDocument()
    expect(screen.getByText('Дія')).toBeInTheDocument()
  })

  it('each income status renders its own text on the status badge', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [
          makeIncome({ id: 'i-pending', status: 'pending' }),
          makeIncome({ id: 'i-validated', status: 'validated' }),
          makeIncome({ id: 'i-paid', status: 'paid' }),
          makeIncome({ id: 'i-rejected', status: 'rejected' }),
        ],
        total: 4,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByTestId('drop-income-status-i-pending')).toHaveTextContent('Очікує валідації')
    expect(screen.getByTestId('drop-income-status-i-validated')).toHaveTextContent('Валідовано')
    expect(screen.getByTestId('drop-income-status-i-paid')).toHaveTextContent('Оплачено')
    expect(screen.getByTestId('drop-income-status-i-rejected')).toHaveTextContent('Відхилено')
  })

  it('reset-filters button appears and clears an active status filter', async () => {
    const user = userEvent.setup()
    useDropIncomesMock.mockReturnValue({
      data: { items: [makeIncome({ id: 'declared-1' })], total: 1, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.queryByText('Скинути фільтри')).not.toBeInTheDocument()
    // Open the status Select and pick a concrete status — flips `hasFilters`.
    await user.click(screen.getByTestId('drop-filter-status'))
    await user.click(screen.getByRole('option', { name: 'Валідовано' }))
    const resetBtn = await screen.findByText('Скинути фільтри')
    expect(resetBtn).toBeInTheDocument()
  })

  it('«Скинути фільтри» clears both the status and the period', async () => {
    const user = userEvent.setup()
    useDropIncomesMock.mockReturnValue({
      data: { items: [makeIncome({ id: 'declared-1' })], total: 1, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage({ income: 'validated', period: 'current' })
    await user.click((await screen.findAllByText('Скинути фільтри'))[0]!)
    expect(screen.queryByText('Скинути фільтри')).not.toBeInTheDocument()
  })

  it('empty state with an active filter reads differently from the bare empty state', async () => {
    const user = userEvent.setup()
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByText('Доходів ще немає')).toBeInTheDocument()
    expect(screen.queryByText('Немає доходів за обраними фільтрами')).not.toBeInTheDocument()
    // Pick a concrete status — flips `hasFilters`, the filtered copy replaces the bare one.
    await user.click(screen.getByTestId('drop-filter-status'))
    await user.click(screen.getByRole('option', { name: 'Валідовано' }))
    expect(await screen.findByText('Немає доходів за обраними фільтрами')).toBeInTheDocument()
    expect(screen.queryByText('Доходів ще немає')).not.toBeInTheDocument()
  })

  it('pagination controls render and page forward/back when there is more than one page', async () => {
    const user = userEvent.setup()
    useDropIncomesMock.mockReturnValue({
      data: { items: [makeIncome({ id: 'declared-1' })], total: 25, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    const prevBtn = screen.getByRole('button', { name: 'Попередня' })
    const nextBtn = screen.getByRole('button', { name: 'Наступна' })
    expect(prevBtn).toBeDisabled()
    expect(nextBtn).not.toBeDisabled()
    await user.click(nextBtn)
    // Clicking «Наступна» bumps local page state — re-render still shows the
    // same mocked page-1 data (the hook is mocked), but the click itself must
    // not throw and the button must still be present afterwards.
    expect(screen.getByText('Наступна')).toBeInTheDocument()
  })

  it('pages: forward to the last one, back to the first one', async () => {
    const user = userEvent.setup()
    useDropIncomesMock.mockReturnValue({
      data: { items: [makeIncome({ id: 'declared-1' })], total: 40, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    const back = () => screen.getByRole('button', { name: 'Попередня' })
    const forward = () => screen.getByRole('button', { name: 'Наступна' })
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    await user.click(forward())
    expect(screen.getByText('2 / 2')).toBeInTheDocument()
    expect(forward()).toBeDisabled()
    expect(back()).toBeEnabled()
    await user.click(back())
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    expect(back()).toBeDisabled()
    expect(useDropIncomesMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }))
  })

  it.each([0, 1, 20])('%i incomes stand on one page: no buttons to turn it', (total) => {
    useDropIncomesMock.mockReturnValue({
      data: { items: total ? [makeIncome({ id: 'declared-1' })] : [], total, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.queryByRole('button', { name: 'Наступна' })).not.toBeInTheDocument()
  })

  it('a filter change through history (Back / Forward) starts again at page 1 (SOL2-L-1)', async () => {
    const user = userEvent.setup()
    useDropIncomesMock.mockReturnValue({
      data: { items: [makeIncome({ id: 'declared-1' })], total: 25, page: 1, limit: 20 },
      isLoading: false,
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </I18nTestProvider>
    )
    const { rerender } = render(
      <DropFinancePage search={{ income: 'paid' }} onSearchChange={vi.fn()} />,
      { wrapper },
    )
    await user.click(screen.getByRole('button', { name: 'Наступна' }))
    expect(useDropIncomesMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    // The URL changes from outside the page (browser history), not through its own select.
    rerender(<DropFinancePage search={{ income: 'pending' }} onSearchChange={vi.fn()} />)
    expect(useDropIncomesMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'pending', page: 1 }),
    )
  })

  it('both filter selects list every option with its localised text', async () => {
    const user = userEvent.setup()
    useDropIncomesMock.mockReturnValue({
      data: { items: [makeIncome({ id: 'declared-1' })], total: 1, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()

    await user.click(screen.getByTestId('drop-filter-status'))
    expect(screen.getAllByText('Усі статуси').length).toBeGreaterThan(0)
    expect(screen.getByRole('option', { name: 'Очікує валідації' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Валідовано' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Оплачено' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Відхилено' })).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(screen.getByTestId('drop-filter-period'))
    expect(screen.getAllByText('Усі періоди').length).toBeGreaterThan(0)
    expect(screen.getByRole('option', { name: 'Поточний місяць' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Минулий місяць' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Останні 3 міс.' })).toBeInTheDocument()
  })

  it('serializes period filters from local calendar dates without UTC day shifts', async () => {
    const originalTz = process.env.TZ
    process.env.TZ = 'Europe/Berlin'
    const RealDate = Date
    const fixedNow = new RealDate('2026-10-10T12:00:00.000Z')
    class FixedDate extends RealDate {
      constructor(...args: unknown[]) {
        super(0)
        return Reflect.construct(
          RealDate,
          args.length === 0 ? [fixedNow.getTime()] : args,
        ) as FixedDate
      }

      static override now() {
        return fixedNow.getTime()
      }
    }
    vi.stubGlobal('Date', FixedDate)
    try {
      const user = userEvent.setup()
      useDropIncomesMock.mockReturnValue({
        data: { items: [], total: 0, page: 1, limit: 20 },
        isLoading: false,
      })
      renderPage()

      await user.click(screen.getByTestId('drop-filter-period'))
      await user.click(screen.getByRole('option', { name: 'Поточний місяць' }))
      expect(useDropIncomesMock).toHaveBeenLastCalledWith({
        page: 1,
        limit: 20,
        from: '2026-10-01',
      })

      await user.click(screen.getByTestId('drop-filter-period'))
      await user.click(screen.getByRole('option', { name: 'Минулий місяць' }))
      expect(useDropIncomesMock).toHaveBeenLastCalledWith({
        page: 1,
        limit: 20,
        from: '2026-09-01',
        to: '2026-09-30',
      })

      await user.click(screen.getByTestId('drop-filter-period'))
      await user.click(screen.getByRole('option', { name: 'Останні 3 міс.' }))
      expect(useDropIncomesMock).toHaveBeenLastCalledWith({
        page: 1,
        limit: 20,
        from: '2026-07-10',
      })
    } finally {
      vi.unstubAllGlobals()
      if (originalTz === undefined) delete process.env.TZ
      else process.env.TZ = originalTz
    }
  })

  it('fmtUsd formats with exactly two fraction digits even for a whole number', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [makeIncome({ id: 'declared-1', amount: 800, currency: 'USD' })],
        total: 1,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    // With the `{}` mutant (no minimumFractionDigits) `Intl.NumberFormat`
    // drops the decimal part for a whole number — "$800" instead of the
    // correct "$800,00".
    expect(screen.getByTestId('drop-income-row-declared-1')).toHaveTextContent('$800,00')
    // The income row's own date uses formatDate's UTC 'short' style (same
    // fixture, createdAt: '2026-08-01') — exact string so a mutation to the
    // style key fails.
    expect(screen.getByTestId('drop-income-row-declared-1')).toHaveTextContent('01.08.2026')
  })

  it('register-income CTA renders its localised label', () => {
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByTestId('drop-register-income-btn')).toHaveTextContent('Зареєструвати дохід')
  })

  it('payments history renders its section title and each payment status text/variant', () => {
    useDropPaymentsMock.mockReturnValue({
      data: [
        { id: 'p1', createdAt: '2026-08-01T12:00:00.000Z', amount: 100, status: 'pending' },
        { id: 'p2', createdAt: '2026-08-02T12:00:00.000Z', amount: 200, status: 'confirmed' },
        { id: 'p3', createdAt: '2026-08-03T12:00:00.000Z', amount: 300, status: 'failed' },
      ],
      isLoading: false,
    })
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByText('ПЕРЕКАЗИ КОМПАНІЇ')).toBeInTheDocument()
    expect(screen.getByTestId('drop-payment-row-p1')).toHaveTextContent('Очікує')
    expect(screen.getByText('Очікує')).toHaveClass('bg-secondary')
    expect(screen.getByTestId('drop-payment-row-p2')).toHaveTextContent('Підтверджено')
    expect(screen.getByText('Підтверджено')).toHaveClass('bg-primary')
    expect(screen.getByTestId('drop-payment-row-p3')).toHaveTextContent('Не пройшов')
    expect(screen.getByText('Не пройшов')).toHaveClass('bg-destructive')
    // Payment row date uses formatDate's UTC 'short' style — exact string so a
    // mutation to the style key (silently switching formats) fails.
    expect(screen.getByTestId('drop-payment-row-p1')).toHaveTextContent('01.08.2026')
  })

  it('payments history empty state renders "Переказів ще не було"', () => {
    useDropPaymentsMock.mockReturnValue({ data: [], isLoading: false })
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage()
    expect(screen.getByText('Переказів ще не було')).toBeInTheDocument()
  })
})

/**
 * CR-809-M-6 — the DROP tables must show the BUSINESS date.
 *
 * The server now orders both feeds by `coalesce(tx_date, created_at)` and
 * windows the incomes feed's from/to on it. Rendering `createdAt` while sorting
 * and bucketing by `txDate` is the same disagreement the finding describes, one
 * layer up: the row would sit in the September page under an October date.
 *
 * Dates are asserted as exact rendered strings, matching this file's existing
 * convention (a mutation to the date style then fails). The two are
 * months apart so no timezone offset can make them collide.
 * The discriminating half of each case is the second assertion: the creation
 * date must be ABSENT, which is what a `?? ` the wrong way round would fail.
 */
describe('DropFinancePage — tables render the business date (CR-809-M-6)', () => {
  const ENTERED = '2026-08-01T12:00:00.000Z' // when the row was created → 01.08.2026
  const DATED = '2026-05-30T00:00:00.000Z' // the operator-chosen date → 30.05.2026

  it('an income with a txDate shows the txDate, not the creation date', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [makeIncome({ id: 'backdated-1', createdAt: ENTERED, txDate: DATED })],
        total: 1,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    const row = screen.getByTestId('drop-income-row-backdated-1')
    expect(row).toHaveTextContent('30.05.2026')
    expect(row).not.toHaveTextContent('01.08.2026')
  })

  it('an income with a null txDate falls back to the creation date', () => {
    useDropIncomesMock.mockReturnValue({
      data: {
        items: [makeIncome({ id: 'legacy-1', createdAt: ENTERED, txDate: null })],
        total: 1,
        page: 1,
        limit: 20,
      },
      isLoading: false,
    })
    renderPage()
    // Rows that predate #809 carry no business date; the fallback is what keeps
    // them rendering a real date instead of "Invalid Date".
    expect(screen.getByTestId('drop-income-row-legacy-1')).toHaveTextContent('01.08.2026')
  })

  it('a payment with a txDate shows the txDate, not the creation date', () => {
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
    useDropPaymentsMock.mockReturnValue({
      data: [
        { id: 'p1', createdAt: ENTERED, txDate: DATED, amount: 100, status: 'pending' as const },
      ],
      isLoading: false,
    })
    renderPage()
    const row = screen.getByTestId('drop-payment-row-p1')
    expect(row).toHaveTextContent('30.05.2026')
    expect(row).not.toHaveTextContent('01.08.2026')
  })

  it('a deep link with income and period applies both filters on load (SOL-M-4)', () => {
    useDropIncomesMock.mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20 },
      isLoading: false,
    })
    renderPage({ income: 'paid', period: 'prev' })
    const last = useDropIncomesMock.mock.lastCall?.[0] as Record<string, unknown>
    expect(last).toMatchObject({ status: 'paid', page: 1, limit: 20 })
    expect(last['from']).toEqual(expect.any(String))
    expect(last['to']).toEqual(expect.any(String))
    expect(screen.getAllByText('Скинути фільтри').length).toBeGreaterThan(0)
  })
})
