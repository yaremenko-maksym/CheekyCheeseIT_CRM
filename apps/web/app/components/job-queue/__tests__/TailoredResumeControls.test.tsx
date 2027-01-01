/** Tailored resume plan Task 13 — the per-senior controls of «Сеньйори зі збігом» (spec §4). */
import { StrictMode, useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { RESUME_LIMITS, type TailoredResumeDetailDto, type TailoredResumeRowDto } from '@crm/shared'
import type { QueueScopeSignature } from '@/hooks/use-job-queue'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { api } from '@/lib/axios'
import { QUEUE_WRITE_KEY } from '@/hooks/queue-write-key'
import { useJobQueueSeniors } from '@/hooks/use-job-queue'
import { MatchedSeniors } from '../MatchedSeniors'
import { TailoredResumeControls } from '../TailoredResumeControls'
import { useOpenForDetail, useTailoredRows } from '../useTailoredResumes'
import { cardFixture, idleContinuation, OPP, senior } from './card-fixtures'

// No router in this file: the guard has its own test, here only what the dialog does with it.
const leave = vi.hoisted(() => ({
  dirty: false,
  blocker: { status: 'idle' } as { status: string; proceed?: () => void; reset?: () => void },
}))
vi.mock('@/hooks/use-leave-guard', () => ({
  useLeaveGuard: (dirty: boolean) => {
    leave.dirty = dirty
    return leave.blocker
  },
}))
beforeEach(() => {
  leave.dirty = false
  leave.blocker = { status: 'idle' }
})
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    getUri: (config: { url: string; params?: Record<string, string> }) =>
      `/api${config.url}${config.params?.teamId ? `?teamId=${config.params.teamId}` : ''}`,
  },
}))
vi.mock('@/hooks/use-job-queue', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-job-queue')>()),
  useJobQueueSeniors: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const get = vi.mocked(api.get)
const post = vi.mocked(api.post)
const put = vi.mocked(api.put)

const HR = { actorId: 'actor', role: 'HR' as const, teamId: null }
const TEAM = '99999999-9999-4999-8999-999999999999'
const HR_TEAM = { ...HR, teamId: TEAM }
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const RENDER_OLD = 'bbbbbbbb-0000-4000-8000-000000000001'
const RENDER_NEW = 'bbbbbbbb-0000-4000-8000-000000000002'
const RENDER_OTHER = 'bbbbbbbb-0000-4000-8000-000000000003'
const RUN = 'cccccccc-0000-4000-8000-000000000001'

function row(over: Partial<TailoredResumeRowDto> = {}): TailoredResumeRowDto {
  return {
    seniorId: S1,
    eligibility: 'READY',
    runStatus: null,
    runStage: null,
    runErrorCode: null,
    published: false,
    pdfStatus: 'IDLE',
    pdfRenderId: null,
    baseChanged: false,
    ...over,
  }
}

const PUBLISHED = {
  runStatus: 'SUCCEEDED',
  published: true,
  pdfStatus: 'READY',
  pdfRenderId: RENDER_OLD,
} as const

function detail(over: Partial<TailoredResumeDetailDto> = {}): TailoredResumeDetailDto {
  return {
    ...row(PUBLISHED),
    coverLetter: 'Dear team, I build React apps.',
    editable: {
      summary: 'Frontend engineer.',
      skills: ['React', 'TypeScript'],
      experience: [
        {
          company: 'Acme',
          role: 'Engineer',
          period: '2020–2024',
          bullets: ['Built the UI', 'Shipped the API'],
        },
        { company: 'Beta', role: 'Lead', period: '2024–2026', bullets: ['Ran the team'] },
      ],
    },
    summary: null,
    generatedAt: '2026-11-20T10:00:00.000Z',
    editedAt: null,
    ...over,
  }
}

const notFound = () => Promise.reject({ isAxiosError: true, response: { status: 404, data: {} } })
const ok = (data: unknown) => Promise.resolve({ data })

type DetailAnswer =
  TailoredResumeDetailDto | 'missing' | { after: number; value: TailoredResumeDetailDto }

/**
 * Answers GETs by path: the detail route answers each queued value in turn, then repeats the last.
 * `'missing'` answers 404; `{ after, value }` answers `value` only after `after` ms (a slow fetch).
 */
function routeGets({
  rows = [row()],
  details = [] as DetailAnswer[],
}: { rows?: TailoredResumeRowDto[] | 'missing'; details?: DetailAnswer[] } = {}) {
  const queue = [...details]
  get.mockImplementation((url: string) => {
    if (url.endsWith(`/seniors/${S1}/tailored`)) {
      const next = queue.length > 1 ? queue.shift() : queue[0]
      if (next === undefined || next === 'missing') return notFound()
      if ('after' in next)
        return new Promise((resolve) => setTimeout(() => resolve({ data: next.value }), next.after))
      return ok(next)
    }
    // the batch accepts its 404 (`validateStatus`), so it resolves as the network would
    if (url.endsWith(`/${OPP}/tailored`))
      return rows === 'missing' ? Promise.resolve({ status: 404, data: {} }) : ok(rows)
    return Promise.reject(new Error(`unexpected GET ${url}`))
  })
}

const detailCalls = () => get.mock.calls.filter(([url]) => String(url).endsWith(`/${S1}/tailored`))
const batchCalls = () => get.mock.calls.filter(([url]) => String(url).endsWith(`/${OPP}/tailored`))

function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={client}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
}

function renderControls(r: TailoredResumeRowDto = row(), scope: QueueScopeSignature = HR) {
  return render(
    <TailoredResumeControls scope={scope} opportunityId={OPP} seniorId={S1} row={r} />,
    { wrapper: Wrapper },
  )
}

