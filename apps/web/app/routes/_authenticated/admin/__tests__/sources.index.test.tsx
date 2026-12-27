/**
 * routes/_authenticated/admin/sources.index.tsx — the AI-limits banner over the source health table
 * (ADR 2026-11-03 §H.8, task 5.4c-H4).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases, skeletonOnScreen } from '@/test/route-pending'
import { ROUTE_PENDING_DELAY, ROUTE_PENDING_MINIMUM } from '@/hooks/use-route-pending'

vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    Link: ({
      children,
      to,
      params,
      ...props
    }: React.PropsWithChildren<
      { to: string; params?: Record<string, string> } & Record<string, unknown>
    >) => (
      <a href={to.replace('$sourceId', params?.sourceId ?? '')} {...props}>
        {children}
      </a>
    ),
  }
})

const apiGetMock = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => apiGetMock(...args) },
}))

import { Route } from '../sources.index'

const SourcesHealthPage = Route.options.component!

const ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'REMOTIVE_API',
  enabled: true,
  state: 'HEALTHY',
  reasonCode: null,
  lastCollectedAt: null,
  lastAttemptAt: null,
  lastSuccessAt: null,
  readiness: 'VERIFIED',
  readinessReason: null,
  consecutiveFailures: 0,
  cooldownUntil: null,
  newestItemPublishedAt: null,
  profileSummary: null,
}

function render(
  ui: ReactElement,
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return rtlRender(ui, {
    wrapper: ({ children }) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </I18nTestProvider>
    ),
  })
}

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

const serve = (sourcingNotice: 'AI_LIMITS_EXHAUSTED' | null) =>
  apiGetMock.mockResolvedValue({ data: { items: [ROW], sourcingNotice } })

describe('/admin/sources — loading', () => {
  beforeEach(async () => {
    apiGetMock.mockReset()
    await loadCatalog('uk')
  })

  it('shows no skeleton before the pending delay, then the skeleton, and neither list nor error', async () => {
    apiGetMock.mockReturnValue(new Promise(() => {}))
    render(<SourcesHealthPage />)
    await expectRoutePendingPhases()
    const rows = screen.getAllByTestId('job-source-skeleton-row')
    expect(rows).toHaveLength(4)
    // The lines of a usual row make the height, so they break where the real ones do. Nobody sees them.
    for (const row of rows) {
      expect(row).toHaveAttribute('aria-hidden', 'true')
      const lines = within(row).getByText('Без розкладу')
      // eslint-disable-next-line testing-library/no-node-access -- the box of the hidden lines has no role
      const box = lines.parentElement!
      expect(box).toHaveClass('*:invisible')
      expect(box).toHaveTextContent(
        /^Без розкладуОстання спроба: 21 день томуОстання успішна спроба: 21 день томуОстання вакансія: 21 день тому$/,
      )
    }
    expect(screen.queryByText('Джерел ще не налаштовано.')).toBeNull()
    expect(screen.queryByTestId('job-source-admin-error')).toBeNull()
    expect(screen.getByRole('status', { name: 'Завантаження' })).toBeInTheDocument()
    // The name of the section does not wait for its list.
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^Джерела вакансій$/)
  })

  it('a list opened offline is asked for at once and fails, it is not parked', async () => {
    apiGetMock.mockRejectedValue(new Error('Network Error'))
    onlineManager.setOnline(false)
    try {
      render(<SourcesHealthPage />)
      expect(await screen.findByTestId('job-source-admin-error')).toBeInTheDocument()
      // Asked for real: a parked read would leave «Повторити» without any effect.
      expect(apiGetMock).toHaveBeenCalledTimes(1)
      serve(null)
      act(() => onlineManager.setOnline(true))
      // The row of a list takes the focus back from a control that is gone.
      expect(await screen.findByTestId('job-source-health-row')).toHaveAttribute('data-list-row')
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('a slow load that fails keeps the skeleton its minimum time before the error replaces it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    try {
      let fail = (_: Error) => {}
      apiGetMock.mockReturnValue(
        new Promise((_resolve, reject) => {
          fail = reject
        }),
      )
      render(<SourcesHealthPage />)
      await tick(ROUTE_PENDING_DELAY)
      expect(skeletonOnScreen()).toBe(true)
      await act(async () => fail(new Error('boom')))
      // One tick before the minimum-duration deadline: the skeleton holds, the error stays hidden.
      await tick(ROUTE_PENDING_MINIMUM - 1)
      expect(skeletonOnScreen()).toBe(true)
      expect(screen.queryByTestId('job-source-admin-error')).toBeNull()
      // At the deadline the skeleton leaves and the error replaces it.
      await tick(1)
      expect(skeletonOnScreen()).toBe(false)
      expect(screen.getByTestId('job-source-admin-error')).toBeInTheDocument()
      expect(screen.queryByText('Джерел ще не налаштовано.')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('/admin/sources — AI-limits banner (H.8)', () => {
  beforeEach(async () => {
    apiGetMock.mockReset()
    await loadCatalog('uk')
  })

  it('shows the owner text in a live region above the health table, the table still rendered', async () => {
    serve('AI_LIMITS_EXHAUSTED')
    render(<SourcesHealthPage />)
    const banner = await screen.findByTestId('job-source-admin-ai-limits')
    expect(banner).toHaveTextContent(
      'Пошук вакансій тимчасово недоступний: ліміти AI-моделей вичерпано. Спробуйте пізніше.',
    )
    expect(screen.getByRole('status')).toContainElement(banner)
    const row = await screen.findByTestId('job-source-health-row')
    // Over the table: the banner comes first in document order.
    expect(banner.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(apiGetMock).toHaveBeenCalledWith('/job-sourcing/admin/sources/health')
  })

  it('shows no banner when the field is null', async () => {
    serve(null)
    render(<SourcesHealthPage />)
    await screen.findByTestId('job-source-health-row')
    expect(screen.queryByTestId('job-source-admin-ai-limits')).toBeNull()
  })
})

describe('/admin/sources — each row links to its own source and shows the runtime stamps', () => {
  beforeEach(async () => {
    apiGetMock.mockReset()
    await loadCatalog('uk')
  })

  it('links the row to /admin/sources/<its id>', async () => {
    apiGetMock.mockResolvedValue({ data: { items: [ROW], sourcingNotice: null } })
    render(<SourcesHealthPage />)
    const row = await screen.findByTestId('job-source-health-row')
    expect(within(row).getByRole('link')).toHaveAttribute('href', `/admin/sources/${ROW.id}`)
    expect(within(row).getByRole('link')).toHaveClass('focus-visible:ring-2')
  })

  it('shows the last attempt and the last success from the runtime stamps', async () => {
    const attempted = {
      ...ROW,
      lastAttemptAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      lastSuccessAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    }
    apiGetMock.mockResolvedValue({ data: { items: [attempted], sourcingNotice: null } })
    render(<SourcesHealthPage />)
    const row = await screen.findByTestId('job-source-health-row')
    // Distinct ages (5 and 10 minutes): each label must carry its own stamp, not the other's.
    expect(row).toHaveTextContent('Остання спроба: 5 хвилин тому')
    expect(row).toHaveTextContent('Остання успішна спроба: 10 хвилин тому')
    expect(row).not.toHaveTextContent('Остання вдала')
    expect(row).not.toHaveTextContent('Ще не запускалося')
  })

  it('says "not run yet" and hides the success line while both stamps are NULL', async () => {
    apiGetMock.mockResolvedValue({ data: { items: [ROW], sourcingNotice: null } })
    render(<SourcesHealthPage />)
    const row = await screen.findByTestId('job-source-health-row')
    expect(row).toHaveTextContent('Ще не запускалося')
    expect(row).not.toHaveTextContent('Остання спроба:')
    expect(row).not.toHaveTextContent('Остання успішна спроба:')
  })

  it('names the reason of a failing source, and shows the newest item only when there is one', async () => {
    const failing = {
      ...ROW,
      state: 'DEGRADED',
      reasonCode: 'VOLUME_DROP',
      newestItemPublishedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    }
    apiGetMock.mockResolvedValue({ data: { items: [failing], sourcingNotice: null } })
    render(<SourcesHealthPage />)
    const row = await screen.findByTestId('job-source-health-row')
    expect(row).toHaveTextContent('Падіння обсягу')
    expect(row).toHaveTextContent('Остання вакансія:')
    // The same orange as on the page of the source.
    // As high and as round as its grey placeholder, so that nothing jumps.
    expect(within(row).getByText('Погіршення')).toHaveClass(
      'text-orange-400',
      'h-[22px]',
      'rounded-full',
    )
  })

  it('omits the reason and the newest-item line for a healthy source with no items yet', async () => {
    apiGetMock.mockResolvedValue({ data: { items: [ROW], sourcingNotice: null } })
    render(<SourcesHealthPage />)
    const row = await screen.findByTestId('job-source-health-row')
    expect(row).not.toHaveTextContent('Падіння обсягу')
    expect(row).not.toHaveTextContent('Остання вакансія:')
  })
})

describe('/admin/sources — an off BLOCKED row', () => {
  beforeEach(async () => {
    apiGetMock.mockReset()
    await loadCatalog('uk')
  })

  it('lays the readiness hint under the row content, outside the control column, and names its switch', async () => {
    const blocked = {
      ...ROW,
      enabled: false,
      readiness: 'BLOCKED',
      readinessReason: 'NO_ADAPTER: no adapter wired',
    }
    apiGetMock.mockResolvedValue({ data: { items: [blocked], sourcingNotice: null } })
    render(<SourcesHealthPage />)
    const row = await screen.findByTestId('job-source-health-row')
    const controls = within(row).getByTestId('job-source-row-controls')
    const hint = within(row).getByText(/Не можна увімкнути/)

    // A full-width line of the row, so it never narrows the text column or shifts the switch.
    expect(controls).not.toContainElement(hint)
    expect(within(row).getByRole('link')).not.toContainElement(hint)
    expect(within(controls).getByRole('switch', { name: 'Remotive (11111111)' })).toHaveAttribute(
      'aria-describedby',
      hint.id,
    )
    // The short id that disambiguates the switch's name is shown in the row too.
    expect(within(row).getByRole('link')).toHaveTextContent('11111111')
  })
})

describe('/admin/sources: the rows of the new layout', () => {
  beforeEach(async () => {
    apiGetMock.mockReset()
    await loadCatalog('uk')
  })
  const list = (items: unknown[]) => ({ data: { items, sourcingNotice: null } })

  it('lets a long type break after an underscore and joins the schedule without a dot', async () => {
    const window = { timeZone: 'Europe/Kyiv', days: ['MON'], from: '09:00', to: '18:00' }
    const profileSummary = {
      intervalMinutes: 60,
      offIntervalMinutes: null,
      window,
      fixedSlotTimes: null,
      floorHours: 1,
    }
    apiGetMock.mockResolvedValue(list([{ ...ROW, profileSummary }]))
    render(<SourcesHealthPage />)
    const row = await screen.findByTestId('job-source-health-row')
    expect(row.innerHTML).toContain('REMOTIVE_<wbr>API')
    expect(row).toHaveTextContent('кожні 1 год: Пн 09:00–18:00')
    expect(screen.getByTestId('job-source-admin-list')).not.toHaveTextContent(/[—·…]/)
  })

  it('says that there is no source yet only when the server said so', async () => {
    apiGetMock.mockResolvedValue(list([]))
    render(<SourcesHealthPage />)
    expect(await screen.findByText('Джерел ще не налаштовано.')).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.queryByTestId('job-source-admin-error')).toBeNull()
  })

  it('another try keeps the failure on the screen, its button busy and focused', async () => {
    apiGetMock.mockRejectedValueOnce(new Error('boom'))
    render(<SourcesHealthPage />)
    const failure = await screen.findByTestId('job-source-admin-error')
    const retry = within(failure).getByRole('button', { name: 'Повторити' })
    apiGetMock.mockReturnValue(new Promise(() => {}))
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toHaveFocus()
    expect(failure).toBeInTheDocument()
  })

  it('loads the list again from the failure', async () => {
    apiGetMock.mockRejectedValueOnce(new Error('boom'))
    render(<SourcesHealthPage />)
    const failure = await screen.findByTestId('job-source-admin-error')
    expect(failure).toHaveTextContent('Не вдалося завантажити стан джерел')
    apiGetMock.mockResolvedValue(list([ROW]))
    fireEvent.click(within(failure).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('job-source-health-row')).toBeInTheDocument()
    expect(screen.queryByTestId('job-source-admin-error')).toBeNull()
  })

  it('keeps the rows when a refresh fails, and says that they are old', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    apiGetMock.mockResolvedValue(list([ROW]))
    render(<SourcesHealthPage />, qc)
    await screen.findByTestId('job-source-health-row')
    expect(screen.queryByTestId('stale-notice')).toBeNull()
    apiGetMock.mockRejectedValueOnce(new Error('boom'))
    await act(() => qc.refetchQueries())
    const notice = await screen.findByTestId('stale-notice')
    expect(screen.getByTestId('job-source-health-row')).toBeInTheDocument()
    expect(screen.queryByTestId('job-source-admin-error')).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).toBeNull())
  })
})
