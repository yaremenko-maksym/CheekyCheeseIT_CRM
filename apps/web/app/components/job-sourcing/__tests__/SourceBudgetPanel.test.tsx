import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobSourceDto, JobSourceListDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

import { SourceBudgetPanel, formatResetAt } from '../SourceBudgetPanel'

/**
 * task-vacancy-matching AC7 — "the remaining budget is visible in the interface".
 *
 * The defect these tests exist to prevent is not a missing number but a
 * MISLEADING silence: when an allowance runs out the collector refuses to fetch,
 * and from the outside that looks exactly like a quiet day. So the panel must
 * say the remainder BEFORE it runs out, and say WHEN it returns after it does —
 * the same shape ResumeStatusPanel uses for the model's daily quota.
 */

let mockSources: JobSourceListDto = { items: [] }
let mockState = { isLoading: false, isError: false }

vi.mock('@/hooks/use-job-sourcing', () => ({
  useJobSources: (enabled: boolean) => ({
    data: enabled ? mockSources : undefined,
    isLoading: mockState.isLoading,
    isError: mockState.isError,
  }),
  // The switch itself is covered in SourceSwitch.test.tsx; here it is an idle mutation.
  useSetJobSourceEnabled: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    variables: undefined,
  }),
}))

const source = (over: Partial<JobSourceDto> = {}): JobSourceDto => ({
  id: '55555555-5555-4555-8555-555555555555',
  type: 'DOU_RSS',
  enabled: true,
  triggerMode: 'SCHEDULED',
  lastCollectedAt: '2026-08-12T05:00:00.000Z',
  disabledReason: null,
  budget: {
    state: 'UNLIMITED',
    limit: null,
    window: null,
    used: 0,
    remaining: null,
    resetsAt: null,
  },
  // A meter without a limit draws no quota bar, so the budget row is the only statement of the
  // quota (Task 7.5b: a source with a bar hides that row unless its budget is broken or spent).
  meter: {
    unit: 'REQUEST',
    window: 'MONTH',
    limit: null,
    used: 0,
    reserved: 0,
    uncertain: 0,
    resetsAt: null,
  },
  ...over,
})

function renderPanel(canView = true) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={queryClient}>
        <SourceBudgetPanel canView={canView} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

