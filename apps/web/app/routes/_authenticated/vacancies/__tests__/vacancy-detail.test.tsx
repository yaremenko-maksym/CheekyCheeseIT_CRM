import { useSyncExternalStore, type ComponentType } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { Vacancy, VacancyApplication } from '@crm/shared'
import type { DeviceClass } from '@/hooks/use-device-class'
import { VACANCIES_QUERY_KEY, applicationsQueryKey } from '@/hooks/use-vacancies'
import { clearWrites } from '@/lib/object-writes'
import { loadCatalog } from '@/test/i18n'
import {
  APP_1,
  APP_2,
  APP_3,
  VAC_1,
  VAC_2,
  api,
  held,
  makeApplication,
  makeVacancy,
  noAnswer,
  refusal,
  renderWithClient,
  resetServer,
  RESUME_URL,
  server,
  setOnline,
  silentRefusal,
} from './fake-api'

const env = vi.hoisted(() => ({
  device: 'desktop' as string,
  docked: false,
  user: { id: 'admin-1', role: 'ADMIN' } as { id: string; role: string } | null,
  tab: undefined as string | undefined,
  navigate: vi.fn(),
  snackbar: vi.fn(),
  undoToast: vi.fn(),
  form: vi.fn(),
  listeners: new Set<() => void>(),
}))

/** The window and the address reach the page through their own hooks, not through its parent. */
const useLive = <T,>(read: () => T): T =>
  useSyncExternalStore((listener) => {
    env.listeners.add(listener)
    return () => env.listeners.delete(listener)
  }, read)
