import { useSyncExternalStore } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { Vacancy } from '@crm/shared'
import type { DeviceClass } from '@/hooks/use-device-class'
import { clearWrites } from '@/lib/object-writes'
import { loadCatalog } from '@/test/i18n'
import {
  VAC_NEW,
  api,
  held,
  makeVacancy,
  noAnswer,
  refusal,
  renderWithClient,
  resetServer,
  server,
  setOnline,
} from './fake-api'

const env = vi.hoisted(() => ({
  device: 'desktop' as string,
  user: { id: 'admin-1', role: 'ADMIN' } as { id: string; role: string } | null,
  navigate: vi.fn(),
  /** The search of the address, read and written as the router does. */
  search: {} as { status?: string },
  onSearch: () => {},
  snackbar: vi.fn(),
  undoToast: vi.fn(),
  track: vi.fn(),
  form: vi.fn(),
  leave: { status: 'idle' } as { status: string; proceed?: () => void },
  onLeave: () => {},
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}))
vi.mock('@/lib/axios', async () => ({ api: (await import('./fake-api')).api }))
vi.mock('@/lib/undo-toast', () => ({ snackbar: env.snackbar, undoToast: env.undoToast }))
vi.mock('@/lib/telemetry', async (original) => ({
  ...(await original<typeof import('@/lib/telemetry')>()),
  trackFeatureClick: env.track,
  useFormAbandonTracking: (...args: unknown[]) => {
    env.form(...args)
    return { markSubmitted: () => {} }
  },
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: env.user, isLoading: false }) }))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => env.navigate,
  useBlocker: () =>
    useSyncExternalStore(
      (listener) => {
        env.onLeave = listener
        return () => {}
      },
      () => env.leave,
    ),
  Link: ({
    children,
    to,
    params,
    ...rest
  }: {
    children?: React.ReactNode
    to: string
    params: { vacancyId: string }
  }) => (
    <a href={to.replace('$vacancyId', params.vacancyId)} {...rest}>
      {children}
    </a>
  ),
  createFileRoute: () => (options: { validateSearch: (search: object) => object }) => ({
    ...options,
    useSearch: () =>
      options.validateSearch(
        useSyncExternalStore(
          (listener) => {
            env.onSearch = listener
            return () => {}
          },
          () => env.search,
        ),
      ),
  }),
}))

import { VacanciesListPage } from '../index'

const [V_DRAFT, V_PUB, V_CLOSED, V_PUB_2] = ['01', '02', '03', '04'].map(
  (n) => `c0000000-0000-4000-8000-0000000000${n}`,
) as [string, string, string, string]
const DRAFT = makeVacancy({ id: V_DRAFT, title: 'Draft one' })
const PUBLISHED = makeVacancy({
  id: V_PUB,
  title: 'Public one',
  status: 'PUBLISHED',
  publishedAt: '2026-02-03T00:00:00.000Z',
  applicationsCount: 4,
})
const CLOSED = makeVacancy({ id: V_CLOSED, title: 'Closed one', status: 'CLOSED' })
const ALL = [DRAFT, PUBLISHED, CLOSED]

async function openPage(vacancies: Vacancy[] = ALL, device: DeviceClass = 'desktop') {
  env.device = device
  resetServer(vacancies)
  const view = renderWithClient(<VacanciesListPage />)
  await screen.findByTestId(vacancies.length > 0 ? 'vacancies-list' : 'vacancies-empty-state')
  return view
}
const openMenu = (id: string) => userEvent.click(screen.getByTestId(`vacancy-more-${id}`))
const press = async (id: string, item: string) => {
  await openMenu(id)
  await userEvent.click(await screen.findByTestId(`vacancy-${item}-${id}`))
}
const badge = (id: string) => screen.getByTestId(`vacancy-status-badge-${id}`)
const status = () => screen.getAllByRole('status')[0]
const chip = (value: string) => screen.getByTestId(`vacancies-status-filter-${value}`)

beforeEach(async () => {
  await loadCatalog('uk')
  clearWrites()
  setOnline(true)
  for (const spy of [env.navigate, env.snackbar, env.undoToast, env.track, env.form])
    spy.mockReset()
  vi.mocked(toast.error).mockReset()
  env.search = {}
  env.navigate.mockImplementation(({ to, search }: { to: string; search: object }) => {
    if (to !== '/vacancies') return
    env.search = search
    env.onSearch()
  })
  env.leave = { status: 'idle' }
})

