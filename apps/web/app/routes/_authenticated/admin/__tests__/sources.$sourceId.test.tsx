/**
 * routes/_authenticated/admin/sources.$sourceId.tsx: one source, its history with the note form, and
 * its runs (Task 7.3). The page is rendered for real; only the HTTP client is a double.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

const ID = '11111111-1111-4111-8111-111111111111'

const { device, apiGet, apiPost } = vi.hoisted(() => ({
  device: { current: 'desktop' as 'mobile' | 'desktop' },
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}))

vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => device.current }))
vi.mock('@/lib/axios', () => ({ api: { get: apiGet, post: apiPost } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
/** The router's blocker: what it was told, and the way out it holds. */
const router = vi.hoisted(() => ({
  disabled: undefined as boolean | undefined,
  blocker: { status: 'idle' } as { status: string; proceed?: () => void; reset?: () => void },
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: ({ disabled }: { disabled: boolean }) => {
    router.disabled = disabled
    return router.blocker
  },
  Link: ({ children, to, ...props }: React.PropsWithChildren<{ to: string }>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

import { jobSourceHealthQueryKey } from '@/hooks/use-job-source-admin'
import { Route } from '../sources.$sourceId'

vi.spyOn(Route, 'useParams').mockReturnValue({ sourceId: ID } as never)
const SourceDetailPage = Route.options.component!

const SOURCE = {
  id: ID,
  type: 'REMOTIVE_API',
  enabled: true,
  state: 'DEGRADED',
  reasonCode: 'NO_NEW_ITEMS',
  lastCollectedAt: null,
  lastAttemptAt: '2026-12-05T10:00:00.000Z',
  lastSuccessAt: '2026-12-04T10:00:00.000Z',
  readiness: 'VERIFIED',
  readinessReason: null,
  consecutiveFailures: 0,
  cooldownUntil: null,
  newestItemPublishedAt: '2026-12-03T10:00:00.000Z',
  profileSummary: null,
}
const EVENT = {
  id: '44444444-4444-4444-8444-444444444444',
  at: '2026-12-04T10:00:00.000Z',
  kind: 'TRANSITION',
  fromState: 'HEALTHY',
  toState: 'DEGRADED',
  reasonCode: 'NO_NEW_ITEMS',
  adapterVersion: 'v14',
  configVersion: 2,
  httpStatus: 200,
  errorSample: 'unexpected token',
  actorName: null,
  note: null,
  correlation: 'NO_CHANGE',
}
const NOTE = {
  ...EVENT,
  id: '55555555-5555-4555-8555-555555555555',
  kind: 'NOTE',
  fromState: null,
  toState: null,
  reasonCode: null,
  errorSample: null,
  actorName: 'Олена Прикладна',
  note: 'Провайдер попередив про роботи',
  correlation: null,
}
const RUN = {
  id: '33333333-3333-4333-8333-333333333333',
  startedAt: '2026-12-05T10:00:00.000Z',
  endedAt: '2026-12-05T10:01:00.000Z',
  outcome: 'SUCCEEDED',
  received: 40,
  created: 5,
  invalid: 1,
  requestCount: 2,
  bytesRead: 1234,
  lastHttpStatus: 200,
  newestItemPublishedAt: null,
  adapterVersion: 'v14',
  configVersion: 2,
}

const serve = (over: Record<string, unknown> = {}) =>
  apiGet.mockResolvedValue({
    data: { source: SOURCE, runs: [RUN], events: [EVENT, NOTE], ...over },
  })

function show(before: (client: QueryClient) => void = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  before(client)
  render(<SourceDetailPage />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
  return client
}

const refused = (status?: number) => ({
  isAxiosError: true,
  message: 'x',
  ...(status ? { response: { status, data: {} } } : {}),
})

beforeEach(async () => {
  vi.clearAllMocks()
  apiGet.mockReset()
  apiPost.mockReset()
  device.current = 'desktop'
  router.blocker = { status: 'idle' }
  await loadCatalog('uk')
})
afterEach(() => vi.unstubAllGlobals())

describe('the facts of a source', () => {
  it('names the source and puts every fact beside its key', async () => {
    serve()
    show()
    const heading = await screen.findByRole('heading', { level: 2, name: /^REMOTIVE_ ?API$/ })
    expect(heading.innerHTML).toContain('REMOTIVE_<wbr>API')
    const facts = screen.getByTestId('job-source-facts')
    expect(facts).toHaveTextContent('Погіршення')
    const keys = within(facts)
      .getAllByRole('term')
      .map((term) => term.textContent)
    expect(keys).toEqual([
      'Причина',
      'Періодичність',
      'Остання спроба',
      'Остання успішна спроба',
      'Остання вакансія',
    ])
    const [reason, schedule, attempt, success, newest] = within(facts).getAllByRole('definition')
    expect(reason).toHaveTextContent('Немає нових вакансій')
    expect(schedule).toHaveTextContent('Без розкладу')
    expect(attempt).toHaveTextContent('5 груд. 2026')
    expect(success).toHaveTextContent('4 груд. 2026')
    expect(newest).toHaveTextContent('3 груд. 2026')
  })

  it('says in words what is not known, and leaves the reason out when there is none', async () => {
    serve({
      source: {
        ...SOURCE,
        reasonCode: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
        newestItemPublishedAt: null,
      },
      events: [{ ...NOTE, actorName: null }],
    })
    show()
    const facts = await screen.findByTestId('job-source-facts')
    expect(facts).not.toHaveTextContent('Причина')
    const [, attempt, success, newest] = within(facts).getAllByRole('definition')
    expect(attempt).toHaveTextContent('Ще не запускалося')
    expect(success).toHaveTextContent('Немає даних')
    expect(newest).toHaveTextContent('Немає даних')
    expect(screen.getByTestId('job-source-event-row')).toHaveTextContent(/Нотатка(?!:)/)
    expect(screen.getByTestId('job-source-detail')).not.toHaveTextContent(/[—·…]/)
  })

  it('keeps the help of a silent source beside its state', async () => {
    serve({ source: { ...SOURCE, state: 'SILENT' } })
    show()
    const facts = await screen.findByTestId('job-source-facts')
    expect(within(facts).getByTestId('source-health-help')).toBeInTheDocument()
  })

  it('shows the way back in the page only where the bar has none', async () => {
    serve()
    show()
    await screen.findByTestId('job-source-facts')
    expect(screen.getByRole('link', { name: 'Усі джерела' })).toHaveAttribute(
      'href',
      '/admin/sources',
    )
  })

  it('leaves the way back to the bar on a phone', async () => {
    device.current = 'mobile'
    serve()
    show()
    await screen.findByTestId('job-source-facts')
    expect(screen.queryByRole('link', { name: 'Усі джерела' })).toBeNull()
  })
})

describe('the history and the runs', () => {
  it('shows a change of state with its reason, our side and the error sample', async () => {
    serve()
    show()
    const [change, note] = await screen.findAllByTestId('job-source-event-row')
    expect(change).toHaveAttribute('data-event-kind', 'TRANSITION')
    expect(change).toHaveTextContent(
      /Справний.*Погіршення.*Немає нових вакансій.*Без змін адаптера чи конфігурації з нашого боку.*unexpected token/,
    )
    // A long line of our side wraps.
    expect(
      within(change!).getByText(/^Без змін адаптера чи конфігурації з нашого боку/),
    ).toHaveClass('[overflow-wrap:anywhere]')
    expect(note).toHaveTextContent('Нотатка: Олена ПрикладнаПровайдер попередив про роботи')
  })

  it('leaves out what a change does not carry', async () => {
    serve({
      events: [
        { ...EVENT, fromState: null, reasonCode: null, correlation: null, errorSample: null },
      ],
    })
    show()
    const change = await screen.findByTestId('job-source-event-row')
    expect(change).toHaveTextContent(/\d\d:\d\dПогіршення$/)
  })

  it('shows a run with its outcome, counts, HTTP status and adapter', async () => {
    serve({
      runs: [
        RUN,
        {
          ...RUN,
          id: ID,
          outcome: 'FAILED',
          received: null,
          created: null,
          invalid: null,
          lastHttpStatus: null,
          adapterVersion: null,
        },
      ],
    })
    show()
    const [good, bad] = await screen.findAllByTestId('job-source-run-row')
    expect(good).toHaveTextContent(
      /Успішно.*отримано 40, нових 5, відхилено 1.*HTTP 200.*адаптер v14/,
    )
    expect(bad).toHaveTextContent(/Помилка.*отримано 0, нових 0, відхилено 0$/)
  })

  it('says that both are empty and keeps the note form', async () => {
    serve({ runs: [], events: [] })
    show()
    const history = await screen.findByRole('region', { name: 'Історія подій' })
    expect(history).toHaveTextContent('Подій ще немає.')
    expect(within(history).getByTestId('job-source-note-form')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Запуски' })).toHaveTextContent(
      'Запусків ще не було.',
    )
    expect(screen.queryByTestId('job-source-event-row')).toBeNull()
    expect(screen.queryByTestId('job-source-run-row')).toBeNull()
  })
})

describe('loading and failing', () => {
  it('shows no skeleton before the pending delay, then the skeleton, and no error', async () => {
    apiGet.mockReturnValue(new Promise(() => {}))
    show()
    await expectRoutePendingPhases()
    expect(screen.getAllByTestId('job-source-skeleton-row')).toHaveLength(2)
    // The loaded rows themselves, unseen and unheard: the words decide where the lines break.
    const ghost = screen.getByTestId('job-source-skeleton-facts')
    expect(ghost).toHaveAttribute('aria-hidden', 'true')
    expect(ghost).toHaveAttribute('inert')
    for (const name of [
      'Періодичність',
      'Остання спроба',
      'Остання успішна спроба',
      'Остання вакансія',
    ])
      expect(within(ghost).getByText(name)).toBeInTheDocument()
    expect(within(ghost).queryByText('Причина')).toBeNull()
    expect(within(ghost).getAllByText(/2026/)).toHaveLength(3)
    expect(screen.queryByTestId('job-source-detail-error')).toBeNull()
    expect(screen.queryByTestId('job-source-facts')).toBeNull()
    expect(screen.getByRole('status')).toHaveAccessibleName('Завантаження')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^Джерело вакансій$/)
  })

  it('opened from the list it carries the name of the source before it is loaded', async () => {
    apiGet.mockReturnValue(new Promise(() => {}))
    show((client) =>
      client.setQueryData(jobSourceHealthQueryKey, {
        items: [{ ...SOURCE, id: 'another', type: 'ARBEITNOW_API' }, SOURCE],
      }),
    )
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^REMOTIVE_API$/)
  })

  it('a source opened offline is asked for at once and fails, it is not parked', async () => {
    apiGet.mockRejectedValue(new Error('Network Error'))
    onlineManager.setOnline(false)
    try {
      show()
      expect(await screen.findByTestId('job-source-detail-error')).toBeInTheDocument()
      // Asked for real: a parked read would leave «Повторити» without any effect.
      expect(apiGet).toHaveBeenCalledTimes(1)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('another try keeps the failure on the screen, its button busy and focused', async () => {
    apiGet.mockRejectedValueOnce(refused(500))
    show()
    const failure = await screen.findByTestId('job-source-detail-error')
    const retry = within(failure).getByRole('button', { name: 'Повторити' })
    apiGet.mockReturnValue(new Promise(() => {}))
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toHaveFocus()
    expect(failure).toBeInTheDocument()
  })

  it.each([404, 400])(
    '%i: it says that there is no such source, and shows the way to the list',
    async (status) => {
      apiGet.mockRejectedValueOnce(refused(status))
      show()
      const missing = await screen.findByTestId('job-source-not-found')
      expect(missing).toHaveTextContent('Такого джерела немає')
      expect(within(missing).getByRole('link', { name: 'До списку джерел' })).toHaveAttribute(
        'href',
        '/admin/sources',
      )
      expect(screen.queryByTestId('job-source-detail-error')).toBeNull()
      expect(screen.queryByText('Спробуйте ще раз трохи пізніше.')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Повторити' })).toBeNull()
    },
  )

  it('a source removed while it is open is not shown as an old one', async () => {
    serve()
    const client = show()
    await screen.findByTestId('job-source-facts')
    apiGet.mockRejectedValueOnce(refused(404))
    await act(() => client.invalidateQueries())
    expect(await screen.findByTestId('job-source-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('job-source-facts')).toBeNull()
    expect(screen.queryByTestId('stale-notice')).toBeNull()
  })

  it('the note is sent by a grey button until something is typed', async () => {
    serve()
    show()
    await screen.findByTestId('job-source-facts')
    const save = screen.getByRole('button', { name: 'Зберегти нотатку' })
    const type = (value: string) =>
      fireEvent.change(screen.getByRole('textbox'), { target: { value } })
    expect(save).toHaveClass('bg-secondary')
    type('  ')
    expect(save).toHaveClass('bg-secondary')
    type('текст')
    expect(save).toHaveClass('bg-primary')
  })

  it.each([500, undefined])(
    '%s: says that the source cannot be loaded, and loads it again on request',
    async (status) => {
      apiGet.mockRejectedValueOnce(refused(status))
      show()
      const failure = await screen.findByTestId('job-source-detail-error')
      expect(failure).toHaveTextContent('Не вдалося завантажити джерело')
      expect(screen.queryByTestId('job-source-note-form')).toBeNull()
      serve()
      fireEvent.click(within(failure).getByRole('button', { name: 'Повторити' }))
      expect(await screen.findByTestId('job-source-facts')).toBeInTheDocument()
      expect(screen.queryByTestId('job-source-detail-error')).toBeNull()
      expect(apiGet).toHaveBeenLastCalledWith(`/job-sourcing/admin/sources/${ID}`)
    },
  )

  it('keeps the source and the typed note when a refresh fails, and says that it is old', async () => {
    serve()
    const client = show()
    await screen.findByTestId('job-source-facts')
    expect(screen.queryByTestId('stale-notice')).toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'чернетка' } })
    apiGet.mockRejectedValueOnce(refused(500))
    await act(() => client.refetchQueries())
    const notice = await screen.findByTestId('stale-notice')
    expect(screen.getByRole('textbox')).toHaveValue('чернетка')
    expect(screen.queryByTestId('job-source-detail-error')).toBeNull()
    serve()
    fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).toBeNull())
  })
})

describe('the note', () => {
  const save = () => screen.getByRole('button', { name: 'Зберегти нотатку' })
  const type = async (value: string) => {
    fireEvent.change(await screen.findByRole('textbox', { name: 'Додати нотатку' }), {
      target: { value },
    })
  }

  it('describes the field by what happens to a note and by its limit', async () => {
    serve()
    show()
    const field = await screen.findByRole('textbox', { name: 'Додати нотатку' })
    expect(field).toHaveAccessibleDescription(
      'Нотатку не можна редагувати: вона залишається в історії джерела. Зафіксуйте оголошення провайдера або рішення. Введіть нотатку (до 500 символів).',
    )
    expect(field).toHaveAttribute('maxlength', '500')
    expect(field).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('refuses a blank note and turns the limit line into the error', async () => {
    serve()
    show()
    await type('   ')
    fireEvent.click(save())
    expect(await screen.findByRole('alert')).toHaveTextContent('Введіть нотатку (до 500 символів).')
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus())
    expect(apiPost).not.toHaveBeenCalled()
  })

  it('after a save the empty field has no error until the next try', async () => {
    let now = 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    serve()
    show()
    await type('ціна змінилася')
    apiPost.mockResolvedValue({ data: undefined })
    fireEvent.click(save())
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Нотатку додано'))
    // The second tap of the same press.
    now += 499
    await act(async () => fireEvent.click(save()))
    expect(screen.queryByRole('alert')).toBeNull()
    now += 1
    fireEvent.click(save())
    expect(await screen.findByRole('alert')).toHaveTextContent('Введіть нотатку (до 500 символів).')
    expect(apiPost).toHaveBeenCalledTimes(1)
    vi.mocked(performance.now).mockRestore()
  })

  it('sends one request for two presses, keeps the button in place, then empties the field', async () => {
    serve()
    const client = show((one) => one.setQueryData(['another'], 1))
    await type(' ціна змінилася ')
    let answer = (_: unknown) => {}
    apiPost.mockReturnValue(new Promise((done) => (answer = done)))
    const button = save()
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveTextContent('Зберегти нотатку')
    expect(button).toHaveFocus()
    expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
    expect(screen.getByRole('status')).toHaveTextContent('Зберігаємо')
    fireEvent.click(button)
    const loads = apiGet.mock.calls.length
    await act(async () => answer({ data: undefined }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledExactlyOnceWith('Нотатку додано'))
    expect(apiPost).toHaveBeenCalledExactlyOnceWith(`/job-sourcing/admin/sources/${ID}/notes`, {
      note: 'ціна змінилася',
    })
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly')
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(button).not.toHaveAttribute('aria-busy')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    await waitFor(() => expect(apiGet.mock.calls.length).toBeGreaterThan(loads))
    expect(client.getQueryState(['another'])!.isInvalidated).toBe(false)
  })

  it('keeps the text when the server refuses the note', async () => {
    serve()
    show()
    await type('нотатка')
    apiPost.mockRejectedValue(refused(403))
    const loads = apiGet.mock.calls.length
    fireEvent.click(save())
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith('Не вдалося додати нотатку', {
      description: expect.stringMatching(/\S/),
    })
    expect(apiGet.mock.calls.length).toBe(loads)
    expect(screen.getByRole('textbox')).toHaveValue('нотатка')
    expect(toast.warning).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it.each([undefined, 502])(
    'an answer that never came (%s) is told as unknown, and the history is read again',
    async (status) => {
      serve()
      show()
      await type('нотатка')
      const loads = apiGet.mock.calls.length
      apiPost.mockRejectedValue(refused(status))
      fireEvent.click(save())
      await waitFor(() =>
        expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
          'Невідомо, чи нотатку додано. Перевірте історію подій, перш ніж надсилати ще раз',
        ),
      )
      expect(toast.error).not.toHaveBeenCalled()
      expect(screen.getByRole('textbox')).toHaveValue('нотатка')
      expect(apiPost).toHaveBeenCalledTimes(1)
      await waitFor(() => expect(apiGet.mock.calls.length).toBeGreaterThan(loads))
    },
  )

  it('a note typed for one source does not follow to another', async () => {
    serve()
    const client = show()
    await type('нотатка')
    const other = '99999999-9999-4999-8999-999999999999'
    // Already read, so the page goes from one source to the other without a loading state.
    for (const [key, data] of client.getQueriesData({}))
      client.setQueryData(JSON.parse(JSON.stringify(key).replaceAll(ID, other)), data)
    vi.mocked(Route.useParams).mockReturnValue({ sourceId: other } as never)
    act(() => void client.invalidateQueries())
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''))
    vi.mocked(Route.useParams).mockReturnValue({ sourceId: ID } as never)
  })

  it('another page waits for the answer while a note is typed', async () => {
    const proceed = vi.fn()
    const reset = vi.fn()
    serve()
    show()
    await type('   ')
    expect(router.disabled).toBe(true)
    expect(screen.getByRole('textbox')).toHaveAttribute(
      'placeholder',
      'Напр.: провайдер повідомив про зміну автентифікації',
    )
    router.blocker = { status: 'blocked', proceed, reset }
    await type('нотатка')
    expect(router.disabled).toBe(false)
    expect(
      await screen.findByRole('alertdialog', { name: 'Вийти без збереження?' }),
    ).toHaveTextContent('Незбережені зміни буде втрачено.')
    fireEvent.click(screen.getByRole('button', { name: 'Залишитися' }))
    expect(reset).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Вийти' }))
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('a saved note leaves nothing to ask about', async () => {
    serve()
    show()
    await type('нотатка')
    expect(router.disabled).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    apiPost.mockResolvedValue({ data: {} })
    fireEvent.click(save())
    await waitFor(() => expect(router.disabled).toBe(true))
  })

  it('sends nothing offline and keeps the text', async () => {
    serve()
    show()
    await type('нотатка')
    vi.stubGlobal('navigator', { ...navigator, onLine: false })
    fireEvent.click(save())
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        'Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться',
      ),
    )
    expect(apiPost).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('нотатка')
  })
})