const change = (next: Partial<Pick<typeof env, 'device' | 'docked' | 'tab'>>) =>
  act(() => {
    Object.assign(env, next)
    for (const listener of env.listeners) listener()
  })

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}))
vi.mock('@/lib/axios', async () => ({ api: (await import('./fake-api')).api }))
vi.mock('@/lib/undo-toast', async (original) => ({
  ...(await original<typeof import('@/lib/undo-toast')>()),
  snackbar: env.snackbar,
  undoToast: env.undoToast,
}))
vi.mock('@/lib/telemetry', async (original) => ({
  ...(await original<typeof import('@/lib/telemetry')>()),
  useFormAbandonTracking: (...args: unknown[]) => {
    env.form(...args)
    return { markSubmitted: () => {} }
  },
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: env.user, isLoading: false }) }))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => useLive(() => env.device),
  useMediaQuery: (query: string) => useLive(() => query.includes('1440px') && env.docked),
}))
// The preview's own pipeline is covered in use-resume-blob.test.tsx.
vi.mock('@/hooks/use-resume-blob', () => ({
  useApplicationResumeBlob: () => ({
    blobUrl: null,
    isLoading: false,
    hasError: false,
    isUnsupportedFormat: false,
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => env.navigate,
  useBlocker: () => ({ status: 'idle' }),
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  createFileRoute: () => (options: object) => ({
    ...options,
    useParams: () => ({ vacancyId: VAC_1 }),
    useSearch: () => ({ tab: useLive(() => env.tab) }),
  }),
}))

import { Route } from '../$vacancyId'

const {
  component: Page,
  validateSearch,
  remountDeps,
} = Route as unknown as {
  component: ComponentType
  validateSearch: (search: object) => unknown
  remountDeps: (from: { params: object }) => unknown
}

const PUBLISHED = makeVacancy({
  status: 'PUBLISHED',
  publishedAt: '2026-02-03T10:00:00.000Z',
  applicationsCount: 3,
  descriptionMd: 'Text with a **strong** word.',
  translations: { uk: { title: 'Вигадана роль', description: 'Опис достатньої довжини.' } },
})
const NEW = makeApplication()
const VIEWED = makeApplication({ id: APP_2, fullName: 'Second Person', status: 'VIEWED' })
const GONE = makeApplication({
  id: APP_3,
  fullName: 'Third Person',
  status: 'REJECTED',
  resumeSizeBytes: null,
  telegram: null,
  linkedinUrl: null,
  githubUrl: null,
  coverLetter: null,
})
const ALL = [NEW, VIEWED, GONE]

interface Start {
  vacancy?: Vacancy
  applications?: VacancyApplication[]
  device?: DeviceClass
  tab?: 'details' | 'applications'
}
async function openPage({
  vacancy = PUBLISHED,
  applications = ALL,
  device = 'desktop',
  tab,
}: Start = {}) {
  env.device = device
  env.tab = tab
  resetServer([vacancy], applications)
  const view = renderWithClient(<Page />)
  await screen.findByTestId('vacancy-detail')
  return view
}
const openApplications = async (start: Start = {}) => {
  const view = await openPage({ ...start, tab: 'applications' })
  await screen.findByTestId('applications-list')
  return view
}
const openPanel = async (id = APP_1) => {
  await userEvent.click(screen.getByTestId(`candidate-open-${id}`))
  return screen.findByTestId('application-panel')
}
const pill = (id: string) => screen.getByTestId(`candidate-status-badge-${id}`)
const press = (testId: string) => userEvent.click(screen.getByTestId(testId))
const pick = async (id: string, item: string) => {
  await press(`candidate-more-${id}`)
  await userEvent.click(await screen.findByTestId(item))
}
const gets = (end: string) =>
  api.get.mock.calls.filter(([url]) => (end ? url.endsWith(end) : url === '/vacancies')).length

beforeEach(async () => {
  await loadCatalog('uk')
  clearWrites()
  setOnline(true)
  env.user = { id: 'admin-1', role: 'ADMIN' }
  env.docked = false
  for (const spy of [env.navigate, env.snackbar, env.undoToast, env.form]) spy.mockReset()
  env.navigate.mockResolvedValue(undefined)
  vi.mocked(toast.error).mockReset()
  vi.mocked(toast.success).mockReset()
})

describe('the route', () => {
  it('takes only its own tabs and opens another vacancy as another page', () => {
    expect(validateSearch({ tab: 'applications' })).toEqual({ tab: 'applications' })
    expect(validateSearch({})).toEqual({})
    // An old or mistyped address opens the page, as the queue does.
    expect(validateSearch({ tab: 'anything' })).toEqual({})
    expect(remountDeps({ params: { vacancyId: 'x' } })).toEqual({ vacancyId: 'x' })
  })

  it('draws nothing for a role without vacancies', () => {
    env.user = { id: 'junior', role: 'JUNIOR' }
    resetServer([PUBLISHED])
    renderWithClient(<Page />)
    expect(screen.queryByTestId('vacancy-page')).toBeNull()
  })

  it('before the account is known the page waits', () => {
    env.user = null
    resetServer([PUBLISHED])
    renderWithClient(<Page />)
    expect(screen.getByTestId('vacancy-page')).toHaveAttribute('aria-busy', 'true')
  })
})

describe('loading and failures', () => {
  it('a skeleton while it loads, then the page, never «not found» in between', async () => {
    env.device = 'desktop'
    env.tab = undefined
    resetServer([PUBLISHED], ALL)
    const list = held(async () => ({ data: [PUBLISHED] }))
    api.get.mockImplementation((url) =>
      url === '/vacancies' ? list.answer() : Promise.resolve({ data: ALL }),
    )
    renderWithClient(<Page />)
    expect(screen.getByTestId('vacancy-page')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Завантаження вакансії')
    expect(screen.queryByTestId('vacancy-detail-skeleton')).toBeNull()
    expect(await screen.findByTestId('vacancy-detail-skeleton')).toBeInTheDocument()
    expect(screen.queryByTestId('vacancy-not-found')).toBeNull()
    list.release()
    expect(await screen.findByTestId('vacancy-detail')).toBeInTheDocument()
    expect(env.navigate).not.toHaveBeenCalled()
    expect(screen.getByTestId('vacancy-page')).toHaveAttribute('aria-busy', 'false')
    // a script can put the focus on it, and Tab passes it by
    expect(screen.getByTestId('vacancy-page')).toHaveAttribute('tabindex', '-1')
    expect(screen.queryByText('Завантаження вакансії')).toBeNull()
  })

  it('a vacancy that is not there says so, with the way to the list', async () => {
    resetServer([makeVacancy({ id: VAC_2 })])
    renderWithClient(<Page />)
    const missing = await screen.findByTestId('vacancy-not-found')
    expect(missing).toHaveTextContent('Вакансію не знайдено')
    expect(within(missing).getByRole('link', { name: 'До всіх вакансій' })).toHaveAttribute(
      'href',
      '/vacancies',
    )
  })

  it('a failed load is not «not found», and Retry reads again', async () => {
    env.tab = undefined
    resetServer([PUBLISHED], ALL)
    api.get.mockRejectedValue(refusal(500))
    renderWithClient(<Page />)
    const failure = await screen.findByTestId('vacancy-load-failure')
    expect(failure).toHaveTextContent('Не вдалося завантажити вакансію')
    expect(screen.queryByTestId('vacancy-not-found')).toBeNull()
    resetServer([PUBLISHED], ALL)
    const list = held(async () => ({ data: [PUBLISHED] }))
    api.get.mockImplementationOnce(list.answer)
    const again = within(failure).getByRole('button', { name: 'Повторити' })
    await userEvent.click(again)
    // The failure stays with its busy button until there is something to show.
    await waitFor(() => expect(again).toHaveAttribute('aria-busy', 'true'))
    expect(failure).toBeInTheDocument()
    list.release()
    expect(await screen.findByTestId('vacancy-detail')).toBeInTheDocument()
  })

  it('a refusal says that there is no access and shows nothing kept from before', async () => {
    const { client } = await openPage()
    api.get.mockRejectedValue(refusal(403))
    await act(() => client.invalidateQueries({ queryKey: VACANCIES_QUERY_KEY }))
    expect(await screen.findByText('Немає доступу')).toBeInTheDocument()
    expect(screen.queryByTestId('vacancy-detail')).toBeNull()
  })

  it.each(['/vacancies', `/vacancies/${VAC_1}/applications`])(
    'a failed refresh of %s keeps the page and reads both again on Retry',
    async (broken) => {
      const { client } = await openApplications()
      const real = api.get.getMockImplementation()!
      api.get.mockImplementation((url) =>
        url === broken ? Promise.reject(refusal(500)) : real(url),
      )
      await act(() => client.invalidateQueries({ queryKey: VACANCIES_QUERY_KEY }))
      const notice = await screen.findByTestId('stale-notice')
      expect(screen.getByTestId('applications-list')).toBeInTheDocument()
      const again = within(notice).getByRole('button', { name: 'Повторити' })
      expect(again).not.toHaveAttribute('aria-busy')
      const answer = held(() => real(broken))
      api.get
        .mockClear()
        .mockImplementation((url) => (url === broken ? answer.answer() : real(url)))
      await userEvent.click(again)
      // Busy until the slower of the two is there.
      await act(async () => {})
      expect(again).toHaveAttribute('aria-busy', 'true')
      answer.release()
      await waitFor(() => expect(screen.queryByTestId('stale-notice')).toBeNull())
      expect([gets(''), gets('/applications')]).toEqual([1, 1])
    },
  )

  it('offline it says that the data is the saved one', async () => {
    await openPage()
    act(() => setOnline(false))
    expect(screen.getByTestId('offline-notice')).toHaveTextContent(
      'Немає з’єднання. Показуємо збережені дані.',
    )
  })
})

describe('the title block', () => {
  it('title, status, domain, salary and the page on the site', async () => {
    await openPage()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(PUBLISHED.title)
    expect(screen.getByTestId('vacancy-detail-status-badge')).toHaveTextContent('Опублікована')
    const link = screen.getByRole('link', { name: 'На сайті' })
    expect(link).toHaveAttribute(
      'href',
      expect.stringMatching(/^https?:\/\/[^/]+\/careers\/senior-react-developer$/),
    )
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveTextContent('На сайті')
  })

  it('on a phone the site link is an icon that keeps its name', async () => {
    await openPage({ device: 'mobile' })
    const link = screen.getByRole('link', { name: 'На сайті' })
    expect(link).toHaveTextContent('')
  })

  it('a draft has no page on the site until it is published', async () => {
    const { client } = await openPage({ vacancy: makeVacancy() })
    expect(screen.queryByTestId('vacancy-view-on-site')).toBeNull()
    act(() => {
      client.setQueryData(VACANCIES_QUERY_KEY, [makeVacancy({ status: 'PUBLISHED' })])
    })
    expect(await screen.findByTestId('vacancy-view-on-site')).toBeInTheDocument()
  })

  it('closes at once from the menu, and the undo publishes again', async () => {
    await openPage()
    await press(`vacancy-more-${VAC_1}`)
    await userEvent.click(await screen.findByTestId(`vacancy-close-${VAC_1}`))
    await waitFor(() =>
      expect(screen.getByTestId('vacancy-detail-status-badge')).toHaveTextContent('Закрита'),
    )
    expect(screen.queryByTestId(`vacancy-edit-${VAC_1}`)).toBeNull()
    await act(() => env.undoToast.mock.calls[0]![0].undo())
    await waitFor(() =>
      expect(screen.getByTestId('vacancy-detail-status-badge')).toHaveTextContent('Опублікована'),
    )
  })

  it('while a status is on its way the menu is busy and nothing else is sent', async () => {
    await openPage()
    const call = held(async () => ({ data: { ...PUBLISHED, status: 'CLOSED' as const } }))
    api.patch.mockImplementationOnce(call.answer)
    await press(`vacancy-more-${VAC_1}`)
    await userEvent.click(await screen.findByTestId(`vacancy-close-${VAC_1}`))
    await waitFor(() =>
      expect(screen.getByTestId(`vacancy-more-${VAC_1}`)).toHaveAttribute('aria-busy', 'true'),
    )
    expect(screen.getByTestId('vacancy-detail-delete')).toHaveAttribute('aria-disabled', 'true')
    call.release()
    await waitFor(() =>
      expect(screen.getByTestId(`vacancy-more-${VAC_1}`)).not.toHaveAttribute('aria-busy'),
    )
  })

  it('a status without an answer is told once and settled by reading', async () => {
    await openPage()
    api.patch.mockRejectedValueOnce(noAnswer())
    await press(`vacancy-more-${VAC_1}`)
    await userEvent.click(await screen.findByTestId(`vacancy-close-${VAC_1}`))
    const notice = await screen.findByTestId('write-unanswered')
    server.vacancies = [{ ...PUBLISHED, status: 'CLOSED' }]
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(screen.queryByTestId('write-unanswered')).toBeNull())
    expect(api.patch).toHaveBeenCalledTimes(1)
  })
})

describe('«Деталі»', () => {
  const rows = (name: string) => {
    const region = within(screen.getByRole('region', { name }))
    const values = region.getAllByRole('definition').map((node) => node.textContent)
    return region.getAllByRole('term').map((node, i) => [node.textContent, values[i]])
  }

  it('the facts, the rendered text and a row for every language of the site', async () => {
    await openPage()
    const facts = rows('Основне')
    expect(facts.map(([label]) => label)).toEqual([
      'Напрям',
      'Рівень',
      'Зайнятість',
      'Локація',
      'Зарплата',
      'Опубліковано',
      'Відгуків',
    ])
    expect(facts[0]![1]).toBe('AI')
    expect(facts[1]![1]).toBe('Senior')
    expect(facts[2]![1]).toBe('Повна зайнятість')
    expect(facts[3]![1]).toBe('Remote')
    expect(facts[5]![1]).toContain('2026')
    expect(facts[6]![1]).toBe('3')
    expect(within(screen.getByTestId('vacancy-description')).getByText('strong').tagName).toBe(
      'STRONG',
    )
    expect(rows('Переклади')).toEqual([
      ['Англійська', 'Готово'],
      ['Українська', 'Готово'],
      ['Російська', 'Немає перекладу'],
      ['Іспанська', 'Немає перекладу'],
      ['Португальська', 'Немає перекладу'],
    ])
  })

  it('a draft without translations has the day it was written instead', async () => {
    await openPage({ vacancy: makeVacancy() })
    expect(rows('Основне').map(([label]) => label)).toContain('Створено')
    expect(rows('Переклади').filter(([, value]) => value === 'Готово')).toHaveLength(1)
  })

  it('says why a vacancy cannot be deleted', async () => {
    await openPage()
    const button = screen.getByTestId('vacancy-detail-delete')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Опубліковану вакансію потрібно спочатку закрити')
    await userEvent.click(button)
    expect(screen.queryByTestId('vacancy-delete-dialog')).toBeNull()
  })

  it('asks, deletes once and goes to the list without «not found» on the way', async () => {
    await openPage({ vacancy: makeVacancy(), applications: [] })
    expect(screen.getByTestId('vacancy-detail-delete')).not.toHaveAccessibleDescription()
    await press('vacancy-detail-delete')
    expect(api.delete).not.toHaveBeenCalled()
    await press(`vacancy-delete-confirm-${VAC_1}`)
    await waitFor(() => expect(env.navigate).toHaveBeenCalledWith({ to: '/vacancies' }))
    expect(api.delete).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('vacancy-not-found')).toBeNull()
  })

  it('after a delete the focus goes to the title of the list, once the list is there', async () => {
    const title = document.createElement('h1')
    title.id = 'vacancies-title'
    title.tabIndex = -1
    env.navigate.mockImplementation(async () => void document.body.append(title))
    await openPage({ vacancy: makeVacancy(), applications: [] })
    await press('vacancy-detail-delete')
    await press(`vacancy-delete-confirm-${VAC_1}`)
    await waitFor(() => expect(title).toHaveFocus())
    title.remove()
  })
})

/** What the docked panel takes from the page beside it. */
const taken = () => document.documentElement.style.getPropertyValue('--dock-inset')

describe('the tabs', () => {
  it('live in the address, so a link and Back meet the same tab', async () => {
    await openPage()
    const tabs = within(screen.getByRole('tablist', { name: 'Розділи вакансії' }))
    expect(tabs.getAllByRole('tab')).toEqual([
      screen.getByTestId('vacancy-tab-details'),
      screen.getByTestId('vacancy-tab-applications'),
    ])
    expect(screen.getByRole('tab', { name: 'Деталі' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(screen.getByRole('tab', { name: 'Відгуки 3' }))
    expect(env.navigate).toHaveBeenLastCalledWith({
      to: '/vacancies/$vacancyId',
      params: { vacancyId: VAC_1 },
      search: { tab: 'applications' },
      replace: true,
    })
    expect(gets('/applications')).toBe(1)
  })

  it('«Деталі» is the address without a tab', async () => {
    await openApplications()
    expect(screen.queryByTestId('vacancy-read-view')).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Деталі' }))
    expect(env.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ search: {} }))
  })

  it('another tab closes the application', async () => {
    env.docked = true
    await openApplications()
    await openPanel()
    change({ tab: 'details' })
    await waitFor(() => expect(screen.queryByTestId('application-panel')).toBeNull())
    change({ tab: 'applications' })
    expect(await screen.findByTestId('application-panel')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Деталі' }))
    await waitFor(() => expect(screen.queryByTestId('application-panel')).toBeNull())
  })
})

describe('«Відгуки»', () => {
  const chip = (value: string) => screen.getByTestId(`applications-status-filter-${value}`)

  it.each(['desktop', 'tablet', 'mobile'] as const)(
    '%s: rows and the counts of each status',
    async (device) => {
      await openApplications({ device })
      expect(screen.getByRole('radiogroup', { name: 'Фільтр відгуків за статусом' })).toBe(
        screen.getByTestId('applications-status-filter'),
      )
      expect(chip('ALL')).toHaveTextContent('Усі3')
      expect(chip('NEW')).toHaveTextContent('Нові1')
      expect(chip('VIEWED')).toHaveTextContent('Переглянуті1')
      expect(chip('REJECTED')).toHaveTextContent('Відмова1')
      expect([APP_1, APP_2, APP_3].map((id) => pill(id).textContent)).toEqual([
        'Новий',
        'Переглянуто',
        'Відмова',
      ])
      expect(
        within(screen.getByTestId(`candidate-card-${APP_1}`)).getByText('03.02.2026'),
      ).toBeInTheDocument()
    },
  )

  it('the table names the state of the file; a phone row has the initials', async () => {
    await openApplications()
    const row = (id: string) => screen.getByTestId(`candidate-card-${id}`)
    expect(screen.getByRole('table', { name: 'Відгуки' })).toBe(
      screen.getByTestId('applications-list'),
    )
    expect(screen.getAllByRole('row')).toHaveLength(4)
    expect(row(APP_1)).toHaveTextContent('PDF')
    expect(row(APP_1)).toHaveTextContent('olena@example.com')
    expect(row(APP_3)).toHaveTextContent('Видалено')
    change({ device: 'mobile' })
    expect(row(APP_1)).toHaveTextContent('ОВ')
    expect(gets('/applications')).toBe(1)
  })

  it('a phone row has two letters of a longer name and opens the application', async () => {
    await openApplications({
      device: 'mobile',
      applications: [makeApplication({ fullName: 'Анна Марія Третя' })],
    })
    expect(
      within(screen.getByTestId(`candidate-card-${APP_1}`)).getByText('АМ'),
    ).toBeInTheDocument()
    await openPanel()
    expect(screen.getByRole('dialog', { name: 'Відгук' })).toBeInTheDocument()
  })

  it('a filter shows its rows, announces them and starts from the first', async () => {
    await openApplications()
    const scroller = screen.getByTestId('applications-scroller')
    scroller.scrollTop = 50
    expect(screen.getByRole('status')).toHaveTextContent('Усі. Показано відгуків: 3.')
    await userEvent.click(chip('VIEWED'))
    expect(screen.getByTestId(`candidate-card-${APP_2}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`candidate-card-${APP_1}`)).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Переглянуті. Показано відгуків: 1.')
    expect(scroller.scrollTop).toBe(0)
  })

  it('a status nobody has offers the whole list back', async () => {
    await openApplications({ applications: [NEW] })
    await userEvent.click(chip('REJECTED'))
    const empty = screen.getByTestId('applications-filtered-empty')
    expect(empty).toHaveTextContent('Немає відгуків із таким статусом')
    await userEvent.click(within(empty).getByRole('button', { name: 'Показати всі' }))
    expect(screen.getByTestId(`candidate-card-${APP_1}`)).toBeInTheDocument()
  })

  it('no applications: says where they come from and links to the site', async () => {
    await openPage({ applications: [], tab: 'applications' })
    const empty = await screen.findByTestId('applications-empty-state')
    expect(empty).toHaveTextContent('Поки немає відгуків')
    expect(within(empty).getByRole('link', { name: 'На сайті' })).toHaveAttribute(
      'href',
      expect.stringContaining('/careers/'),
    )
  })

  it('a draft has no link there', async () => {
    await openPage({ vacancy: makeVacancy(), applications: [], tab: 'applications' })
    expect(
      within(await screen.findByTestId('applications-empty-state')).queryByRole('link'),
    ).toBeNull()
  })

  it.each([
    ['desktop', 'TABLE'],
    ['mobile', 'DIV'],
  ] as const)('%s: loading, a failure and a retry have their own looks', async (device, tag) => {
    const drawn = (skeleton: HTMLElement) =>
      tag === 'DIV'
        ? within(skeleton).getAllByTestId('skeleton-row').length
        : within(skeleton).getAllByRole('row', { hidden: true }).length - 1
    env.device = device
    env.tab = 'applications'
    resetServer([PUBLISHED], ALL)
    const real = api.get.getMockImplementation()!
    const list = held(() => Promise.reject(refusal(500)))
    api.get.mockImplementation((url) => (url === '/vacancies' ? real(url) : list.answer()))
    renderWithClient(<Page />)
    const skeleton = await screen.findByTestId('applications-skeleton')
    expect(skeleton.tagName).toBe(tag)
    // Five rows to look at and none to read.
    expect(drawn(skeleton)).toBe(5)
    expect(within(skeleton).queryAllByRole('cell')).toEqual([])
    expect(screen.getByTestId('applications-tab')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Завантаження відгуків')
    expect(chip('ALL')).toHaveTextContent(/^Усі$/)
    list.release()
    const failure = await screen.findByTestId('applications-load-failure')
    expect(failure).toHaveTextContent('Не вдалося завантажити відгуки')
    expect(screen.queryByTestId('applications-empty-state')).toBeNull()
    expect(screen.queryByTestId('stale-notice')).toBeNull()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    const second = held(async () => ({ data: ALL }))
    api.get.mockImplementation((url) => (url === '/vacancies' ? real(url) : second.answer()))
    const again = within(failure).getByRole('button', { name: 'Повторити' })
    await userEvent.click(again)
    await waitFor(() => expect(again).toHaveAttribute('aria-busy', 'true'))
    expect(failure).toBeInTheDocument()
    second.release()
    expect(await screen.findByTestId('applications-list')).toBeInTheDocument()
  })

  it('a refusal takes the rows and the open application away', async () => {
    env.docked = true
    const { client } = await openApplications()
    await openPanel()
    const real = api.get.getMockImplementation()!
    api.get.mockImplementation((url) =>
      url === '/vacancies' ? real(url) : Promise.reject(refusal(403)),
    )
    await act(() => client.invalidateQueries({ queryKey: applicationsQueryKey(VAC_1) }))
    expect(await screen.findByText('Немає доступу')).toBeInTheDocument()
    expect(screen.queryByTestId('applications-list')).toBeNull()
    await waitFor(() => expect(screen.queryByTestId('application-panel')).toBeNull())
    expect(screen.queryByTestId('stale-notice')).toBeNull()
  })
})

describe('an application', () => {
  it('opens from its name, from its row, and not from its menu', async () => {
    env.docked = true
    await openApplications()
    const row = screen.getByTestId(`candidate-card-${APP_2}`)
    await press(`candidate-more-${APP_2}`)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('application-panel')).toBeNull()
    fireEvent.click(within(row).getByText('PDF'))
    const panel = await screen.findByTestId('application-panel')
    expect(within(panel).getByRole('heading', { name: 'Second Person' })).toBeInTheDocument()
    expect(row).toHaveAttribute('aria-current', 'true')
    await openPanel(APP_1)
    expect(row).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('heading', { name: NEW.fullName })).toBeInTheDocument()
  })

  it('is as fresh as the list, and the page makes room for it while it is open', async () => {
    env.docked = true
    const { client } = await openApplications()
    expect(taken()).toBe('')
    await openPanel()
    expect(taken()).toBe('480px')
    server.applications = [{ ...NEW, fullName: 'Renamed Person' }, VIEWED, GONE]
    await act(() => client.invalidateQueries({ queryKey: applicationsQueryKey(VAC_1) }))
    expect(await screen.findByRole('heading', { name: 'Renamed Person' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Закрити/ }))
    await waitFor(() => expect(taken()).toBe(''))
  })

  it('closes on its own control', async () => {
    await openApplications()
    await openPanel()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('application-panel')).toBeNull())
  })

  it('contacts: links only to addresses that were checked', async () => {
    await openApplications()
    const panel = within(await openPanel())
    expect(panel.getAllByRole('term').map((node) => node.textContent)).toEqual([
      'Email',
      'Telegram',
      'LinkedIn',
      'GitHub',
      'Отримано',
    ])
    expect(panel.getByRole('link', { name: 'olena@example.com' })).toHaveAttribute(
      'href',
      'mailto:olena@example.com',
    )
    expect(panel.getByRole('link', { name: 'olena@example.com' })).not.toHaveAttribute('target')
    const telegram = panel.getByTestId('candidate-telegram-link')
    expect(telegram).toHaveAttribute('href', 'https://t.me/olena_example')
    expect(telegram).toHaveAttribute('target', '_blank')
    expect(telegram).toHaveAttribute('rel', 'noopener noreferrer')
    expect(panel.getByRole('link', { name: 'linkedin.com/in/olena-example' })).toHaveAttribute(
      'href',
      NEW.linkedinUrl,
    )
    expect(panel.getByRole('link', { name: 'github.com/olena-example' })).toHaveAttribute(
      'href',
      NEW.githubUrl,
    )
    expect(panel.getByText('Invented cover letter.')).toBeInTheDocument()
  })

  it('an address is shown without its scheme, a text around one as it was typed', async () => {
    const odd = makeApplication({
      linkedinUrl: 'http://www.linkedin.com/in/odd/',
      githubUrl: 'mine: https://github.com/odd',
    })
    await openApplications({ applications: [odd] })
    const panel = within(await openPanel())
    expect(panel.getByRole('link', { name: 'linkedin.com/in/odd' })).toBeInTheDocument()
    expect(panel.getByText('mine: https://github.com/odd')).toBeInTheDocument()
  })

  it('free text and a script address stay plain text', async () => {
    const bad = makeApplication({
      telegram: 'write me by mail',
      githubUrl: 'javascript:alert(1)',
      linkedinUrl: 'javascript:alert(2)',
    })
    await openApplications({ applications: [bad] })
    const panel = within(await openPanel())
    expect(panel.getByText('write me by mail')).toBeInTheDocument()
    expect(panel.getByText('javascript:alert(1)')).toBeInTheDocument()
    expect(panel.getAllByRole('link')).toHaveLength(1)
  })

  it('no contacts, no letter and no file: no empty rows, and the reason', async () => {
    await openApplications()
    const panel = within(await openPanel(APP_3))
    expect(panel.getAllByRole('term').map((node) => node.textContent)).toEqual([
      'Email',
      'Отримано',
    ])
    expect(panel.queryByText('Супровідний лист')).toBeNull()
    expect(panel.getByTestId(`candidate-resume-purged-${APP_3}`)).toHaveTextContent(
      'Файл видалено: минув термін зберігання 180 днів.',
    )
    expect(panel.queryByTestId(`candidate-download-${APP_3}`)).toBeNull()
  })

  it('previews the resume', async () => {
    await openApplications()
    await openPanel()
    expect(screen.queryByTestId('resume-preview-dialog')).toBeNull()
    await press(`candidate-preview-${APP_1}`)
    expect(screen.getByTestId('resume-preview-title')).toHaveTextContent('Резюме: Олена Вигадана')
    await press('resume-preview-close')
    await waitFor(() => expect(screen.queryByTestId('resume-preview-dialog')).toBeNull())
  })
})

describe('the status of an application', () => {
  it('saves at once from the panel, shows it on the way, and has a way back', async () => {
    env.docked = true
    await openApplications()
    await openPanel()
    const real = api.patch.getMockImplementation()!
    const call = held(async () => {})
    api.patch.mockImplementationOnce((url, dto) => call.answer().then(() => real(url, dto)))
    const toggle = within(screen.getByRole('radiogroup', { name: 'Статус відгуку' }))
    const panel = screen.getByTestId('application-panel')
    expect(panel).not.toHaveAttribute('aria-busy')
    await press(`candidate-status-${APP_1}-VIEWED`)
    expect(toggle.getByRole('radio', { name: 'Переглянуто' })).toBeChecked()
    expect(pill(APP_1)).toHaveTextContent('Переглянуто')
    expect(panel).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: `Дії: ${NEW.fullName}` })).toHaveAttribute(
      'aria-busy',
      'true',
    )
    expect(screen.getByTestId(`candidate-more-${APP_2}`)).not.toHaveAttribute('aria-busy')
    // One write at a time.
    await press(`candidate-status-${APP_1}-REJECTED`)
    expect(toggle.getByRole('radio', { name: 'Переглянуто' })).toBeChecked()
    call.release()
    await waitFor(() => expect(env.undoToast).toHaveBeenCalledTimes(1))
    expect(api.patch.mock.calls).toEqual([
      [`/vacancies/${VAC_1}/applications/${APP_1}`, { status: 'VIEWED' }],
    ])
    await act(() => env.undoToast.mock.calls[0]![0].undo())
    expect(api.patch).toHaveBeenLastCalledWith(`/vacancies/${VAC_1}/applications/${APP_1}`, {
      status: 'NEW',
    })
    await waitFor(() => expect(pill(APP_1)).toHaveTextContent('Новий'))
  })

  it('from the row menu, and the same status sends nothing', async () => {
    await openApplications()
    await press(`candidate-more-${APP_1}`)
    expect(await screen.findByRole('group', { name: 'Статус відгуку' })).toBeInTheDocument()
    await press(`candidate-set-NEW-${APP_1}`)
    expect(api.patch).not.toHaveBeenCalled()
    await pick(APP_1, `candidate-set-REJECTED-${APP_1}`)
    await waitFor(() => expect(pill(APP_1)).toHaveTextContent('Відмова'))
    expect(api.patch).toHaveBeenCalledTimes(1)
  })

  it('reads the list and the vacancy again after it, and nothing deeper', async () => {
    await openApplications()
    api.get.mockClear()
    await pick(APP_1, `candidate-set-VIEWED-${APP_1}`)
    await waitFor(() => expect([gets(''), gets('/applications')]).toEqual([1, 1]))
  })

  it('the undo does not write over what somebody else has set meanwhile', async () => {
    await openApplications()
    await pick(APP_1, `candidate-set-VIEWED-${APP_1}`)
    await waitFor(() => expect(env.undoToast).toHaveBeenCalled())
    await waitFor(() => expect(pill(APP_1)).toHaveTextContent('Переглянуто'))
    server.applications = [{ ...NEW, status: 'REJECTED' }]
    api.patch.mockClear()
    await act(() => env.undoToast.mock.calls[0]![0].undo())
    expect(api.patch).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Статус відгуку вже змінили. Нічого не надіслано.')
    // The page shows what the undo has found.
    await waitFor(() => expect(pill(APP_1)).toHaveTextContent('Відмова'))
  })

  it('a refused one goes back to the old status and says so', async () => {
    await openApplications()
    api.patch.mockRejectedValueOnce(silentRefusal())
    await pick(APP_1, `candidate-set-VIEWED-${APP_1}`)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося змінити статус відгуку. Спробуйте ще раз.',
      ),
    )
    expect(pill(APP_1)).toHaveTextContent('Новий')
    expect(env.undoToast).not.toHaveBeenCalled()
  })

  it('offline nothing is sent, now or later', async () => {
    await openApplications()
    act(() => setOnline(false))
    await pick(APP_1, `candidate-set-VIEWED-${APP_1}`)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Немає з’єднання. Нічого не надіслано.'),
    )
    act(() => setOnline(true))
    expect(pill(APP_1)).toHaveTextContent('Новий')
    expect(api.patch).not.toHaveBeenCalled()
  })

  it.each([
    ['saved', 'VIEWED', 'Зміни збережено'],
    ['lost', 'NEW', undefined],
  ] as const)('without an answer: %s is found out by reading', async (_, onServer, success) => {
    env.docked = true
    await openApplications()
    api.patch.mockRejectedValueOnce(noAnswer())
    await pick(APP_1, `candidate-set-VIEWED-${APP_1}`)
    const notice = await screen.findByTestId('write-unanswered')
    expect(notice).toHaveTextContent(NEW.fullName)
    expect(screen.getByTestId(`candidate-more-${APP_1}`)).toHaveAttribute('aria-disabled', 'true')
    // The menu stays shut until it is settled.
    await press(`candidate-more-${APP_1}`)
    expect(screen.queryByTestId(`candidate-set-VIEWED-${APP_1}`)).toBeNull()
    // Beside another application the page still says it.
    await openPanel(APP_2)
    expect(screen.getAllByTestId('write-unanswered')).toHaveLength(1)
    // The open application says it itself, once.
    const panel = await openPanel()
    expect(screen.getAllByTestId('write-unanswered')).toHaveLength(1)
    expect(screen.getByTestId(`candidate-delete-${APP_1}`)).toHaveAttribute('aria-disabled', 'true')
    server.applications = [{ ...NEW, status: onServer }, VIEWED, GONE]
    await userEvent.click(within(panel).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(vi.mocked(toast.success).mock.calls[0]?.[0]).toBe(success))
    // Not there yet is not «lost»: the server may still be busy with it.
    await waitFor(() =>
      expect(screen.queryAllByTestId('write-unanswered')).toHaveLength(success ? 0 : 1),
    )
    expect(api.patch).toHaveBeenCalledTimes(1)
  })
})

describe('deleting an application', () => {
  it('asks with the facts, deletes once, and the panel closes', async () => {
    await openApplications()
    await openPanel()
    await press(`candidate-delete-${APP_1}`)
    const card = await screen.findByTestId('candidate-delete-dialog')
    expect(card).toHaveTextContent('Відгук і файл резюме буде видалено назавжди.')
    expect(
      within(card)
        .getAllByRole('definition')
        .map((node) => node.textContent),
    ).toEqual([NEW.fullName, '03.02.2026', 'PDF'])
    expect(api.delete).not.toHaveBeenCalled()
    await press(`candidate-delete-confirm-${APP_1}`)
    await waitFor(() => expect(env.snackbar).toHaveBeenCalledTimes(1))
    expect(api.delete.mock.calls).toEqual([[`/vacancies/${VAC_1}/applications/${APP_1}`]])
    await waitFor(() => expect(screen.queryByTestId('application-panel')).toBeNull())
    expect(screen.queryByTestId('candidate-delete-dialog')).toBeNull()
    expect(screen.queryByTestId(`candidate-card-${APP_1}`)).toBeNull()
  })

  it('from the row menu, without a file, and the way back sends nothing', async () => {
    await openApplications()
    await pick(APP_3, `candidate-menu-delete-${APP_3}`)
    const card = await screen.findByTestId('candidate-delete-dialog')
    expect(card).toHaveTextContent('Відгук буде видалено назавжди.')
    expect(card).toHaveTextContent('Видалено')
    await press('candidate-delete-dialog-back')
    await waitFor(() => expect(screen.queryByTestId('candidate-delete-dialog')).toBeNull())
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('waits for the answer with the card open; a refusal keeps the row', async () => {
    await openApplications()
    const call = held(() => Promise.reject(silentRefusal()))
    api.delete.mockImplementationOnce(call.answer)
    await pick(APP_1, `candidate-menu-delete-${APP_1}`)
    await press(`candidate-delete-confirm-${APP_1}`)
    expect(screen.getByTestId(`candidate-delete-confirm-${APP_1}`)).toHaveAttribute(
      'aria-busy',
      'true',
    )
    call.release()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося видалити відгук. Спробуйте ще раз.'),
    )
    await waitFor(() => expect(screen.queryByTestId('candidate-delete-dialog')).toBeNull())
    expect(screen.getByTestId(`candidate-card-${APP_1}`)).toBeInTheDocument()
    expect(env.snackbar).not.toHaveBeenCalled()
  })

  it('without an answer it is checked by reading', async () => {
    await openApplications()
    api.delete.mockRejectedValueOnce(noAnswer())
    await pick(APP_1, `candidate-menu-delete-${APP_1}`)
    await press(`candidate-delete-confirm-${APP_1}`)
    const notice = await screen.findByTestId('write-unanswered')
    server.applications = [VIEWED, GONE]
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Зміни збережено'))
    await waitFor(() => expect(screen.queryByTestId(`candidate-card-${APP_1}`)).toBeNull())
  })

  it.each([
    ['ADMIN', true],
    ['HR', true],
    ['MANAGER', false],
  ])('%s may delete: %s', async (role, may) => {
    env.user = { id: 'viewer', role }
    await openApplications()
    await press(`candidate-more-${APP_1}`)
    expect(await screen.findByTestId(`candidate-set-VIEWED-${APP_1}`)).toBeInTheDocument()
    expect(screen.queryAllByTestId(`candidate-menu-delete-${APP_1}`)).toHaveLength(may ? 1 : 0)
    await userEvent.keyboard('{Escape}')
    await openPanel()
    expect(screen.queryAllByTestId(`candidate-delete-${APP_1}`)).toHaveLength(may ? 1 : 0)
  })
})

describe('the resume file', () => {
  const original = window.location
  beforeEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, href: '' },
    })
  })
  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: original })
  })
  const failed = 'Не вдалося завантажити резюме. Спробуйте ще раз.'
  const EXPIRES = '2026-01-01T00:10:00.000Z'
  const answer = (reply: () => Promise<{ data: unknown }>) => {
    const real = api.get.getMockImplementation()!
    api.get.mockImplementation((url) => (url.endsWith('/resume-url') ? reply() : real(url)))
  }

  it('is fetched by a fresh address in the same window, one request per press', async () => {
    await openApplications()
    await openPanel()
    const call = held(async () => ({ data: { url: RESUME_URL, expiresAt: EXPIRES } }))
    answer(call.answer)
    await press(`candidate-download-${APP_1}`)
    await press(`candidate-download-${APP_1}`)
    const button = screen.getByTestId(`candidate-download-${APP_1}`)
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveTextContent('Завантажити')
    call.release()
    await waitFor(() => expect(window.location.href).toBe(RESUME_URL))
    expect(gets(`/vacancies/${VAC_1}/applications/${APP_1}/resume-url`)).toBe(1)
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
    await press(`candidate-download-${APP_1}`)
    expect(gets('/resume-url')).toBe(2)
  })

  it.each([
    [
      'an address that is no file',
      async () => ({ data: { url: 'javascript:alert(1)', expiresAt: EXPIRES } }),
    ],
    ['an answer outside the contract', async () => ({ data: { url: RESUME_URL } })],
    ['a refusal', () => Promise.reject(silentRefusal())],
  ])('%s: says so and goes nowhere', async (_, reply) => {
    await openApplications()
    await openPanel()
    answer(reply)
    await press(`candidate-download-${APP_1}`)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(failed))
    expect(window.location.href).toBe('')
  })

  it('offline it is refused at the press', async () => {
    await openApplications()
    await openPanel()
    act(() => setOnline(false))
    await press(`candidate-download-${APP_1}`)
    expect(toast.error).toHaveBeenCalledWith('Немає з’єднання. Файл не завантажено.')
    act(() => setOnline(true))
    expect(gets('/resume-url')).toBe(0)
  })

  it.each([
    ['an address', async () => ({ data: { url: RESUME_URL, expiresAt: EXPIRES } })],
    ['a refusal', () => Promise.reject(refusal(404))],
  ])('%s that comes after the account changed does nothing', async (_, reply) => {
    const { client } = await openApplications()
    await openPanel()
    const call = held<{ data: unknown }>(reply)
    answer(call.answer)
    await press(`candidate-download-${APP_1}`)
    client.setQueryData(['auth', 'me'], { id: 'somebody-else' })
    call.release()
    await waitFor(() =>
      expect(screen.getByTestId(`candidate-download-${APP_1}`)).not.toHaveAttribute('aria-busy'),
    )
    expect(window.location.href).toBe('')
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('the form on the page', () => {
  it('a check that finds nothing saved keeps the form, ready to be sent again', async () => {
    await openPage()
    await press('vacancy-detail-edit')
    type('Renamed role')
    api.patch.mockRejectedValueOnce(noAnswer())
    await press('vacancy-sheet-submit')
    const check = await screen.findByRole('button', { name: 'Перевірити' })
    // the server has given up by now, so an unchanged vacancy stays unchanged
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 80_000)
    fireEvent.click(check)
    await waitFor(() => expect(screen.getByTestId('vacancy-sheet-submit')).toHaveFocus())
    vi.mocked(Date.now).mockRestore()
    expect(screen.getByTestId('vacancy-form-title')).toHaveValue('Renamed role')
  })

  const type = (text: string) =>
    fireEvent.change(screen.getByTestId('vacancy-form-title'), { target: { value: text } })

  it('sends only the changed field, and the page shows it', async () => {
    await openPage()
    await press('vacancy-detail-edit')
    type('Renamed role')
    await press('vacancy-sheet-submit')
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Renamed role'),
    )
    expect(api.patch.mock.calls).toEqual([[`/vacancies/${VAC_1}`, { title: 'Renamed role' }]])
    await waitFor(() => expect(screen.queryByTestId('vacancy-sheet')).toBeNull())
  })

  it('typed text that was thrown away is not there the next time', async () => {
    env.docked = true
    await openPage()
    await press('vacancy-detail-edit')
    expect(taken()).toBe('480px')
    type('Typed')
    await press('vacancy-sheet-cancel')
    await press('form-discard-act')
    await waitFor(() =>
      expect(env.form).toHaveBeenLastCalledWith('vacancy', { open: false, isDirty: true }),
    )
    expect(taken()).toBe('')
    await press('vacancy-detail-edit')
    expect(screen.getByTestId('vacancy-form-title')).toHaveValue(PUBLISHED.title)
  })

  it('keeps the draft through another device class and another «Редагувати»', async () => {
    env.docked = true
    await openPage()
    await press('vacancy-detail-edit')
    type('Typed')
    await press('vacancy-detail-edit')
    change({ docked: false, device: 'mobile' })
    expect(screen.getByTestId('vacancy-form-title')).toHaveValue('Typed')
  })

  it('keeps the draft when the vacancy is gone from the list', async () => {
    const { client } = await openPage()
    await press('vacancy-detail-edit')
    type('Typed')
    act(() => {
      client.setQueryData(VACANCIES_QUERY_KEY, [])
    })
    expect(await screen.findByTestId('vacancy-not-found')).toBeInTheDocument()
    expect(screen.getByTestId('vacancy-form-title')).toHaveValue('Typed')
  })

  it('an application asks before it takes the place of typed text', async () => {
    env.docked = true
    await openApplications()
    await press('vacancy-detail-edit')
    type('Typed')
    await press(`candidate-open-${APP_1}`)
    expect(screen.getByTestId('form-discard')).toBeInTheDocument()
    await press('form-discard-back')
    expect(screen.getByTestId('vacancy-form-title')).toHaveValue('Typed')
    expect(screen.queryByTestId('application-panel')).toBeNull()
    await press(`candidate-open-${APP_1}`)
    await press('form-discard-act')
    expect(await screen.findByTestId('application-panel')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('vacancy-sheet')).toBeNull())
    expect(screen.queryByTestId('form-discard')).toBeNull()
  })

  it('without typed text it takes the place at once, and the other way round', async () => {
    env.docked = true
    await openApplications()
    await press('vacancy-detail-edit')
    await press(`candidate-open-${APP_1}`)
    expect(await screen.findByTestId('application-panel')).toBeInTheDocument()
    await press('vacancy-detail-edit')
    expect(await screen.findByTestId('vacancy-sheet')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('application-panel')).toBeNull())
  })

  it('a save on its way is not left for an application', async () => {
    env.docked = true
    await openApplications()
    await press('vacancy-detail-edit')
    type('Typed')
    const call = held(async () => ({ data: { ...PUBLISHED, title: 'Typed' } }))
    api.patch.mockImplementationOnce(call.answer)
    await press('vacancy-sheet-submit')
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    await press(`candidate-open-${APP_1}`)
    expect(screen.queryByTestId('application-panel')).toBeNull()
    expect(screen.queryByTestId('form-discard')).toBeNull()
    call.release()
    await waitFor(() => expect(screen.queryByTestId('vacancy-sheet')).toBeNull())
  })

  it.each([
    ['the newest text', async () => ({ data: [PUBLISHED] })],
    ['a failure', () => Promise.reject(noAnswer())],
  ])('typed text left for an application while it is checked is not sent: %s', async (_, reply) => {
    env.docked = true
    await openApplications()
    await press('vacancy-detail-edit')
    type('Typed')
    const read = held<{ data: unknown }>(reply)
    api.get.mockImplementationOnce(read.answer)
    await press('vacancy-sheet-submit')
    await press(`candidate-open-${APP_1}`)
    await press('form-discard-act')
    expect(await screen.findByTestId('application-panel')).toBeInTheDocument()
    await act(async () => read.release())
    expect(api.patch).not.toHaveBeenCalled()
    expect(env.snackbar).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.getByTestId('application-panel')).toBeInTheDocument()
  })

  it('a check that ends late does not close the form opened since', async () => {
    env.docked = true
    await openApplications()
    await press('vacancy-detail-edit')
    type('Renamed')
    api.patch.mockImplementationOnce(async () => {
      server.vacancies = [{ ...PUBLISHED, title: 'Renamed' }]
      throw noAnswer()
    })
    await press('vacancy-sheet-submit')
    const notice = await screen.findByTestId('write-unanswered')
    const list = held(async () => ({ data: server.vacancies }))
    api.get.mockImplementationOnce(list.answer)
    fireEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await press(`candidate-open-${APP_1}`)
    await press('form-discard-act')
    await press('vacancy-detail-edit')
    type('Second text')
    await act(async () => list.release())
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Renamed'),
    )
    expect(screen.getByTestId('vacancy-form-title')).toHaveValue('Second text')
  })

  it('a form without an answer says it itself, once', async () => {
    env.docked = true
    await openPage()
    await press('vacancy-detail-edit')
    type('Typed')
    api.patch.mockRejectedValueOnce(noAnswer())
    await press('vacancy-sheet-submit')
    expect(await screen.findAllByTestId('write-unanswered')).toHaveLength(1)
  })

  it('deleting the vacancy under an open form leaves the page without a question', async () => {
    env.docked = true
    await openPage({ vacancy: makeVacancy(), applications: [] })
    await press('vacancy-detail-edit')
    type('Typed')
    await press('vacancy-detail-delete')
    await press(`vacancy-delete-confirm-${VAC_1}`)
    await waitFor(() => expect(env.navigate).toHaveBeenCalledWith({ to: '/vacancies' }))
    expect(screen.queryByTestId('vacancy-sheet')).toBeNull()
  })

  it('another account starts with nothing open', async () => {
    const { rerender } = await openPage()
    await press('vacancy-detail-edit')
    env.user = { id: 'admin-2', role: 'ADMIN' }
    rerender(<Page />)
    await waitFor(() => expect(screen.queryByTestId('vacancy-sheet')).toBeNull())
  })
})

describe('the page has a heading before it has a vacancy', () => {
  it.each(['details', 'applications'] as const)(
    'loading on «%s»: the skeleton of that tab',
    async (tab) => {
      env.device = 'desktop'
      env.tab = tab
      resetServer([PUBLISHED], ALL)
      api.get.mockImplementation(() => new Promise(() => {}))
      renderWithClient(<Page />)
      const skeleton = await screen.findByTestId('vacancy-detail-skeleton')
      expect(within(skeleton).getByRole('heading', { level: 1 })).toHaveTextContent('Вакансія')
      expect(within(skeleton).queryAllByTestId('applications-skeleton')).toHaveLength(
        tab === 'applications' ? 1 : 0,
      )
    },
  )

  it('a failed load, whose text does not blame the connection', async () => {
    env.device = 'desktop'
    env.tab = undefined
    resetServer([PUBLISHED], ALL)
    api.get.mockRejectedValue(refusal(500))
    renderWithClient(<Page />)
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Не вдалося завантажити вакансію' }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('vacancy-load-failure')).toHaveTextContent(
      'Спробуйте ще раз трохи пізніше.',
    )
  })

  it('a vacancy that is not there', async () => {
    env.device = 'desktop'
    env.tab = undefined
    resetServer([], [])
    renderWithClient(<Page />)
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Вакансію не знайдено' }),
    ).toBeInTheDocument()
  })
})

it('a closed vacancy has no page on the site, so nothing leads there', async () => {
  await openPage({
    vacancy: { ...PUBLISHED, status: 'CLOSED', applicationsCount: 0 },
    applications: [],
    tab: 'applications',
  })
  expect(await screen.findByTestId('applications-empty-state')).toBeInTheDocument()
  expect(screen.queryByText('На сайті')).toBeNull()
})