describe('loading and failures', () => {
  it('skeleton rows while the list loads, then the rows, from one request', async () => {
    env.device = 'desktop'
    resetServer(ALL)
    const list = held(async () => ({ data: ALL }))
    api.get.mockImplementationOnce(list.answer)
    renderWithClient(<VacanciesListPage />)
    expect(screen.queryByTestId('vacancies-skeleton')).toBeNull()
    expect(status()).toHaveTextContent('Завантаження вакансій')
    expect(screen.getByTestId('vacancies-page')).toHaveAttribute('aria-busy', 'true')
    const skeleton = await screen.findByTestId('vacancies-skeleton')
    // Five rows to look at and none to read.
    expect(within(skeleton).getAllByRole('row', { hidden: true })).toHaveLength(6)
    expect(within(skeleton).getAllByRole('row')).toHaveLength(1)
    expect(screen.queryByTestId('vacancies-empty-state')).toBeNull()
    list.release()
    // the skeleton is a table of the same name, so the list is awaited by its own mark
    expect(await screen.findByTestId('vacancies-list')).toHaveAccessibleName('Вакансії')
    expect(screen.getAllByRole('row')).toHaveLength(4)
    expect(status()).toHaveTextContent('Усі. Показано вакансій: 3.')
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('the title takes the focus from another page, and Tab never stops on it', async () => {
    renderWithClient(<VacanciesListPage />)
    await screen.findByTestId('vacancies-list')
    const title = screen.getByRole('heading', { level: 1 })
    await userEvent.tab()
    expect(document.body).not.toHaveFocus()
    expect(title).not.toHaveFocus()
    act(() => title.focus())
    expect(title).toHaveFocus()
  })

  it('the phone has its own skeleton', async () => {
    env.device = 'mobile'
    resetServer()
    api.get.mockImplementation(() => new Promise(() => {}))
    renderWithClient(<VacanciesListPage />)
    const skeleton = await screen.findByTestId('vacancies-skeleton')
    expect(skeleton.tagName).toBe('DIV')
    expect(within(skeleton).getAllByTestId('skeleton-row')).toHaveLength(5)
  })

  it('a failed load is not an empty list, and Retry reads again', async () => {
    env.device = 'desktop'
    resetServer(ALL)
    api.get.mockRejectedValueOnce(refusal(500))
    renderWithClient(<VacanciesListPage />)
    const failure = await screen.findByTestId('vacancies-load-failure')
    expect(failure).toHaveTextContent('Не вдалося завантажити вакансії')
    expect(status()).toBeEmptyDOMElement()
    expect(chip('ALL')).toHaveTextContent(/^Усі$/)
    const again = within(failure).getByRole('button', { name: 'Повторити' })
    const list = held(async () => ({ data: ALL }))
    api.get.mockImplementationOnce(list.answer)
    fireEvent.click(again)
    // The failure stays with its busy button until there is something to show.
    await waitFor(() => expect(again).toHaveAttribute('aria-busy', 'true'))
    expect(failure).toBeInTheDocument()
    expect(screen.getByTestId('vacancies-page')).toHaveAttribute('aria-busy', 'false')
    // a script can put the focus on it, and Tab passes it by
    expect(screen.getByTestId('vacancies-page')).toHaveAttribute('tabindex', '-1')
    list.release()
    expect(await screen.findByTestId('vacancies-list')).toBeInTheDocument()
  })

  it('a refused refresh hides what an earlier answer left', async () => {
    const { client } = await openPage()
    api.get.mockRejectedValueOnce(refusal(403))
    await act(() => client.refetchQueries({ queryKey: ['vacancies'] }))
    expect(await screen.findByText('Немає доступу')).toBeInTheDocument()
    expect(screen.queryByTestId('vacancies-list')).toBeNull()
  })

  it('a failed refresh keeps the rows and says they may be old', async () => {
    const { client } = await openPage()
    api.get.mockRejectedValueOnce(refusal(500))
    await act(() => client.refetchQueries({ queryKey: ['vacancies'] }))
    const notice = await screen.findByTestId('stale-notice')
    expect(screen.getByTestId('vacancies-list')).toBeInTheDocument()
    fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).toBeNull())
  })

  it('offline: the rows stay with a notice', async () => {
    await openPage()
    act(() => setOnline(false))
    expect(screen.getByTestId('offline-notice')).toHaveTextContent(
      'Немає з’єднання. Показуємо збережений список.',
    )
    expect(screen.getByTestId('vacancies-list')).toBeInTheDocument()
  })
})