describe('SourceBudgetPanel (AC7)', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    mockSources = { items: [source()] }
    mockState = { isLoading: false, isError: false }
  })

  it('renders nothing for a viewer who may not see budgets', () => {
    renderPanel(false)
    expect(screen.queryByTestId('job-source-budgets')).toBeNull()
  })

  it('shows the remaining allowance and the limit it counts against', async () => {
    mockSources = {
      items: [
        source({
          budget: {
            state: 'ACTIVE',
            limit: 200,
            window: 'MONTH',
            used: 153,
            remaining: 47,
            resetsAt: '2026-09-01T00:00:00.000Z',
          },
        }),
      ],
    }
    renderPanel()

    expect(await screen.findByTestId('job-source-budget-remaining')).toHaveTextContent(
      'Ліміт джерела на місяць: залишилось 47 з 200',
    )
  })

  it('names the reset moment, not just the fact that it is spent', async () => {
    // "Limit reached" on its own gives an operator nothing to plan around.
    mockSources = {
      items: [
        source({
          budget: {
            state: 'EXHAUSTED',
            limit: 200,
            window: 'MONTH',
            used: 200,
            remaining: 0,
            resetsAt: '2026-09-01T00:00:00.000Z',
          },
        }),
      ],
    }
    renderPanel()

    const remaining = await screen.findByTestId('job-source-budget-remaining')
    expect(remaining).toHaveTextContent(/^Ліміт джерела на (місяць|добу) вичерпано/)
    expect(remaining).toHaveTextContent('оновиться')
  })

  it('says a source has no limit rather than showing a blank remainder', async () => {
    renderPanel()
    expect(await screen.findByTestId('job-source-budget-unlimited')).toHaveTextContent(
      'Без ліміту запитів',
    )
  })

  it('names how each source may be triggered', async () => {
    mockSources = {
      items: [
        source({
          triggerMode: 'MANUAL',
          budget: {
            state: 'ACTIVE',
            limit: 200,
            window: 'MONTH',
            used: 0,
            remaining: 200,
            resetsAt: '2026-09-01T00:00:00.000Z',
          },
        }),
      ],
    }
    renderPanel()

    expect(await screen.findByTestId('job-source-trigger')).toHaveTextContent(
      'Збір запускається кнопкою',
    )
  })

  /**
   * Code review MED-4 — a broken limiter must LOOK broken.
   *
   * The panel used to infer "unlimited" from `limit === null || window === null`,
   * so a source whose cap the collector cannot use — and which therefore refuses
   * every request — was shown as "no request limit". That is the restriction
   * presenting as WEAKER than it is, which is the one direction this codebase
   * treats as never acceptable.
   */
  it('shows a misconfigured limit as broken, NOT as "no limit"', async () => {
    mockSources = {
      items: [
        source({
          budget: {
            state: 'MISCONFIGURED',
            limit: 0,
            window: null,
            used: 0,
            remaining: 0,
            resetsAt: null,
          },
        }),
      ],
    }
    renderPanel()

    expect(await screen.findByTestId('job-source-budget-broken')).toHaveTextContent(
      'Ліміт джерела налаштовано неправильно, збір зупинено. Перевірте налаштування джерела.',
    )
    // The exact confusion this fixes: it must NOT read as an unrestricted source.
    expect(screen.queryByTestId('job-source-budget-unlimited')).toBeNull()
  })

  it('still names the source and its trigger while it is broken', async () => {
    mockSources = {
      items: [
        source({
          triggerMode: 'MANUAL',
          budget: {
            state: 'MISCONFIGURED',
            limit: 0,
            window: 'MONTH',
            used: 0,
            remaining: 0,
            resetsAt: null,
          },
        }),
      ],
    }
    renderPanel()

    expect(await screen.findByTestId('job-source-trigger')).toHaveTextContent(
      'Збір запускається кнопкою',
    )
    expect(screen.getByTestId('job-source-budget-broken')).toBeInTheDocument()
  })

  /**
   * The rendering branches, asserted one by one.
   *
   * Raised by the mutation gate: every label, every `&&` and every fallback in
   * this component could be flipped or blanked with the suite still green — a
   * panel whose whole job is to say WHICH state a budget is in was asserting
   * almost none of the states it can render.
   */
  describe('each label and branch renders its own text', () => {
    const withBudget = (
      over: Partial<JobSourceDto['budget']>,
      triggerMode?: JobSourceDto['triggerMode'],
    ) => {
      mockSources = {
        items: [
          source({
            ...(triggerMode ? { triggerMode } : {}),
            budget: {
              state: 'ACTIVE',
              limit: 200,
              window: 'MONTH',
              used: 10,
              remaining: 190,
              resetsAt: '2026-09-01T00:00:00.000Z',
              ...over,
            },
          }),
        ],
      }
    }

    it('names a DAY window differently from a MONTH one', async () => {
      withBudget({ window: 'DAY', limit: 250, used: 3, remaining: 247 })
      renderPanel()
      expect(await screen.findByTestId('job-source-budget-remaining')).toHaveTextContent(
        'Ліміт джерела на добу: залишилось 247 з 250',
      )
    })

    it('names each trigger mode', async () => {
      for (const [mode, label] of [
        ['SCHEDULED', 'Збір запускається за розкладом'],
        ['MANUAL', 'Збір запускається кнопкою'],
        ['BOTH', 'Збір запускається за розкладом і кнопкою'],
      ] as const) {
        withBudget({}, mode)
        const { unmount } = renderPanel()
        expect(await screen.findByTestId('job-source-trigger')).toHaveTextContent(label)
        unmount()
      }
    })

    it('announces the spend to screen readers only while there is some', async () => {
      withBudget({ used: 47, remaining: 153 })
      renderPanel()
      expect(await screen.findByTestId('job-source-budget-remaining')).toHaveTextContent(
        'використано 47',
      )
    })

    it('says nothing about spend on an untouched budget', async () => {
      withBudget({ used: 0, remaining: 200 })
      renderPanel()
      expect(await screen.findByTestId('job-source-budget-remaining')).not.toHaveTextContent(
        'використано',
      )
    })

    it('omits the reset clause when there is no reset instant', async () => {
      withBudget({ resetsAt: null })
      renderPanel()
      expect(await screen.findByTestId('job-source-budget-remaining')).not.toHaveTextContent(
        'оновиться',
      )
    })

    it('shows a loading line instead of an empty list while fetching', async () => {
      mockState = { isLoading: true, isError: false }
      renderPanel()
      expect(await screen.findByTestId('job-source-budgets')).toHaveTextContent(
        'Завантажуємо джерела',
      )
      expect(screen.queryByTestId('job-source-budget-row')).toBeNull()
    })

    it('does not show the error line while still loading', async () => {
      mockState = { isLoading: true, isError: true }
      renderPanel()
      await screen.findByTestId('job-source-budgets')
      expect(screen.queryByTestId('job-source-budgets-error')).toBeNull()
    })

    it('marks an exhausted budget urgently and a healthy one quietly', async () => {
      // The colour is the signal an operator scans for, so it is asserted like
      // any other output: destructive when spent, muted while there is room.
      withBudget({ used: 200, remaining: 0 })
      mockSources.items[0]!.budget.state = 'EXHAUSTED'
      const { unmount } = renderPanel()
      expect(await screen.findByTestId('job-source-budget-remaining')).toHaveClass(
        'text-destructive',
      )
      unmount()

      withBudget({ used: 10, remaining: 190 })
      renderPanel()
      const healthy = await screen.findByTestId('job-source-budget-remaining')
      expect(healthy).toHaveClass('text-muted-foreground')
      expect(healthy).not.toHaveClass('text-destructive')
    })

    it('does not claim "не налаштовано" while sources are listed', async () => {
      withBudget({})
      renderPanel()
      await screen.findByTestId('job-source-budget-row')
      expect(screen.getByTestId('job-source-budgets')).not.toHaveTextContent(
        'Джерела не налаштовано',
      )
    })

    it('survives a response that carries no items array at all', async () => {
      // `data` is undefined for a viewer whose query never ran; the optional
      // chaining is what keeps that from throwing mid-render.
      mockSources = undefined as unknown as JobSourceListDto
      renderPanel()
      expect(await screen.findByTestId('job-source-budgets')).toHaveTextContent(
        'Джерела не налаштовано',
      )
    })
  })

  describe('formatResetAt', () => {
    it('renders a human date for a real instant', () => {
      expect(formatResetAt('2026-09-01T00:00:00.000Z', 'uk')).toContain('вересня')
    })

    it('follows the locale it is given', () => {
      expect(formatResetAt('2026-09-01T00:00:00.000Z', 'en')).toContain('September')
    })

    it('returns an empty string for null or an unparseable value', () => {
      expect(formatResetAt(null, 'uk')).toBe('')
      expect(formatResetAt('not-a-date', 'uk')).toBe('')
    })
  })

  it('reports a failure to load instead of showing an empty list', async () => {
    mockState = { isLoading: false, isError: true }
    renderPanel()

    expect(await screen.findByTestId('job-source-budgets-error')).toHaveTextContent(
      'Не вдалося завантажити стан джерел.',
    )
    expect(screen.queryByTestId('job-source-budget-row')).toBeNull()
  })

  it('says so when no sources are configured', async () => {
    mockSources = { items: [] }
    renderPanel()

    expect(await screen.findByTestId('job-source-budgets')).toHaveTextContent(
      'Джерела не налаштовано',
    )
  })
  describe('copy, uk and en', () => {
    it('heads the panel and explains the shared limit in Ukrainian', async () => {
      renderPanel()
      expect(await screen.findByRole('heading', { name: 'Бюджет джерел' })).toBeInTheDocument()
      expect(screen.getByTestId('job-source-budgets')).toHaveTextContent(
        'Збір зупиняється, коли запити джерела вичерпано, а ручний запуск витрачає той самий ліміт.',
      )
    })

    it('reads the whole budget line in English', async () => {
      await loadCatalog('en')
      mockSources = {
        items: [
          source({
            triggerMode: 'BOTH',
            budget: {
              state: 'ACTIVE',
              limit: 200,
              window: 'MONTH',
              used: 47,
              remaining: 153,
              resetsAt: '2026-09-01T00:00:00.000Z',
            },
          }),
        ],
      }
      renderPanel()
      const trigger = await screen.findByTestId('job-source-trigger')
      expect(trigger).toHaveTextContent('Collection runs on a schedule and when started by hand')
      const remaining = screen.getByTestId('job-source-budget-remaining')
      const text = remaining.textContent ?? ''
      expect(text.startsWith("This month's source limit: 153 of 200 left, resets ")).toBe(true)
      expect(text).toContain('September')
      expect(text.endsWith(' (47 used)')).toBe(true)
      expect(screen.getByRole('heading', { name: 'Source budget' })).toBeInTheDocument()
    })

    it('reads the exhausted, unlimited and broken lines in English', async () => {
      await loadCatalog('en')
      const budget = (state: 'EXHAUSTED' | 'UNLIMITED' | 'MISCONFIGURED') =>
        source({
          budget: {
            state,
            limit: state === 'UNLIMITED' ? null : 200,
            window: state === 'UNLIMITED' ? null : 'DAY',
            used: 0,
            remaining: null,
            resetsAt: null,
          },
        })
      mockSources = { items: [budget('EXHAUSTED')] }
      const first = renderPanel()
      expect((await screen.findByTestId('job-source-budget-remaining')).textContent).toBe(
        "Today's source limit is used up",
      )
      first.unmount()
      mockSources = { items: [budget('UNLIMITED')] }
      const second = renderPanel()
      expect(await screen.findByTestId('job-source-budget-unlimited')).toHaveTextContent(
        'No request limit',
      )
      second.unmount()
      mockSources = { items: [budget('MISCONFIGURED')] }
      renderPanel()
      expect(await screen.findByTestId('job-source-budget-broken')).toHaveTextContent(
        'The source limit is set up wrong, so collection is stopped. Check the source settings.',
      )
    })

    it('reads the loading, error and empty lines in English', async () => {
      await loadCatalog('en')
      mockState = { isLoading: true, isError: false }
      const loading = renderPanel()
      expect(await screen.findByTestId('job-source-budgets')).toHaveTextContent(
        'Loading the sources',
      )
      loading.unmount()
      mockState = { isLoading: false, isError: true }
      const failed = renderPanel()
      expect(await screen.findByTestId('job-source-budgets-error')).toHaveTextContent(
        'Could not load source health.',
      )
      failed.unmount()
      mockState = { isLoading: false, isError: false }
      mockSources = { items: [] }
      renderPanel()
      expect(await screen.findByTestId('job-source-budgets')).toHaveTextContent(
        'No sources are configured.',
      )
    })
  })
})
