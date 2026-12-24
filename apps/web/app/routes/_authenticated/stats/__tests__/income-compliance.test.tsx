/**
 * Income control on /stats: the figures, the status wording per receiver, the open row and the
 * section's own states. `receiverStatus` has its truth table in `stats.test.tsx`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render as rtlRender, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { IncomeComplianceOverviewDto, IncomeComplianceReceiverDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const env = vi.hoisted(() => ({ device: 'desktop' }))
const useQueryMock = vi.fn()
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: unknown) => useQueryMock(opts),
  onlineManager: {},
}))
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => env.device }))
vi.mock('../../finance/api', () => ({ financeApi: { getIncomeCompliance: vi.fn() } }))

import { financeApi } from '../../finance/api'
import { IncomeComplianceSection } from '../components/IncomeComplianceSection'

type Project = IncomeComplianceReceiverDto['missingProjects'][number]
const project = (id: string, over: Partial<Project> = {}): Project => ({
  projectId: id,
  name: `Проєкт ${id}`,
  companyName: `Компанія ${id}`,
  submitted: false,
  pendingValidation: false,
  accrued: false,
  ...over,
})
const receiver = (
  userId: string,
  over: Partial<IncomeComplianceReceiverDto> = {},
): IncomeComplianceReceiverDto => ({
  userId,
  displayName: 'Андрій Приклад',
  role: 'SENIOR',
  expected: 2,
  submitted: 0,
  pendingCount: 0,
  accruedCount: 0,
  missingProjects: [],
  ...over,
})
const overview = (
  receivers: IncomeComplianceReceiverDto[],
  totals: Partial<IncomeComplianceOverviewDto['totals']> = {},
): IncomeComplianceOverviewDto => ({
  month: '2026-11',
  totals: {
    expectedProjects: 13,
    submittedProjects: 8,
    laggingReceivers: 4,
    completeReceivers: 2,
    pendingProjects: 1,
    accruedProjects: 0,
    ...totals,
  },
  receivers,
})

const refetch = vi.fn()
const section = () => <IncomeComplianceSection />
function renderWith(state: Record<string, unknown>) {
  useQueryMock.mockReturnValue({
    data: undefined,
    isFetching: false,
    errorUpdateCount: 0,
    refetch,
    ...state,
  })
  return rtlRender(section(), { wrapper: I18nTestProvider })
}
const row = (id: string) => screen.getByTestId(`compliance-row-${id}`)

beforeEach(async () => {
  env.device = 'desktop'
  useQueryMock.mockReset()
  refetch.mockReset()
  await loadCatalog('uk')
})

describe('IncomeComplianceSection — figures', () => {
  it('counted of expected with the coverage, then the three counts; the month in the header', () => {
    renderWith({ data: overview([receiver('a')]) })
    const kpis = screen.getByTestId('compliance-kpis')
    expect(
      within(kpis)
        .getAllByRole('term')
        .map((e) => e.textContent),
    ).toEqual(['Проєкти з доходом', 'Закриті повністю', 'Відстають', 'На валідації'])
    expect(
      within(kpis)
        .getAllByRole('definition')
        .map((e) => e.textContent),
    ).toEqual(['8 з 13', 'покриття 62%', '2', 'отримувачі', '4', 'отримувачі', '1', 'проєкт'])
    expect(screen.getByText('листопад 2026 р.')).toBeInTheDocument()
  })

  // The same results the previous screen gave: 2/5, 1/3, and nothing expected counts as covered.
  it.each([
    [2, 5, '40%'],
    [1, 3, '33%'],
    [0, 0, '100%'],
  ])('coverage of %d of %d is %s', (submittedProjects, expectedProjects, coverage) => {
    renderWith({ data: overview([receiver('a')], { submittedProjects, expectedProjects }) })
    expect(screen.getByText(`${submittedProjects} з ${expectedProjects}`)).toBeInTheDocument()
    expect(screen.getByText(`покриття ${coverage}`)).toBeInTheDocument()
  })

  it.each([
    [1, 'отримувач', 'проєкт'],
    [2, 'отримувачі', 'проєкти'],
    [5, 'отримувачів', 'проєктів'],
  ])('%d: every counter names its unit', (count, people, projects) => {
    renderWith({
      data: overview([receiver('a')], {
        completeReceivers: count,
        laggingReceivers: count,
        pendingProjects: count,
      }),
    })
    expect(screen.getAllByText(people)).toHaveLength(2)
    expect(screen.getByText(projects)).toBeInTheDocument()
  })

  it.each([
    [
      'uk',
      'Рахуються проєкти кожного отримувача, де за поточний місяць є підтверджений або оплачений дохід, також у заявці на виплату.',
    ],
    [
      'en',
      'Counts each receiver’s projects with a validated or paid income this month, also one in a payout request.',
    ],
  ] as const)('says which income counts (%s)', async (locale, note) => {
    await loadCatalog(locale)
    renderWith({ data: overview([receiver('a')]) })
    expect(screen.getByText(note)).toBeVisible()
    expect(screen.queryByTestId('income-compliance-stale')).not.toBeInTheDocument()
  })

  it('asks for the overview once a minute at most', () => {
    renderWith({})
    const opts = useQueryMock.mock.calls[0]![0] as {
      queryKey: unknown[]
      staleTime: number
      queryFn: () => unknown
    }
    expect(opts.queryKey).toEqual(['income-compliance'])
    expect(opts.staleTime).toBe(60_000)
    void opts.queryFn()
    expect(financeApi.getIncomeCompliance).toHaveBeenCalledTimes(1)
  })
})

describe.each(['desktop', 'mobile'])('IncomeComplianceSection — receivers (%s)', (device) => {
  beforeEach(() => {
    env.device = device
  })

  // Word and tone together: a lagging receiver must never carry a reassuring pill.
  it.each<[string, Partial<IncomeComplianceReceiverDto>, string, string]>([
    ['complete', { expected: 3, submitted: 3 }, 'Усе отримано', 'ok'],
    ['nothing at all', {}, 'Немає доходів', 'err'],
    ['part received', { expected: 3, submitted: 1 }, 'Бракує 2', 'err'],
    ['pending covers part of the gap', { expected: 3, pendingCount: 1 }, 'Немає доходів', 'err'],
    ['one pending', { submitted: 1, pendingCount: 1 }, 'На валідації', 'warn'],
    ['two pending', { pendingCount: 2 }, '2 на валідації', 'warn'],
    ['one accrued', { submitted: 1, accruedCount: 1 }, 'Нараховано', 'neutral'],
    ['two accrued', { accruedCount: 2 }, '2 нараховано', 'neutral'],
    ['pending and accrued', { pendingCount: 1, accruedCount: 1 }, '2 у процесі', 'warn'],
  ])('%s', (_name, over, text, tone) => {
    renderWith({ data: overview([receiver('a', over)]) })
    const pill = within(row('a')).getByText(text)
    expect(pill).toHaveAttribute('data-tone', tone)
  })

  it.each([
    ['SENIOR', 'Сеньйор'],
    ['ADMIN_SENIOR', 'Адмін-сеньйор'],
    ['DROP', 'Дроп'],
  ] as const)('role %s reads «%s», beside the initials, the name and N of M', (role, label) => {
    renderWith({ data: overview([receiver('a', { role, submitted: 1 })]) })
    expect(within(row('a')).getByText(label)).toBeInTheDocument()
    expect(within(row('a')).getByText('АП')).toHaveAttribute('aria-hidden', 'true')
    expect(within(row('a')).getByText('Андрій Приклад')).toBeInTheDocument()
    expect(within(row('a')).getByText('1 з 2')).toBeInTheDocument()
  })

  it('opens the projects without a counted income, each with its reason; rows are independent', async () => {
    const missing = [
      project('1'),
      project('2', { pendingValidation: true }),
      project('3', { accrued: true }),
    ]
    renderWith({
      data: overview([
        receiver('a', { missingProjects: missing }),
        receiver('b', { displayName: 'Олена Шевчук', missingProjects: [project('4')] }),
        receiver('c', { displayName: 'Марта Демо', expected: 1, submitted: 1 }),
      ]),
    })
    // Nothing to open for a complete receiver.
    expect(within(row('c')).queryByRole('button')).not.toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: 'Показати проєкти: Андрій Приклад' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('compliance-detail-a')).not.toBeInTheDocument()

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAccessibleName('Сховати проєкти: Андрій Приклад')
    expect(screen.getByTestId('compliance-detail-a')).toHaveTextContent(
      'Проєкти без зарахованого доходу',
    )
    const reasons = ['1', '2', '3'].map((id) => {
      const status = screen.getByTestId(`compliance-project-status-${id}`)
      expect(within(row('a')).getByText(`Проєкт ${id}`)).toBeInTheDocument()
      expect(within(row('a')).getByText(`Компанія ${id}`)).toBeInTheDocument()
      return status.textContent
    })
    expect(reasons).toEqual(['Немає доходу', 'На валідації', 'Нараховано, очікує розрахунку'])
    const tones = reasons.map((r) => within(row('a')).getByText(r!).getAttribute('data-tone'))
    expect(tones).toEqual(['err', 'warn', 'neutral'])
    expect(screen.queryByTestId('compliance-detail-b')).not.toBeInTheDocument()

    await userEvent.click(screen.getByTestId('compliance-toggle-b'))
    expect(screen.getByTestId('compliance-detail-a')).toBeInTheDocument()
    expect(screen.getByTestId('compliance-detail-b')).toBeInTheDocument()
    await userEvent.click(toggle)
    expect(screen.queryByTestId('compliance-detail-a')).not.toBeInTheDocument()
    expect(screen.getByTestId('compliance-detail-b')).toBeInTheDocument()
  })
})

describe('IncomeComplianceSection — layouts', () => {
  it('desktop: a table with five columns; tablet: the list of the phone', () => {
    const { unmount } = renderWith({ data: overview([receiver('a')]) })
    expect(
      within(screen.getByRole('table', { name: 'Контроль доходів' }))
        .getAllByRole('columnheader')
        .map((e) => e.textContent),
    ).toEqual(['Отримувач', 'Роль', 'Проєкти', 'Статус'])
    unmount()
    env.device = 'tablet'
    renderWith({ data: overview([receiver('a')]) })
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('an open row stays open when the window crosses a breakpoint', async () => {
    const data = overview([receiver('a', { missingProjects: [project('1')] })])
    const { rerender } = renderWith({ data })
    await userEvent.click(screen.getByTestId('compliance-toggle-a'))
    env.device = 'mobile'
    // A new data object, so the compiled component renders again and reads the new device class.
    useQueryMock.mockReturnValue({ data: { ...data }, errorUpdateCount: 0 })
    rerender(section())
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getByTestId('compliance-detail-a')).toBeInTheDocument()
  })
})

describe('IncomeComplianceSection — states', () => {
  it('loading: the labels and bars, no figures, no month', () => {
    renderWith({ isFetching: true })
    expect(screen.getByText('Проєкти з доходом')).toBeInTheDocument()
    // Nothing but the labels: no figure, no unit without its number.
    expect(screen.getByTestId('compliance-kpis').textContent.replace(/\s/g, '')).toBe(
      'ПроєктиздоходомЗакритіповністюВідстаютьНавалідації',
    )
    expect(screen.getByTestId('compliance-skeleton')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('compliance-skeleton')).not.toBeEmptyDOMElement()
    expect(screen.queryByTestId('income-compliance-error')).not.toBeInTheDocument()
  })

  it('no receivers: one sentence with the month', () => {
    renderWith({ data: overview([]) })
    expect(screen.getByTestId('compliance-empty').textContent).toBe(
      'Немає активних проєктів-отримувачів доходу за листопад 2026 р.',
    )
    expect(screen.queryByTestId('compliance-kpis')).not.toBeInTheDocument()
  })

  it('error: an alert in the section with a retry', async () => {
    renderWith({ errorUpdateCount: 1 })
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося завантажити контроль доходів.')
    expect(screen.queryByTestId('compliance-kpis')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('a running retry keeps the alert, the label and the button', async () => {
    renderWith({ errorUpdateCount: 1, isFetching: true })
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(retry)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('a failed refresh keeps the figures and says so, in the place of the note', async () => {
    const data = overview([receiver('a')])
    const { rerender } = renderWith({ data, errorUpdateCount: 1, isRefetchError: true })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(row('a')).toBeInTheDocument()
    const stale = screen.getByTestId('income-compliance-stale')
    expect(stale).toHaveTextContent('Не оновлено')
    // The note still holds its lines, so the figures do not move.
    expect(screen.getByText(/^Рахуються проєкти/)).toHaveClass('invisible')
    await userEvent.click(within(stale).getByTestId('income-compliance-stale-retry'))
    expect(refetch).toHaveBeenCalledTimes(1)

    useQueryMock.mockReturnValue({ data: { ...data }, errorUpdateCount: 1, isRefetchError: false })
    rerender(section())
    expect(screen.queryByTestId('income-compliance-stale')).not.toBeInTheDocument()
    expect(screen.getByText(/^Рахуються проєкти/)).not.toHaveClass('invisible')
  })

  it('the retry of a failed refresh ignores presses while it runs', async () => {
    renderWith({ data: overview([receiver('a')]), isRefetchError: true, isFetching: true })
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(retry)
    expect(refetch).not.toHaveBeenCalled()
  })
})