describe('empty and filter', () => {
  it('no vacancies: the block explains and opens the form', async () => {
    await openPage([])
    expect(screen.getByText('Поки немає вакансій')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Створити вакансію' }))
    expect(screen.getByTestId('vacancy-form-title')).toBeInTheDocument()
  })

  it.each(['desktop', 'tablet', 'mobile'] as const)(
    '%s: each filter counts and shows its own status without a request',
    async (device) => {
      await openPage([...ALL, { ...PUBLISHED, id: V_PUB_2 }], device)
      expect(screen.getAllByRole('button', { name: 'Нова вакансія' })).toEqual([
        screen.getByTestId('vacancy-create-button'),
      ])
      expect(
        screen.getByRole('radiogroup', { name: 'Фільтр вакансій за статусом' }),
      ).toBeInTheDocument()
      expect(chip('ALL')).toHaveTextContent('Усі4')
      expect(chip('PUBLISHED')).toHaveTextContent('Опубліковані2')
      expect(chip('DRAFT')).toHaveTextContent('Чернетки1')
      expect(chip('CLOSED')).toHaveTextContent('Закриті1')
      const shown = () => screen.getAllByTestId(/^vacancy-card-/).map((row) => row.dataset.testid)
      fireEvent.click(within(chip('PUBLISHED')).getByRole('radio'))
      expect(shown()).toEqual([`vacancy-card-${V_PUB}`, `vacancy-card-${V_PUB_2}`])
      expect(status()).toHaveTextContent('Опубліковані. Показано вакансій: 2.')
      fireEvent.click(within(chip('DRAFT')).getByRole('radio'))
      expect(shown()).toEqual([`vacancy-card-${V_DRAFT}`])
      fireEvent.click(within(chip('CLOSED')).getByRole('radio'))
      expect(shown()).toEqual([`vacancy-card-${V_CLOSED}`])
      fireEvent.click(within(chip('ALL')).getByRole('radio'))
      expect(shown()).toHaveLength(4)
      expect(api.get).toHaveBeenCalledTimes(1)
    },
  )

  it('the filter lives in the address, in place of the one before', async () => {
    await openPage([DRAFT])
    fireEvent.click(within(chip('CLOSED')).getByRole('radio'))
    fireEvent.click(screen.getByRole('button', { name: 'Показати всі' }))
    fireEvent.click(within(chip('DRAFT')).getByRole('radio'))
    fireEvent.click(within(chip('ALL')).getByRole('radio'))
    expect(env.navigate.mock.calls).toEqual(
      [{ status: 'CLOSED' }, {}, { status: 'DRAFT' }, {}].map((search) => [
        { to: '/vacancies', search, replace: true },
      ]),
    )
  })

  it.each([
    ['DRAFT', 'DRAFT', 1],
    ['CLOSED', 'CLOSED', 1],
    ['ARCHIVED', 'ALL', 3],
    [['DRAFT'], 'ALL', 3],
  ])('an address with the status %j opens the filter %s', async (value, filter, rows) => {
    env.search = { status: value as string }
    await openPage()
    expect(within(chip(filter)).getByRole('radio')).toBeChecked()
    expect(screen.getAllByTestId(/^vacancy-card-/)).toHaveLength(rows)
  })

  it('another filter starts from its first row', async () => {
    await openPage()
    screen.getByTestId('vacancies-scroller').scrollTop = 200
    fireEvent.click(within(chip('DRAFT')).getByRole('radio'))
    expect(screen.getByTestId('vacancies-scroller').scrollTop).toBe(0)
  })

  it('a filter with no match says so and offers all of them', async () => {
    await openPage([DRAFT])
    fireEvent.click(within(chip('CLOSED')).getByRole('radio'))
    expect(screen.getByTestId('vacancies-filtered-empty')).toHaveTextContent(
      'Немає закритих вакансій',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Показати всі' }))
    expect(screen.getByTestId(`vacancy-card-${V_DRAFT}`)).toBeInTheDocument()
  })

  it.each([
    [
      'PUBLISHED',
      DRAFT,
      'Немає опублікованих вакансій',
      'Опубліковану вакансію видно на сайті, і на неї надсилають відгуки.',
    ],
    ['DRAFT', PUBLISHED, 'Немає чернеток', 'Чернетку видно лише в CRM, доки її не опублікують.'],
    [
      'CLOSED',
      PUBLISHED,
      'Немає закритих вакансій',
      'Закрита вакансія зникає із сайту, але зберігає відгуки.',
    ],
  ] as const)('no %s vacancies: its own title and text', async (value, only, title, text) => {
    await openPage([only])
    fireEvent.click(within(chip(value)).getByRole('radio'))
    const empty = screen.getByTestId('vacancies-filtered-empty')
    expect(within(empty).getByText(title)).toBeInTheDocument()
    expect(within(empty).getByText(text)).toBeInTheDocument()
  })
})

describe('rows', () => {
  it('desktop: every column of a vacancy, and a press on the row opens it', async () => {
    await openPage()
    const row = screen.getByTestId(`vacancy-card-${V_PUB}`)
    expect(
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual([
      'AIPublic oneSenior, Повна зайнятість, Remote',
      expect.stringMatching(/^3\s000\s?–\s?5\s000 USDT$/),
      '4',
      expect.stringMatching(/2026/),
      'Опублікована',
      '',
    ])
    expect(screen.getByTestId(`vacancy-title-link-${V_PUB}`)).toHaveAttribute(
      'href',
      `/vacancies/${V_PUB}`,
    )
    fireEvent.click(within(row).getByText('4'))
    expect(env.navigate).toHaveBeenCalledWith({
      to: '/vacancies/$vacancyId',
      params: { vacancyId: V_PUB },
    })
    env.navigate.mockClear()
    fireEvent.click(screen.getByTestId(`vacancy-title-link-${V_PUB}`))
    fireEvent.click(screen.getByTestId(`vacancy-more-${V_PUB}`))
    expect(env.navigate).not.toHaveBeenCalled()
    expect(
      within(screen.getByTestId(`vacancy-card-${V_DRAFT}`)).getAllByRole('cell')[3]!.textContent,
    ).toBe('')
  })

  it('phone: the row names the vacancy, its level, place, money, count and status', async () => {
    await openPage(ALL, 'mobile')
    const row = screen.getByTestId(`vacancy-card-${V_PUB}`)
    expect(screen.getByTestId(`vacancy-title-link-${V_PUB}`)).toHaveAttribute(
      'href',
      `/vacancies/${V_PUB}`,
    )
    expect(row).toHaveTextContent('Senior')
    expect(row).toHaveTextContent('Remote')
    expect(row).toHaveTextContent('USDT')
    expect(within(row).getByRole('img', { name: 'Відгуків: 4' })).toBeInTheDocument()
    expect(badge(V_PUB)).toHaveTextContent('Опублікована')
  })

  it('the menu gives the reason of what cannot be done', async () => {
    await openPage([
      { ...PUBLISHED, applicationsCount: 0 },
      { ...DRAFT, salaryMin: null, applicationsCount: 1 },
      { ...CLOSED, salaryMin: null, applicationsCount: 2 },
    ])
    expect(screen.getByTestId(`vacancy-more-${V_PUB}`)).toHaveAccessibleName(
      `Дії: ${PUBLISHED.title}`,
    )
    await openMenu(V_PUB)
    expect(await screen.findByTestId(`vacancy-delete-disabled-${V_PUB}`)).toHaveTextContent(
      'Опубліковану вакансію потрібно спочатку закрити',
    )
    expect(screen.getByTestId(`vacancy-edit-${V_PUB}`)).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByTestId(`vacancy-publish-${V_PUB}`)).toBeNull()
    expect(screen.queryByTestId(`vacancy-reopen-${V_PUB}`)).toBeNull()
    await userEvent.keyboard('{Escape}')
    await openMenu(V_DRAFT)
    const publish = await screen.findByTestId(`vacancy-publish-${V_DRAFT}`)
    expect(publish).toHaveAttribute('aria-disabled', 'true')
    expect(within(publish).getByText('Опублікувати')).toHaveClass('opacity-50')
    expect(screen.getByText('Редагувати')).not.toHaveClass('opacity-50')
    expect(publish).toHaveTextContent('Вкажіть вилку зарплати')
    // The arrow keys reach it, so its reason is read out; pressing it does nothing.
    await userEvent.keyboard('{ArrowDown}{Home}')
    expect(publish).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(publish).toBeInTheDocument()
    expect(screen.queryByTestId('vacancy-publish-confirm')).toBeNull()
    expect(screen.queryByTestId(`vacancy-close-${V_DRAFT}`)).toBeNull()
    // Neither a draft nor a closed vacancy goes with the applications it has.
    const kept = 'Неможливо видалити вакансію з відгуками'
    expect(screen.getByTestId(`vacancy-delete-disabled-${V_DRAFT}`)).toHaveTextContent(kept)
    await userEvent.keyboard('{Escape}')
    await openMenu(V_CLOSED)
    const reopen = await screen.findByTestId(`vacancy-reopen-${V_CLOSED}`)
    expect(reopen).toHaveAttribute('aria-disabled', 'true')
    expect(reopen).toHaveTextContent('Вкажіть вилку зарплати')
    fireEvent.click(reopen)
    expect(api.patch).not.toHaveBeenCalled()
    const remove = screen.getByTestId(`vacancy-delete-disabled-${V_CLOSED}`)
    expect(remove).toHaveTextContent(kept)
    fireEvent.click(remove)
    expect(screen.queryByTestId('vacancy-delete-dialog')).toBeNull()
  })
})

describe('publish', () => {
  it('asks, reads the newest text, publishes once and offers no way back', async () => {
    await openPage()
    await press(V_DRAFT, 'publish')
    const dialog = await screen.findByTestId('vacancy-publish-confirm')
    expect(dialog).toHaveTextContent('Draft one')
    expect(dialog).toHaveTextContent('Чернетка')
    expect(api.patch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('vacancy-publish-confirm-act'))
    fireEvent.click(screen.getByTestId('vacancy-publish-confirm-act'))
    await waitFor(() => expect(badge(V_DRAFT)).toHaveTextContent('Опублікована'))
    expect(api.patch.mock.calls).toEqual([[`/vacancies/${V_DRAFT}`, { status: 'PUBLISHED' }]])
    expect(env.track).toHaveBeenCalledWith('vacancy-publish')
    expect(env.snackbar).toHaveBeenCalledTimes(1)
    expect(env.undoToast).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('vacancy-publish-confirm')).toBeNull())
  })

  it('a text changed since: shows the new one and asks again before anything is public', async () => {
    await openPage()
    await press(V_DRAFT, 'publish')
    server.vacancies = [{ ...DRAFT, title: 'Rewritten', updatedAt: '2026-05-05T00:00:00.000Z' }]
    fireEvent.click(await screen.findByTestId('vacancy-publish-confirm-act'))
    const dialog = screen.getByTestId('vacancy-publish-confirm')
    await waitFor(() => expect(dialog).toHaveTextContent('Вакансію щойно змінили'))
    expect(dialog).toHaveTextContent('Rewritten')
    expect(api.patch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('vacancy-publish-confirm-act'))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
  })

  it.each([
    [
      'published by somebody else',
      () => [{ ...DRAFT, status: 'PUBLISHED' as const }],
      'Статус вакансії вже змінили.',
    ],
    ['deleted', () => [], 'Вакансію вже видалено.'],
  ])('%s: closes the question and sends nothing', async (_name, now, message) => {
    await openPage()
    await press(V_DRAFT, 'publish')
    server.vacancies = now()
    fireEvent.click(await screen.findByTestId('vacancy-publish-confirm-act'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
    expect(api.patch).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('vacancy-publish-confirm')).toBeNull())
  })

  it('not to be checked: nothing is sent, the question stays', async () => {
    await openPage()
    await press(V_DRAFT, 'publish')
    api.get.mockRejectedValueOnce(noAnswer())
    fireEvent.click(await screen.findByTestId('vacancy-publish-confirm-act'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося перевірити вакансію. Нічого не надіслано.',
      ),
    )
    expect(api.patch).not.toHaveBeenCalled()
    expect(screen.getByTestId('vacancy-publish-confirm')).toBeInTheDocument()
  })

  it('«back» sends nothing', async () => {
    await openPage()
    await press(V_DRAFT, 'publish')
    fireEvent.click(await screen.findByTestId('vacancy-publish-confirm-back'))
    await waitFor(() => expect(screen.queryByTestId('vacancy-publish-confirm')).toBeNull())
    expect(api.patch).not.toHaveBeenCalled()
  })
})