let anchorClicks: string[]
let anchorDownloads: (string | null)[]
// jsdom has no scrollIntoView: a refused Save calls it, so every test records it here
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  get.mockReset()
  post.mockReset()
  put.mockReset()
  vi.mocked(toast.success).mockClear()
  vi.mocked(toast.error).mockClear()
  scrollIntoView.mockClear()
  vi.mocked(useJobQueueSeniors).mockReturnValue(idleContinuation() as never)
  anchorClicks = []
  anchorDownloads = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    anchorClicks.push(this.getAttribute('href') ?? '')
    anchorDownloads.push(this.getAttribute('download'))
  })
  await loadCatalog('uk')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
/** A button that waits for the per-senior GET before it can be pressed. */
async function enabled(name: string) {
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button).toBeEnabled())
  return button
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('useTailoredRows', () => {
  it('200 seniors → two batch requests of 100, no batch refetch on an interval', async () => {
    const ids = Array.from(
      { length: 200 },
      (_, i) => `aaaaaaaa-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    )
    get.mockImplementation(() => ok([]))
    renderHook(() => useTailoredRows(HR_TEAM, OPP, ids), { wrapper: Wrapper })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    const sent = get.mock.calls.map(([url, config]) => ({
      url,
      params: (config as { params: Record<string, string> }).params,
    }))
    expect(sent[0]!.url).toBe(`/job-queue/${OPP}/tailored`)
    expect(sent.map((s) => s.params.teamId)).toEqual([TEAM, TEAM])
    expect(sent.map((s) => s.params.seniorIds!.split(',').length)).toEqual([100, 100])
    expect(sent[0]!.params.seniorIds!.split(',')[0]).toBe(ids[0])
    expect(sent[1]!.params.seniorIds!.split(',')[0]).toBe(ids[100])
    await tick(60_000)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('content mounted anew at once keeps its rows; a card opened later asks again', async () => {
    get.mockImplementation(() => ok([]))
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const mount = () => renderHook(() => useTailoredRows(HR, OPP, [S1]), { wrapper })
    const first = mount()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    await tick(0)
    first.unmount()
    const second = mount()
    await tick(5000)
    expect(get).toHaveBeenCalledTimes(1)
    second.unmount()
    await tick(1000)
    mount()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  })

  it('no seniors → no request (the API refuses an empty list)', async () => {
    renderHook(() => useTailoredRows(HR, OPP, []), { wrapper: Wrapper })
    await tick(1000)
    expect(get).not.toHaveBeenCalled()
  })

  it('maps every answered row by senior id', async () => {
    get.mockImplementation(() => ok([row({ eligibility: 'NON_ENGLISH' })]))
    const { result } = renderHook(() => useTailoredRows(HR, OPP, [S1]), { wrapper: Wrapper })
    await waitFor(() => expect(result.current.get(S1)?.eligibility).toBe('NON_ENGLISH'))
    expect(get.mock.calls[0]![1]).toEqual({
      params: { seniorIds: S1 },
      validateStatus: expect.any(Function),
    })
  })
})

describe('useOpenForDetail', () => {
  it('a row pending again later in the same card open sends no second open', async () => {
    post.mockImplementation(() =>
      ok({ opportunityId: OPP, detailEnqueued: 1, detailPending: true }),
    )
    const { rerender } = renderHook(({ pending }) => useOpenForDetail(OPP, pending), {
      wrapper: Wrapper,
      initialProps: { pending: true },
    })
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    rerender({ pending: false })
    rerender({ pending: true })
    await tick(1000)
    expect(post).toHaveBeenCalledTimes(1)
  })
})

describe('MatchedSeniors wiring', () => {
  const sentinel = vi.fn(() => Promise.resolve(1))
  /** A query outside the feature: a tailored write must not refetch it. */
  function Sentinel() {
    useQuery({ queryKey: ['sentinel'], queryFn: sentinel })
    return null
  }
  function renderCard() {
    sentinel.mockClear()
    return render(
      <StrictMode>
        <MatchedSeniors
          scope={HR}
          card={cardFixture({
            seniors: { items: [senior()], totalCount: 1, nextCursor: null },
          })}
          onAccessLost={vi.fn()}
        />
        <Sentinel />
      </StrictMode>,
      { wrapper: Wrapper },
    )
  }

  it('batch GET 404 → no controls, no error text, no refetch (flag off)', async () => {
    routeGets({ rows: 'missing' })
    const { container } = renderCard()
    await waitFor(() => expect(batchCalls()).toHaveLength(1))
    await tick(60_000)
    expect(batchCalls()).toHaveLength(1)
    expect(screen.queryByTestId(`tailored-${S1}`)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(container.textContent).not.toMatch(/помилк|CV|резюме/i)
  })

  it('a READY row shows its controls in the senior block (one batch request per card)', async () => {
    routeGets()
    renderCard()
    const button = await screen.findByRole('button', { name: 'Згенерувати резюме і лист' })
    expect(button).toBeEnabled()
    expect(screen.getByTestId(`tailored-${S1}`)).toContainElement(button)
    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0]![1]).toEqual({
      params: { seniorIds: S1 },
      validateStatus: expect.any(Function),
    })
  })

  it('a generate refetches the card’s batch rows, and no query outside the feature', async () => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({ details: [detail(row({ runStatus: 'QUEUED' }))] })
    renderCard()
    await waitFor(() => expect(sentinel).toHaveBeenCalledTimes(1))
    await user().click(await screen.findByRole('button', { name: 'Згенерувати резюме і лист' }))
    await waitFor(() => expect(batchCalls()).toHaveLength(2))
    await tick(1000)
    expect(sentinel).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no answer: it may have started, so the rows are read again', undefined, 2],
    ['a refusal: nothing changed, so they are not', { status: 422, data: {} }, 1],
  ])('a generate with %s', async (_, response, reads) => {
    post.mockImplementation(() => Promise.reject({ isAxiosError: true, response }))
    routeGets()
    renderCard()
    await user().click(await screen.findByRole('button', { name: 'Згенерувати резюме і лист' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await tick(1000)
    expect(batchCalls()).toHaveLength(reads)
  })

  it.each([
    ['no answer: the rows are read again', undefined, 2],
    ['a refusal: they are not', { status: 422, data: {} }, 1],
  ])('a save with %s', async (_, response, reads) => {
    put.mockImplementation(() => Promise.reject({ isAxiosError: true, response }))
    routeGets({ rows: [row(PUBLISHED)], details: [detail()] })
    renderCard()
    const u = user()
    await u.click(await enabled('Редагувати'))
    await u.click(await screen.findByRole('button', { name: 'Зберегти' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await tick(1000)
    expect(batchCalls()).toHaveLength(reads)
  })

  it('a POST on its way for one vacancy does not hold the next one', async () => {
    const NEXT = 'bbbbbbbb-0000-4000-8000-0000000000ff'
    const cardOf = (opportunityId: string) => (
      <MatchedSeniors
        scope={HR}
        card={cardFixture({
          opportunityId,
          seniors: { items: [senior()], totalCount: 1, nextCursor: null },
        })}
        onAccessLost={vi.fn()}
      />
    )
    get.mockImplementation((url: string) =>
      url.endsWith(`/seniors/${S1}/tailored`) ? notFound() : ok([row()]),
    )
    post.mockImplementation(() => new Promise(() => {}))
    const generate = () => screen.findByRole('button', { name: 'Згенерувати резюме і лист' })
    // Seen before, so its rows are there at once and the controls are never away in between.
    const { rerender } = render(cardOf(NEXT), { wrapper: Wrapper })
    await generate()
    rerender(cardOf(OPP))
    await user().click(await generate())
    await waitFor(async () => expect(await generate()).toHaveAttribute('aria-disabled', 'true'))
    // Drawn as busy: a second press is refused by the pending state itself.
    await user().click(await generate())
    expect(post).toHaveBeenCalledTimes(1)

    rerender(cardOf(NEXT))
    await waitFor(async () => expect(await generate()).not.toHaveAttribute('aria-disabled'))
    await user().click(await generate())
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringContaining(OPP),
      expect.stringContaining(NEXT),
    ])
  })

  it('a POSTING_PENDING row → one open call per card open; no pending row → none', async () => {
    post.mockImplementation(() =>
      ok({ opportunityId: OPP, detailEnqueued: 1, detailPending: true }),
    )
    routeGets({ rows: [row({ eligibility: 'POSTING_PENDING' })] })
    const first = renderCard()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post).toHaveBeenCalledWith(`/job-sourcing/opportunities/${OPP}/open`)
    first.rerender(
      <StrictMode>
        <MatchedSeniors
          scope={HR}
          card={cardFixture({ seniors: { items: [senior()], totalCount: 1, nextCursor: null } })}
          onAccessLost={vi.fn()}
        />
      </StrictMode>,
    )
    await tick(30_000)
    expect(post).toHaveBeenCalledTimes(1)
    first.unmount()

    renderCard()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    cleanup()

    post.mockClear()
    routeGets({ rows: [row()] })
    renderCard()
    await screen.findByRole('button', { name: 'Згенерувати резюме і лист' })
    await tick(1000)
    expect(post).not.toHaveBeenCalled()
  })
})

describe('TailoredResumeControls', () => {
  it('READY row shows the generate button', () => {
    routeGets()
    renderControls()
    const button = screen.getByRole('button', { name: 'Згенерувати резюме і лист' })
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByRole('button', { name: 'Редагувати' })).toBeNull()
    expect(screen.queryByTestId(`tailored-error-${S1}`)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a failed run without an error code shows no error line', () => {
    routeGets()
    renderControls(row({ runStatus: 'FAILED' }))
    expect(screen.queryByTestId(`tailored-error-${S1}`)).toBeNull()
  })

  it('POSTING_PENDING row shows a disabled button with the reason', () => {
    routeGets()
    renderControls(row({ eligibility: 'POSTING_PENDING' }))
    expect(screen.getByRole('button', { name: 'Згенерувати резюме і лист' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Згенерувати резюме і лист' }))
    expect(post).not.toHaveBeenCalled()
    expect(screen.getByTestId(`tailored-reason-${S1}`)).toHaveTextContent(
      'Опис вакансії ще завантажується',
    )
  })

  it.each([
    ['unpublished', row({ eligibility: 'NON_ENGLISH' }), 'Згенерувати резюме і лист'],
    ['published', row({ ...PUBLISHED, eligibility: 'NON_ENGLISH' }), 'Перегенерувати'],
  ] as const)('the %s disabled button is described by its reason', async (_, r, name) => {
    routeGets({ details: [detail({ eligibility: 'NON_ENGLISH' })] })
    renderControls(r)
    expect(await screen.findByRole('button', { name })).toHaveAccessibleDescription(
      'Базове резюме не англійською мовою',
    )
  })

  it('an eligible generate button has no description', () => {
    routeGets()
    renderControls()
    expect(screen.getByRole('button', { name: 'Згенерувати резюме і лист' })).not.toHaveAttribute(
      'aria-describedby',
    )
  })

  it.each([
    ['NO_VERIFIED_RESUME', 'Немає перевіреного базового резюме'],
    ['NON_ENGLISH', 'Базове резюме не англійською мовою'],
    ['NON_LATIN_NAME', 'Ім’я в резюме не латиницею'],
    ['POSTING_PENDING', 'Опис вакансії ще завантажується'],
  ] as const)('eligibility %s reads «%s»', (eligibility, text) => {
    routeGets()
    renderControls(row({ eligibility }))
    expect(screen.getByTestId(`tailored-reason-${S1}`)).toHaveTextContent(text)
  })

  it('RUNNING row shows the stage text and no button', async () => {
    const running = row({ runStatus: 'RUNNING', runStage: 'TAILORING', runErrorCode: 'STALLED' })
    routeGets({ details: [detail(running)] })
    renderControls(running)
    expect(screen.getByRole('status')).toHaveTextContent('Адаптуємо резюме')
    expect(screen.queryByRole('button')).toBeNull()
    // the previous run's code stays on the row until this run ends
    expect(screen.queryByTestId(`tailored-error-${S1}`)).toBeNull()
  })

  it.each([
    [null, 'QUEUED', 'У черзі'],
    ['FETCHING_POSTING', 'RUNNING', 'Завантажуємо опис вакансії'],
    ['ANALYSING', 'RUNNING', 'Аналізуємо вакансію'],
    ['TAILORING', 'RUNNING', 'Адаптуємо резюме'],
    ['CHECKING', 'RUNNING', 'Перевіряємо факти'],
    ['RENDERING', 'RUNNING', 'Створюємо PDF'],
    ['VISUAL_CHECK', 'RUNNING', 'Візуальна перевірка PDF'],
  ] as const)('stage %s (%s) reads «%s»', (runStage, runStatus, text) => {
    routeGets({ details: [detail(row({ runStatus, runStage }))] })
    renderControls(row({ runStatus, runStage }))
    expect(screen.getByRole('status')).toHaveTextContent(text)
  })

  it.each([
    [
      'BASE_NOT_VERIFIED',
      'Базове резюме ще не перевірене. Спершу завершіть його перевірку в профілі сеньйора.',
    ],
    ['BASE_CHANGED', 'Базове резюме змінилося під час генерації. Спробуйте ще раз.'],
    ['NON_ENGLISH', 'Базове резюме не англійською мовою'],
    ['NON_LATIN_NAME', 'Ім’я в резюме не латиницею'],
    ['WRITER_UNAVAILABLE', 'Сервіс генерації тимчасово недоступний. Спробуйте пізніше.'],
    ['DECISION_UNAVAILABLE', 'Сервіс генерації тимчасово недоступний. Спробуйте пізніше.'],
    ['ENTAILMENT_UNAVAILABLE', 'Сервіс генерації тимчасово недоступний. Спробуйте пізніше.'],
    ['VISUAL_CHECK_UNAVAILABLE', 'Сервіс генерації тимчасово недоступний. Спробуйте пізніше.'],
    ['LIMITS_EXHAUSTED', 'Добовий ліміт запитів до AI вичерпано. Спробуйте завтра.'],
    [
      'COVER_LETTER_UNGROUNDED',
      'Супровідний лист не пройшов перевірку фактів. Згенеруйте його ще раз.',
    ],
    ['RENDER_FAILED', 'Не вдалося створити PDF. Спробуйте ще раз.'],
    ['ATS_CHECK_FAILED', 'PDF не пройшов перевірку читабельності для ATS.'],
    ['GLYPH_CHECK_FAILED', 'PDF містить символи, що не відображаються.'],
    [
      'LAYOUT_UNFIXABLE',
      'Резюме не вмістилося в макет. Скоротіть текст або змініть шаблон базового резюме.',
    ],
    ['VISUAL_CHECK_FAILED', 'PDF не пройшов візуальну перевірку'],
    ['STALLED', 'Генерація зависла й була зупинена. Спробуйте ще раз.'],
    ['INTERNAL_ERROR', 'Внутрішня помилка. Спробуйте ще раз.'],
  ] as const)('runErrorCode %s reads «%s»', (runErrorCode, text) => {
    routeGets()
    renderControls(row({ runStatus: 'FAILED', runErrorCode }))
    expect(screen.getByTestId(`tailored-error-${S1}`)).toHaveTextContent(text)
    expect(screen.getByRole('button', { name: 'Згенерувати резюме і лист' })).toBeEnabled()
  })

  it('a published row with a changed base shows the hint and keeps the download', async () => {
    routeGets({ details: [detail({ baseChanged: true })] })
    renderControls(row({ ...PUBLISHED, baseChanged: true }))
    expect(screen.getByTestId(`tailored-base-changed-${S1}`)).toHaveTextContent(
      'Резюме або вакансія змінилися після генерації. Перегенерувати?',
    )
    expect(await screen.findByRole('button', { name: 'Завантажити резюме' })).toBeEnabled()
    expect(screen.getByTestId(`tailored-base-changed-${S1}`)).not.toBeNull()
  })

  it('an unpublished row with baseChanged shows no hint', () => {
    routeGets()
    renderControls(row({ baseChanged: true }))
    expect(screen.queryByTestId(`tailored-base-changed-${S1}`)).toBeNull()
  })

  it('a published row mounts without downloading anything', async () => {
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    // the batch row has no letter: Copy, Edit and the letter wait for the per-senior GET
    expect(screen.queryByRole('button', { name: 'Копіювати лист' })).toBeNull()
    expect(screen.queryByText('Супровідний лист')).toBeNull()
    await enabled('Копіювати лист')
    expect(screen.getByText('Супровідний лист')).toBeInTheDocument()
    expect(screen.getByText('Dear team, I build React apps.')).toBeInTheDocument()
    expect(screen.queryByTestId(`tailored-render-failed-${S1}`)).toBeNull()
    await tick(20_000)
    expect(anchorClicks).toEqual([])
    expect(detailCalls()).toHaveLength(1)
  })

  it('a published variant without a letter offers the download only', async () => {
    routeGets({ details: [detail({ coverLetter: null })] })
    renderControls(row(PUBLISHED))
    expect(await screen.findByRole('button', { name: 'Завантажити резюме' })).toBeEnabled()
    await waitFor(() => expect(detailCalls()).toHaveLength(1))
    await tick(100)
    expect(screen.queryByRole('button', { name: 'Копіювати лист' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Редагувати' })).toBeNull()
  })

  it('Download resume downloads the PDF through an anchor in the team scope', async () => {
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED), HR_TEAM)
    await user().click(await screen.findByRole('button', { name: 'Завантажити резюме' }))
    expect(anchorClicks).toEqual([
      `/api/job-queue/${OPP}/seniors/${S1}/tailored/pdf?teamId=${TEAM}`,
    ])
    expect(anchorDownloads).toEqual([''])
    expect(detailCalls()[0]![1]).toEqual({ params: { teamId: TEAM } })
  })

  it('a run mounted in progress downloads once when it succeeds', async () => {
    routeGets({ details: [detail(row({ runStatus: 'RUNNING', runStage: 'TAILORING' })), detail()] })
    renderControls(row({ runStatus: 'RUNNING', runStage: 'TAILORING' }))
    await screen.findByText('Адаптуємо резюме')
    await tick(5000)
    await waitFor(() => expect(anchorClicks).toHaveLength(1))
    await tick(30_000)
    expect(anchorClicks).toHaveLength(1)
  })

  it('a 404 mid-poll (access lost or flag off) stops the poll', async () => {
    routeGets({
      details: [detail(row({ runStatus: 'RUNNING', runStage: 'TAILORING' })), 'missing'],
    })
    renderControls(row({ runStatus: 'RUNNING', runStage: 'TAILORING' }))
    await waitFor(() => expect(detailCalls()).toHaveLength(1))
    await tick(5000)
    await waitFor(() => expect(detailCalls()).toHaveLength(2))
    await tick(30_000)
    expect(detailCalls()).toHaveLength(2)
  })

  it('an answer to a read sent before the POST answered is not its outcome', async () => {
    // the POST answers at 6 s; the 5 s poll is sent before that and answers after it
    post.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ data: { runId: RUN } }), 6000)),
    )
    routeGets({
      details: [
        detail(),
        { after: 2000, value: detail() },
        detail(row({ runStatus: 'QUEUED' })),
        detail(),
      ],
    })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Перегенерувати'))
    await u.click(await screen.findByRole('button', { name: 'Замінити' }))
    await tick(7500)
    // the slow read (sent at 5 s) has answered the old variant; the refetch after the POST is QUEUED
    await waitFor(() => expect(detailCalls()).toHaveLength(3))
    expect(await screen.findByRole('status')).toHaveTextContent('У черзі')
    expect(anchorClicks).toEqual([])
    await tick(5000)
    await waitFor(() => expect(anchorClicks).toHaveLength(1))
  })

  it('a terminal read answered while the POST is pending is not the outcome: no download, still waiting', async () => {
    // the POST answers at 11 s; the 5 s and 10 s polls answer the old SUCCEEDED variant at once
    post.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ data: { runId: RUN } }), 11_000)),
    )
    routeGets({
      details: [detail(), detail(), detail(), detail(row({ runStatus: 'QUEUED' })), detail()],
    })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Перегенерувати'))
    await u.click(await screen.findByRole('button', { name: 'Замінити' }))
    await tick(10_500)
    await waitFor(() => expect(detailCalls()).toHaveLength(3))
    expect(anchorClicks).toEqual([])
    // still waiting: the refetch after the 202 and the next poll come, and only then the download
    await tick(1000)
    await waitFor(() => expect(detailCalls()).toHaveLength(4))
    expect(anchorClicks).toEqual([])
    await tick(5000)
    await waitFor(() => expect(anchorClicks).toHaveLength(1))
  })

  it('a regenerate whose first read after the 202 already SUCCEEDED downloads once and stops', async () => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({ details: [detail(), detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Перегенерувати'))
    await u.click(await screen.findByRole('button', { name: 'Замінити' }))
    await waitFor(() => expect(anchorClicks).toHaveLength(1))
    const polls = detailCalls().length
    expect(polls).toBe(2)
    await tick(30_000)
    expect(detailCalls()).toHaveLength(polls)
    expect(anchorClicks).toHaveLength(1)
  })

  it('a generate whose first read after the 202 already FAILED shows the reason and stops', async () => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({ details: [detail(row({ runStatus: 'FAILED', runErrorCode: 'STALLED' }))] })
    renderControls()
    await user().click(screen.getByRole('button', { name: 'Згенерувати резюме і лист' }))
    expect(await screen.findByTestId(`tailored-error-${S1}`)).toHaveTextContent(
      'Генерація зависла й була зупинена. Спробуйте ще раз.',
    )
    expect(detailCalls()).toHaveLength(1)
    await tick(30_000)
    expect(detailCalls()).toHaveLength(1)
    expect(anchorClicks).toEqual([])
  })

  it.each([
    [
      'a failed regenerate keeps the old READY PDF',
      { runStatus: 'FAILED', runErrorCode: 'STALLED' },
    ],
    ['a run that succeeded while its PDF still renders', { pdfStatus: 'RUNNING' }],
  ] as const)('%s: no download', async (_, end) => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({
      details: [
        detail(),
        detail(row({ runStatus: 'RUNNING', runStage: 'TAILORING' })),
        detail(end),
      ],
    })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Перегенерувати'))
    await u.click(await screen.findByRole('button', { name: 'Замінити' }))
    await screen.findByText('Адаптуємо резюме')
    await tick(5000)
    await waitFor(() => expect(detailCalls()).toHaveLength(3))
    await tick(1000)
    expect(anchorClicks).toEqual([])
  })

  it('SUCCEEDED transition triggers one download, not one per poll', async () => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({
      details: [
        detail(row({ runStatus: 'QUEUED' })),
        detail(row({ runStatus: 'RUNNING', runStage: 'RENDERING' })),
        detail(),
      ],
    })
    renderControls()
    await user().click(screen.getByRole('button', { name: 'Згенерувати резюме і лист' }))
    expect(post).toHaveBeenCalledWith(`/job-queue/${OPP}/seniors/${S1}/tailored`, {
      overwrite: false,
    })
    expect(await screen.findByRole('status')).toHaveTextContent('У черзі')
    await tick(5000)
    expect(await screen.findByText('Створюємо PDF')).toBeVisible()
    await tick(5000)
    await enabled('Копіювати лист')
    expect(anchorClicks).toEqual([`/api/job-queue/${OPP}/seniors/${S1}/tailored/pdf`])
    const polls = detailCalls().length
    await tick(30_000)
    expect(anchorClicks).toHaveLength(1)
    expect(detailCalls()).toHaveLength(polls)
  })

  it('generate in a team scope sends the team id', async () => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({ details: [detail(row({ runStatus: 'QUEUED' }))] })
    renderControls(row(), HR_TEAM)
    await user().click(screen.getByRole('button', { name: 'Згенерувати резюме і лист' }))
    expect(post).toHaveBeenCalledWith(`/job-queue/${OPP}/seniors/${S1}/tailored`, {
      teamId: TEAM,
      overwrite: false,
    })
  })

  it('a failed run stops the poll and shows its reason, with no download', async () => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({
      details: [
        detail(row({ runStatus: 'RUNNING', runStage: 'CHECKING' })),
        detail(row({ runStatus: 'FAILED', runErrorCode: 'STALLED' })),
      ],
    })
    renderControls()
    await user().click(screen.getByRole('button', { name: 'Згенерувати резюме і лист' }))
    await screen.findByText('Перевіряємо факти')
    await tick(5000)
    expect(await screen.findByTestId(`tailored-error-${S1}`)).toHaveTextContent(
      'Генерація зависла й була зупинена. Спробуйте ще раз.',
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Генерація зависла й була зупинена. Спробуйте ще раз.',
    )
    const polls = detailCalls().length
    await tick(30_000)
    expect(detailCalls()).toHaveLength(polls)
    expect(anchorClicks).toEqual([])
  })

  it('a refused generate shows the localized API error', async () => {
    post.mockImplementation(() =>
      Promise.reject({
        isAxiosError: true,
        response: {
          status: 429,
          data: { statusCode: 429, code: 'TAILORED_RESUME_DAILY_CAP', message: 'cap' },
        },
      }),
    )
    routeGets()
    renderControls()
    await user().click(screen.getByRole('button', { name: 'Згенерувати резюме і лист' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Команда вичерпала денний ліміт генерацій резюме. Спробуйте завтра.',
    )
  })

  it('a POST answer without a run id is an error, not a started run', async () => {
    post.mockImplementation(() => ok({}))
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Перегенерувати'))
    await u.click(await screen.findByRole('button', { name: 'Замінити' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    // the wait the click armed is dropped: no poll for a run that never started
    const polls = detailCalls().length
    await tick(30_000)
    expect(detailCalls()).toHaveLength(polls)
  })

  it('a refused clipboard write shows a localized error toast, no success', async () => {
    const u = user()
    const writeText = vi.fn(() => Promise.reject(new DOMException('denied', 'NotAllowedError')))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    await u.click(await enabled('Копіювати лист'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося скопіювати лист. Скопіюйте його вручну.',
      ),
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('copy writes the cover letter to the clipboard', async () => {
    // after setup: user-event installs its own clipboard stub
    const u = user()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    await u.click(await enabled('Копіювати лист'))
    expect(writeText).toHaveBeenCalledWith('Dear team, I build React apps.')
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Лист скопійовано'))
  })

  it('regenerate asks for confirmation and sends overwrite: true', async () => {
    post.mockImplementation(() => ok({ runId: RUN }))
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await screen.findByRole('button', { name: 'Перегенерувати' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent(
      'Це замінить поточне резюме і супровідний лист, разом із вашими правками.',
    )
    await u.click(screen.getByTestId(`tailored-regenerate-${S1}-back`))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(post).not.toHaveBeenCalled()
    await u.click(screen.getByRole('button', { name: 'Перегенерувати' }))
    await screen.findByRole('alertdialog')
    await u.click(screen.getByRole('button', { name: 'Замінити' }))
    expect(post).toHaveBeenCalledWith(`/job-queue/${OPP}/seniors/${S1}/tailored`, {
      overwrite: true,
    })
  })

  it('regenerate is disabled with the reason when the senior is not eligible', async () => {
    routeGets({ details: [detail({ eligibility: 'NO_VERIFIED_RESUME' })] })
    renderControls(row({ ...PUBLISHED, eligibility: 'NO_VERIFIED_RESUME' }))
    expect(await screen.findByRole('button', { name: 'Перегенерувати' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByTestId(`tailored-reason-${S1}`)).toHaveTextContent(
      'Немає перевіреного базового резюме',
    )
  })

  it('edit save → one download after READY with the PUT’s renderId', async () => {
    put.mockImplementation(() => ok({ renderId: RENDER_NEW }))
    routeGets({
      details: [
        detail(),
        detail(),
        // a read still showing the render the PUT replaced: not settled, keep waiting
        detail(),
        detail({ pdfStatus: 'RUNNING', pdfRenderId: RENDER_NEW }),
        detail({ pdfStatus: 'READY', pdfRenderId: RENDER_NEW }),
      ],
    })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    const summary = await screen.findByLabelText('Підсумок')
    expect(screen.getByLabelText('Навички (по одній у рядку)')).toHaveValue('React\nTypeScript')
    expect(screen.getByLabelText('Acme, Engineer')).toHaveValue('Built the UI\nShipped the API')
    fireEvent.change(summary, { target: { value: 'Senior frontend engineer.' } })
    fireEvent.change(screen.getByLabelText('Навички (по одній у рядку)'), {
      target: { value: 'React\n\nNode.js ' },
    })
    fireEvent.change(screen.getByLabelText('Beta, Lead'), {
      target: { value: 'Ran the team\nHired four' },
    })
    // two presses before the next render are one request
    const save = screen.getByRole('button', { name: 'Зберегти' })
    act(() => {
      save.click()
      save.click()
    })
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put).toHaveBeenCalledExactlyOnceWith(`/job-queue/${OPP}/seniors/${S1}/tailored`, {
      summary: 'Senior frontend engineer.',
      skills: ['React', 'Node.js'],
      bullets: [
        ['Built the UI', 'Shipped the API'],
        ['Ran the team', 'Hired four'],
      ],
      coverLetter: 'Dear team, I build React apps.',
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // the refetch after the PUT still answers the old READY render: not this edit's PDF
    await waitFor(() => expect(detailCalls()).toHaveLength(2))
    await tick(100)
    expect(anchorClicks).toEqual([])
    await tick(5000)
    await waitFor(() => expect(detailCalls()).toHaveLength(3))
    expect(anchorClicks).toEqual([])
    await tick(5000)
    await tick(5000)
    await waitFor(() => expect(anchorClicks).toHaveLength(1))
    const polls = detailCalls().length
    await tick(30_000)
    expect(anchorClicks).toHaveLength(1)
    expect(detailCalls()).toHaveLength(polls)
  })

  it('edit save → FAILED render: no download, error shown', async () => {
    put.mockImplementation(() => ok({ renderId: RENDER_NEW }))
    routeGets({
      details: [detail(), detail(), detail({ pdfStatus: 'FAILED', pdfRenderId: RENDER_NEW })],
    })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    await u.click(await screen.findByRole('button', { name: 'Зберегти' }))
    await tick(5000)
    expect(await screen.findByTestId(`tailored-render-failed-${S1}`)).toHaveTextContent(
      'Не вдалося оновити PDF після редагування. Спробуйте зберегти ще раз.',
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Не вдалося оновити PDF після редагування. Спробуйте зберегти ще раз.',
    )
    const polls = detailCalls().length
    await tick(30_000)
    expect(detailCalls()).toHaveLength(polls)
    expect(anchorClicks).toEqual([])
  })

  it('another HR’s later edit replaces the awaited render: the poll stops, no download', async () => {
    put.mockImplementation(() => ok({ renderId: RENDER_NEW }))
    routeGets({
      details: [
        detail(),
        detail(),
        detail({ pdfStatus: 'RUNNING', pdfRenderId: RENDER_NEW }),
        detail({ pdfStatus: 'READY', pdfRenderId: RENDER_OTHER }),
      ],
    })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    await u.click(await screen.findByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await tick(5000)
    await tick(5000)
    await waitFor(() => expect(detailCalls()).toHaveLength(4))
    await tick(30_000)
    expect(detailCalls()).toHaveLength(4)
    expect(anchorClicks).toEqual([])
  })

  it('a running save is a write of the vacancy card, so Escape does not close the card under it', async () => {
    let answer: (value: unknown) => void = () => undefined
    put.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    routeGets({ details: [detail()] })
    const client = new QueryClient()
    const writes = () => client.isMutating({ mutationKey: QUEUE_WRITE_KEY })
    render(
      <QueryClientProvider client={client}>
        <I18nTestProvider>
          <TailoredResumeControls
            scope={HR}
            opportunityId={OPP}
            seniorId={S1}
            row={row(PUBLISHED)}
          />
        </I18nTestProvider>
      </QueryClientProvider>,
    )
    const u = user()
    await u.click(await enabled('Редагувати'))
    fireEvent.change(await screen.findByLabelText('Підсумок'), { target: { value: 'Edited.' } })
    expect(writes()).toBe(0)
    await u.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(writes()).toBe(1))
    answer({ data: { renderId: '99999999-9999-4999-8999-999999999999' } })
    await waitFor(() => expect(writes()).toBe(0))
  })

  it('a refused PUT shows its error inside the open dialog and keeps the edits', async () => {
    put.mockImplementation(() =>
      Promise.reject({
        isAxiosError: true,
        response: {
          status: 409,
          data: { statusCode: 409, code: 'TAILORED_RESUME_CONFLICT', message: 'conflict' },
        },
      }),
    )
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    fireEvent.change(await screen.findByLabelText('Підсумок'), {
      target: { value: 'Edited summary.' },
    })
    await u.click(screen.getByRole('button', { name: 'Зберегти' }))
    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Резюме під цю вакансію вже готується або змінюється. Оновіть сторінку й спробуйте ще раз.',
    )
    expect(within(dialog).getByLabelText('Підсумок')).toHaveValue('Edited summary.')
    // reopening starts clean: no stale error from the refused save
    await u.click(within(dialog).getByTestId('cancel-button'))
    await u.click(await screen.findByTestId('form-discard-act'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    await u.click(screen.getByRole('button', { name: 'Редагувати' }))
    expect(within(await screen.findByRole('dialog')).queryByRole('alert')).toBeNull()
  })

  it('a refused Save marks the first invalid field: aria-invalid, focus, red counter', async () => {
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    const summary = await screen.findByLabelText('Підсумок')
    expect(summary).not.toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(summary, { target: { value: 'x'.repeat(RESUME_LIMITS.summary + 1) } })
    const counter = screen.getByText(`${RESUME_LIMITS.summary + 1}/${RESUME_LIMITS.summary}`)
    // over the limit but not yet refused: the counter is not marked until Save
    expect(counter).not.toHaveAttribute('data-invalid')
    await u.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(summary).toHaveAttribute('aria-invalid', 'true'))
    expect(summary).toHaveFocus()
    // the attribute drives the counter's `data-[invalid]:text-destructive` colour
    expect(counter).toHaveAttribute('data-invalid', 'true')
    expect(screen.getByLabelText('Супровідний лист')).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('a refused over-long cover letter shows its limit on a red counter', async () => {
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    const letter = await screen.findByLabelText('Супровідний лист')
    fireEvent.change(letter, { target: { value: 'x'.repeat(4001) } })
    const counter = screen.getByText('4001/4000')
    expect(counter).not.toHaveAttribute('data-invalid')
    await u.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(letter).toHaveAttribute('aria-invalid', 'true'))
    expect(counter).toHaveAttribute('data-invalid', 'true')
    // the field's whole block, counter included, is scrolled into the dialog body's view
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' })
    const block = scrollIntoView.mock.contexts[0] as HTMLElement
    expect(block).toContainElement(letter)
    expect(block).toContainElement(counter)
  })

  it('edit dialog refuses a summary over RESUME_LIMITS.summary', async () => {
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    fireEvent.change(await screen.findByLabelText('Підсумок'), {
      target: { value: 'x'.repeat(2001) },
    })
    await u.click(screen.getByRole('button', { name: 'Зберегти' }))
    expect(put).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Поле «Підсумок» порожнє або перевищує ліміт.',
    )
  })

  it('edit dialog accepts a summary of exactly RESUME_LIMITS.summary', async () => {
    put.mockImplementation(() => ok({ renderId: RENDER_NEW }))
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    fireEvent.change(await screen.findByLabelText('Підсумок'), {
      target: { value: 'x'.repeat(2000) },
    })
    await u.click(screen.getByRole('button', { name: 'Зберегти' }))
    expect(put).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Супровідний лист', '', 'Супровідний лист'],
    ['Beta, Lead', '', 'Досвід'],
    ['Навички (по одній у рядку)', 'x'.repeat(RESUME_LIMITS.shortText + 1), 'Навички'],
  ])(
    'edit dialog refuses «%s», names, marks and focuses that field only',
    async (label, value, field) => {
      routeGets({ details: [detail()] })
      renderControls(row(PUBLISHED))
      const u = user()
      await u.click(await enabled('Редагувати'))
      const refused = await screen.findByLabelText(label)
      fireEvent.change(refused, { target: { value } })
      await u.click(screen.getByRole('button', { name: 'Зберегти' }))
      expect(put).not.toHaveBeenCalled()
      const dialog = screen.getByRole('dialog')
      expect(dialog).toHaveTextContent(`Поле «${field}» порожнє або перевищує ліміт.`)
      await waitFor(() => expect(refused).toHaveFocus())
      expect(refused).toHaveAttribute('aria-invalid', 'true')
      const others = within(dialog)
        .getAllByRole('textbox')
        .filter((t) => t !== refused)
      expect(others).toHaveLength(4)
      for (const t of others) expect(t).not.toHaveAttribute('aria-invalid')
    },
  )

  it('Escape and Cancel close the edit dialog without a PUT; reopening drops the draft', async () => {
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    fireEvent.change(await screen.findByLabelText('Підсумок'), { target: { value: 'Draft.' } })
    expect(leave.dirty).toBe(true)
    await u.keyboard('{Escape}')
    // typed text is not lost in one step
    await u.click(await screen.findByRole('button', { name: 'Повернутися до форми' }))
    await waitFor(() => expect(screen.queryByTestId('form-discard')).toBeNull())
    expect(screen.getByLabelText('Підсумок')).toHaveValue('Draft.')
    await u.click(screen.getByTestId('cancel-button'))
    await u.click(await screen.findByTestId('form-discard-act'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await u.click(screen.getByRole('button', { name: 'Редагувати' }))
    expect(await screen.findByLabelText('Підсумок')).toHaveValue('Frontend engineer.')
    expect(leave.dirty).toBe(false)
    await u.click(screen.getByTestId('cancel-button'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(put).not.toHaveBeenCalled()
  })

  it('a way off the page asks too; its answer goes to the navigation', async () => {
    const proceed = vi.fn()
    const reset = vi.fn()
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    const summary = await screen.findByLabelText('Підсумок')
    leave.blocker = { status: 'blocked', proceed, reset }
    fireEvent.change(summary, { target: { value: 'Draft.' } })
    await u.click(await screen.findByRole('button', { name: 'Повернутися до форми' }))
    expect(reset).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
    await u.click(screen.getByTestId('form-discard-act'))
    expect(proceed).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByTestId('tailored-edit')).toBeNull())
  })

  it('while saving, Save keeps its label, sends once and the dialog cannot be closed', async () => {
    put.mockReturnValue(new Promise(() => {}))
    routeGets({ details: [detail()] })
    renderControls(row(PUBLISHED))
    const u = user()
    await u.click(await enabled('Редагувати'))
    const save = await screen.findByRole('button', { name: 'Зберегти' })
    await u.click(save)
    await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'))
    expect(save).toHaveTextContent('Зберегти')
    fireEvent.click(save)
    fireEvent.click(screen.getByTestId('cancel-button'))
    await u.keyboard('{Escape}')
    expect(put).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('tailored-edit')).toBeInTheDocument()
  })

  it('without a connection neither a generate nor a save is sent, and both say so', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    routeGets({ details: [detail()] })
    const first = renderControls()
    const u = user()
    await u.click(screen.getByRole('button', { name: 'Згенерувати резюме і лист' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Немає з’єднання. Нічого не надіслано.',
    )
    first.unmount()
    online.mockReturnValue(true)
    renderControls(row(PUBLISHED))
    await u.click(await enabled('Редагувати'))
    online.mockReturnValue(false)
    await u.click(await screen.findByRole('button', { name: 'Зберегти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Немає з’єднання. Нічого не надіслано.',
    )
    expect(post).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it.each(['QUEUED', 'RUNNING'] as const)(
    'a render %s disables Download and Edit and says so',
    async (pdfStatus) => {
      routeGets({ details: [detail({ pdfStatus })] })
      renderControls(row({ ...PUBLISHED, pdfStatus }))
      expect(await screen.findByRole('button', { name: 'Завантажити резюме' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Редагувати' })).toBeDisabled()
      expect(screen.getByRole('status')).toHaveTextContent('Оновлюємо PDF')
    },
  )
})