describe('close, restore, delete', () => {
  it('close saves at once and its undo publishes again', async () => {
    await openPage()
    await press(V_PUB, 'close')
    await waitFor(() => expect(badge(V_PUB)).toHaveTextContent('Закрита'))
    expect(api.patch).toHaveBeenLastCalledWith(`/vacancies/${V_PUB}`, { status: 'CLOSED' })
    await act(() => env.undoToast.mock.calls[0]![0].undo())
    expect(api.patch).toHaveBeenLastCalledWith(`/vacancies/${V_PUB}`, { status: 'PUBLISHED' })
    await waitFor(() => expect(badge(V_PUB)).toHaveTextContent('Опублікована'))
  })

  it.each([
    ['close', V_PUB, 'Закрита', 'Опублікована'],
    ['reopen', V_CLOSED, 'Опублікована', 'Закрита'],
  ])(
    '%s shows at once; a refusal puts the status back and says why',
    async (item, id, to, from) => {
      await openPage()
      const answer = held(() => Promise.reject(refusal(409)))
      api.patch.mockImplementationOnce(answer.answer)
      await press(id, item)
      expect(badge(id)).toHaveTextContent(to)
      expect(
        [V_DRAFT, V_PUB, V_CLOSED].filter((row) =>
          screen.getByTestId(`vacancy-more-${row}`).hasAttribute('aria-busy'),
        ),
      ).toEqual([id])
      expect(env.undoToast).not.toHaveBeenCalled()
      api.get.mockImplementation(() => new Promise(() => {}))
      answer.release()
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
      expect(badge(id)).toHaveTextContent(from)
      expect(env.undoToast).not.toHaveBeenCalled()
    },
  )

  it('offline: the status never moves', async () => {
    await openPage()
    act(() => setOnline(false))
    await press(V_PUB, 'close')
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(badge(V_PUB)).toHaveTextContent('Опублікована')
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('no answer: the new status stays in doubt, and a check that finds the old one shows it', async () => {
    await openPage()
    api.patch.mockRejectedValueOnce(noAnswer())
    await press(V_PUB, 'close')
    const notice = await screen.findByTestId('write-unanswered')
    expect(badge(V_PUB)).toHaveTextContent('Закрита')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 80_000)
    fireEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(badge(V_PUB)).toHaveTextContent('Опублікована'))
    vi.mocked(Date.now).mockRestore()
  })

  it('a list that was on its way does not put the old status back', async () => {
    const view = await openPage()
    const list = held(async () => ({ data: ALL }))
    api.get.mockImplementationOnce(list.answer)
    void view.client.refetchQueries()
    const answer = held(async () => ({ data: { ...PUBLISHED, status: 'CLOSED' } }))
    api.patch.mockImplementationOnce(answer.answer)
    await press(V_PUB, 'close')
    await act(async () => list.release())
    expect(badge(V_PUB)).toHaveTextContent('Закрита')
    answer.release()
  })

  it('an old vacancy without a salary: no undo, the server would refuse it', async () => {
    await openPage([{ ...PUBLISHED, salaryMin: null }])
    await press(V_PUB, 'close')
    await waitFor(() => expect(env.snackbar).toHaveBeenCalledTimes(1))
    expect(env.undoToast).not.toHaveBeenCalled()
  })

  it('the undo does not write over what somebody else has set meanwhile, and the row shows it', async () => {
    await openPage()
    await press(V_PUB, 'close')
    await waitFor(() => expect(env.undoToast).toHaveBeenCalled())
    await waitFor(() => expect(badge(V_PUB)).toHaveTextContent('Закрита'))
    server.vacancies = [DRAFT, PUBLISHED, CLOSED]
    api.patch.mockClear()
    await act(() => env.undoToast.mock.calls[0]![0].undo())
    expect(api.patch).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Статус вакансії вже змінили. Нічого не надіслано.')
    await waitFor(() => expect(badge(V_PUB)).toHaveTextContent('Опублікована'))
  })

  it('restore saves at once and its undo closes again', async () => {
    await openPage()
    await press(V_CLOSED, 'reopen')
    await waitFor(() => expect(badge(V_CLOSED)).toHaveTextContent('Опублікована'))
    await act(() => env.undoToast.mock.calls[0]![0].undo())
    expect(api.patch).toHaveBeenLastCalledWith(`/vacancies/${V_CLOSED}`, { status: 'CLOSED' })
  })

  it('a refusal changes nothing on the screen and reads the list again', async () => {
    await openPage()
    api.patch.mockRejectedValueOnce(refusal(409))
    await press(V_PUB, 'close')
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(badge(V_PUB)).toHaveTextContent('Опублікована')
    expect(env.undoToast).not.toHaveBeenCalled()
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
  })

  it('no answer: the row takes no other write until a check settles it', async () => {
    await openPage()
    api.patch.mockImplementationOnce(async () => {
      server.vacancies = [{ ...PUBLISHED, status: 'CLOSED' }]
      throw noAnswer()
    })
    await press(V_PUB, 'close')
    const notice = await screen.findByTestId('write-unanswered')
    expect(notice).toHaveTextContent('Public one')
    expect(screen.getByTestId(`vacancy-more-${V_PUB}`)).toHaveAttribute('aria-disabled', 'true')
    await openMenu(V_PUB)
    expect(screen.queryByTestId(`vacancy-close-${V_PUB}`)).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(badge(V_PUB)).toHaveTextContent('Закрита'))
    expect(screen.queryByTestId('write-unanswered')).toBeNull()
    expect(api.patch).toHaveBeenCalledTimes(1)
  })

  it('delete asks, then the row goes', async () => {
    await openPage()
    await press(V_CLOSED, 'delete')
    expect(await screen.findByTestId('vacancy-delete-dialog')).toHaveTextContent('Closed one')
    expect(api.delete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId(`vacancy-delete-confirm-${V_CLOSED}`))
    await waitFor(() => expect(screen.queryByTestId(`vacancy-card-${V_CLOSED}`)).toBeNull())
    expect(api.delete.mock.calls).toEqual([[`/vacancies/${V_CLOSED}`]])
    expect(env.track).toHaveBeenCalledWith('vacancy-delete')
  })

  it('after a delete the focus goes to the next row, not to the page body', async () => {
    await openPage()
    await press(V_CLOSED, 'delete')
    fireEvent.click(await screen.findByTestId(`vacancy-delete-confirm-${V_CLOSED}`))
    await waitFor(() => expect(screen.queryByTestId(`vacancy-card-${V_CLOSED}`)).toBeNull())
    await waitFor(() => expect(screen.getByTestId(`vacancy-title-link-${V_PUB}`)).toHaveFocus())
  })

  it('a refused delete keeps the row', async () => {
    await openPage()
    api.delete.mockRejectedValueOnce(refusal(409))
    await press(V_CLOSED, 'delete')
    fireEvent.click(await screen.findByTestId(`vacancy-delete-confirm-${V_CLOSED}`))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(screen.getByTestId(`vacancy-card-${V_CLOSED}`)).toBeInTheDocument()
    expect(env.snackbar).not.toHaveBeenCalled()
  })
})

describe('the form on the page', () => {
  const title = () => screen.getByTestId('vacancy-form-title')

  it('create: the new draft is in the list without a reload', async () => {
    await openPage([])
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.change(title(), { target: { value: 'Senior Go Engineer' } })
    for (const [name, value] of [
      ['description', 'A long enough description.'],
      ['salary-min', '3000'],
      ['salary-max', '5000'],
    ] as const) {
      fireEvent.change(screen.getByTestId(`vacancy-form-${name}`), { target: { value } })
    }
    fireEvent.click(screen.getByTestId('vacancy-sheet-submit'))
    expect(await screen.findByTestId(`vacancy-card-${VAC_NEW}`)).toHaveTextContent(
      'Senior Go Engineer',
    )
    await waitFor(() => expect(screen.queryByTestId('vacancy-form-title')).toBeNull())
  })

  it('a second opening starts blank', async () => {
    await openPage()
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.click(screen.getByTestId('vacancy-sheet-cancel'))
    await waitFor(() => expect(screen.queryByTestId('vacancy-form-title')).toBeNull())
    await press(V_DRAFT, 'edit')
    expect(title()).toHaveValue('Draft one')
  })

  it('unsaved text: cancel asks, and the text survives «back»', async () => {
    await openPage()
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.change(title(), { target: { value: 'Typed' } })
    fireEvent.click(screen.getByTestId('vacancy-sheet-cancel'))
    fireEvent.click(await screen.findByTestId('form-discard-back'))
    expect(title()).toHaveValue('Typed')
    fireEvent.click(screen.getByTestId('vacancy-sheet-cancel'))
    fireEvent.click(await screen.findByTestId('form-discard-act'))
    await waitFor(() => expect(screen.queryByTestId('vacancy-form-title')).toBeNull())
  })

  it('another device class keeps what was typed and asks the server nothing', async () => {
    const { rerender } = await openPage(ALL, 'mobile')
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.change(title(), { target: { value: 'Typed' } })
    for (const device of ['desktop', 'mobile']) {
      env.device = device
      rerender(<VacanciesListPage />)
      expect(title()).toHaveValue('Typed')
    }
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('says which form was left with text in it, and which was not', async () => {
    await openPage()
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.change(title(), { target: { value: 'Typed' } })
    fireEvent.click(screen.getByTestId('vacancy-sheet-cancel'))
    fireEvent.click(await screen.findByTestId('form-discard-act'))
    await waitFor(() =>
      expect(env.form).toHaveBeenLastCalledWith('vacancy', { open: false, isDirty: true }),
    )
  })

  const row = (id: string) => screen.getByTestId(`vacancy-card-${id}`)

  it('the row of the open form is marked', async () => {
    await openPage()
    await press(V_DRAFT, 'edit')
    expect(row(V_DRAFT)).toHaveAttribute('aria-current', 'true')
    expect(row(V_PUB)).not.toHaveAttribute('aria-current')
    fireEvent.click(screen.getByTestId('vacancy-sheet-cancel'))
    await waitFor(() => expect(row(V_DRAFT)).not.toHaveAttribute('aria-current'))
  })

  /** Beside a docked form the page stays in use; here the form is modal, so its page is pressed by hand. */
  const editAnother = async (id: string) => {
    fireEvent.keyDown(screen.getByTestId(`vacancy-more-${id}`), { key: 'Enter' })
    fireEvent.click(await screen.findByTestId(`vacancy-edit-${id}`))
  }

  it('the vacancy that is open already is not opened again', async () => {
    await openPage()
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.change(title(), { target: { value: 'Typed' } })
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    expect(screen.queryByTestId('form-discard')).toBeNull()
    expect(title()).toHaveValue('Typed')
  })

  it('another vacancy takes the place of an untouched form at once', async () => {
    await openPage()
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    await editAnother(V_DRAFT)
    await waitFor(() => expect(title()).toHaveValue('Draft one'))
    expect(screen.queryByTestId('form-discard')).toBeNull()
  })

  it('another vacancy asks before it takes the place of typed text', async () => {
    await openPage()
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.change(title(), { target: { value: 'Typed' } })
    await editAnother(V_DRAFT)
    fireEvent.click(await screen.findByTestId('form-discard-back'))
    await waitFor(() => expect(screen.queryByTestId('form-discard')).toBeNull())
    expect(title()).toHaveValue('Typed')
    await editAnother(V_DRAFT)
    fireEvent.click(await screen.findByTestId('form-discard-act'))
    await waitFor(() => expect(title()).toHaveValue('Draft one'))
    expect(screen.queryByTestId('form-discard')).toBeNull()
  })

  it('a save on its way is not left for another vacancy', async () => {
    await openPage()
    await press(V_DRAFT, 'edit')
    fireEvent.change(title(), { target: { value: 'Renamed' } })
    const call = held(async () => ({ data: { ...DRAFT, title: 'Renamed' } }))
    api.patch.mockImplementationOnce(call.answer)
    fireEvent.click(screen.getByTestId('vacancy-sheet-submit'))
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    expect(screen.queryByTestId('form-discard')).toBeNull()
    expect(title()).toHaveValue('Renamed')
    call.release()
    await waitFor(() => expect(screen.queryByTestId('vacancy-form-title')).toBeNull())
  })

  describe('typed text thrown away while the vacancy is checked before the save', () => {
    const saveSlowly = async (reply: () => Promise<{ data: unknown }>) => {
      await openPage()
      await press(V_DRAFT, 'edit')
      fireEvent.change(title(), { target: { value: 'Thrown away' } })
      const read = held(reply)
      api.get.mockImplementationOnce(read.answer)
      fireEvent.click(screen.getByTestId('vacancy-sheet-submit'))
      await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
      return read
    }
    const nothingSent = () => {
      expect(api.patch).not.toHaveBeenCalled()
      expect(env.snackbar).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    }

    it.each([
      ['the newest text', async () => ({ data: ALL })],
      ['a failure', () => Promise.reject(noAnswer())],
    ])('for another vacancy: %s sends nothing', async (_, reply) => {
      const read = await saveSlowly(reply)
      await editAnother(V_PUB)
      fireEvent.click(await screen.findByTestId('form-discard-act'))
      await waitFor(() => expect(title()).toHaveValue('Public one'))
      await act(async () => read.release())
      nothingSent()
      expect(title()).toHaveValue('Public one')
    })

    it('for another page: nothing is sent', async () => {
      const read = await saveSlowly(async () => ({ data: ALL }))
      const proceed = vi.fn()
      act(() => {
        env.leave = { status: 'blocked', proceed }
        env.onLeave()
      })
      fireEvent.click(await screen.findByTestId('form-discard-act'))
      expect(proceed).toHaveBeenCalled()
      await act(async () => read.release())
      nothingSent()
    })
  })

  it('a check that ends late does not close the form opened since', async () => {
    await openPage()
    await press(V_DRAFT, 'edit')
    fireEvent.change(title(), { target: { value: 'Renamed' } })
    api.patch.mockImplementationOnce(async () => {
      server.vacancies = [{ ...DRAFT, title: 'Renamed' }]
      throw noAnswer()
    })
    fireEvent.click(screen.getByTestId('vacancy-sheet-submit'))
    // The form says it itself, so the page does not.
    const [notice, ...more] = await screen.findAllByTestId('write-unanswered')
    expect(more).toEqual([])
    const list = held(async () => ({ data: server.vacancies }))
    api.get.mockImplementationOnce(list.answer)
    fireEvent.click(within(notice!).getByRole('button', { name: 'Перевірити' }))
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    fireEvent.click(await screen.findByTestId('form-discard-act'))
    await waitFor(() => expect(title()).toHaveValue(''))
    await act(async () => list.release())
    await waitFor(() => expect(row(V_DRAFT)).toHaveTextContent('Renamed'))
    expect(title()).toHaveValue('')
  })

  it('before the account is known the page waits', () => {
    const { user } = env
    env.user = null
    env.device = 'desktop'
    resetServer(ALL)
    renderWithClient(<VacanciesListPage />)
    expect(screen.getByTestId('vacancies-page')).toHaveAttribute('aria-busy', 'true')
    env.user = user
  })

  it('another account starts with its own page', async () => {
    const { rerender } = await openPage()
    fireEvent.click(screen.getByTestId('vacancy-create-button'))
    expect(screen.getByTestId('vacancy-form-title')).toBeInTheDocument()
    env.user = { id: 'hr-1', role: 'HR' }
    rerender(<VacanciesListPage />)
    expect(screen.queryByTestId('vacancy-form-title')).toBeNull()
    env.user = { id: 'admin-1', role: 'ADMIN' }
  })
})

describe('a control that goes with its own press leaves the focus on the page', () => {
  const page = () => screen.getByTestId('vacancies-page')

  it('«show all»', async () => {
    await openPage([DRAFT])
    fireEvent.click(within(chip('CLOSED')).getByRole('radio'))
    await userEvent.click(screen.getByRole('button', { name: 'Показати всі' }))
    expect(page()).toHaveFocus()
  })

  it('a retry that succeeds, of the first load and of a refresh', async () => {
    env.device = 'desktop'
    resetServer(ALL)
    api.get.mockRejectedValueOnce(refusal(500))
    const { client } = renderWithClient(<VacanciesListPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    await screen.findByTestId('vacancies-list')
    expect(page()).toHaveFocus()
    api.get.mockRejectedValueOnce(refusal(500))
    void client.refetchQueries()
    await userEvent.click(await screen.findByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).toBeNull())
    expect(page()).toHaveFocus()
  })

  it('a check that settles the write', async () => {
    await openPage()
    api.patch.mockImplementationOnce(async () => {
      server.vacancies = [{ ...PUBLISHED, status: 'CLOSED' }]
      throw noAnswer()
    })
    await press(V_PUB, 'close')
    await userEvent.click(await screen.findByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(screen.queryByTestId('write-unanswered')).toBeNull())
    expect(page()).toHaveFocus()
  })

  it('the focus the person moved meanwhile is theirs', async () => {
    await openPage([DRAFT])
    fireEvent.click(within(chip('CLOSED')).getByRole('radio'))
    const all = screen.getByRole('button', { name: 'Показати всі' })
    all.focus()
    const create = screen.getByTestId('vacancy-create-button')
    create.focus()
    fireEvent.click(all)
    expect(create).toHaveFocus()
  })
})
