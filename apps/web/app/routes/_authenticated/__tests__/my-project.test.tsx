/**
 * `/project` as a JUNIOR sees it: which project, what each block says without an answer, and that one
 * failing block leaves the others alone.
 */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { viewer, route, get } = vi.hoisted(() => ({
  viewer: { role: 'JUNIOR' as string, id: 'junior-1' },
  route: { search: {} as { project?: string }, navigate: vi.fn() },
  get: vi.fn(),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: viewer.id, role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => route.navigate,
  Link: ({
    children,
    to,
    search,
    ...rest
  }: {
    children?: React.ReactNode
    to: string
    search?: Record<string, string>
  }) => (
    <a href={`${to}?${new URLSearchParams(search)}`} {...rest}>
      {children}
    </a>
  ),
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => route.search }),
}))
vi.mock('@/lib/axios', () => ({
  api: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

import { Route } from '../project'
import { project } from '../projects/__tests__/project-fixture'

const failure = (status?: number) =>
  Object.assign(new Error('failed'), status ? { response: { status } } : {})
const ALPHA = project('Alpha', { name: 'Loyalty app', domain: 'E-Commerce', rate: null })
const BETA = project('Beta', { name: 'Billing', rate: null })
const PERSONA = {
  id: '3c0f2a9e-8f0b-4c39-9d0a-1f3f6d1c0001',
  projectId: '3c0f2a9e-8f0b-4c39-9d0a-1f3f6d1c0002',
  fullName: 'Maksym Karpenko',
  dateOfBirth: null,
  address: null,
  presentedRole: 'Senior Frontend Engineer',
  presentedStack: null,
  backstory: null,
  hobbies: null,
  notes: null,
  entries: [],
  createdAt: '2026-09-01T10:00:00.000Z',
  updatedAt: '2026-09-01T10:00:00.000Z',
}
const HR = {
  displayName: 'Oksana Boiko',
  telegram: '@oksana_demo',
  phone: '+380501112233',
  avatarUrl: null,
}
const SALARY = {
  monthlySalary: '1200.00',
  salaryCurrency: 'USDT',
  changedAt: '2026-10-01T00:00:00.000Z',
}

type Reply = () => Promise<unknown>
let replies: Record<'projects' | 'legend' | 'hr' | 'salary' | 'payouts', Reply>
const reads = (part: string) => get.mock.calls.filter(([url]) => String(url).includes(part)).length

const tree = (client: QueryClient) => {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  return (
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  )
}
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(tree(client), { wrapper: I18nTestProvider })
  return { client, again: () => view.rerender(tree(client)) }
}
const setOnline = (online: boolean) =>
  act(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  })

beforeEach(async () => {
  await loadCatalog('uk')
  viewer.role = 'JUNIOR'
  viewer.id = 'junior-1'
  route.search = {}
  route.navigate.mockClear()
  replies = {
    projects: async () => [ALPHA],
    legend: async () => PERSONA,
    hr: async () => HR,
    salary: async () => SALARY,
    payouts: async () => [],
  }
  get.mockReset()
  get.mockImplementation(async (url: string) => {
    const reply =
      url === '/projects'
        ? replies.projects
        : url.endsWith('/legend')
          ? replies.legend
          : url.endsWith('/hr-contact')
            ? replies.hr
            : url === '/users/me/salary-meta'
              ? replies.salary
              : url === '/transactions'
                ? replies.payouts
                : async () => []
    return { data: await reply() }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('/project: which project', () => {
  it('shows the only project without a choice, and reads each source once', async () => {
    renderPage()
    expect(await screen.findByTestId('project-identity')).toHaveTextContent('Loyalty appAlpha')
    expect(screen.queryByTestId('project-switcher')).toBeNull()
    const facts = screen.getByTestId('project-info-card')
    expect(facts).toHaveTextContent('E-Commerce')
    expect(facts).toHaveTextContent('Активний')
    expect(await screen.findByTestId('persona-fullname')).toHaveTextContent('Maksym Karpenko')
    expect(screen.getByTestId('persona-role')).toHaveTextContent('Senior Frontend Engineer')
    expect(await within(screen.getByTestId('hr-inline')).findByText('Oksana Boiko')).toBeVisible()
    for (const part of ['/legend', '/hr-contact', '/salary-meta', '/transactions'])
      expect(reads(part)).toBe(1)
    expect(get.mock.calls.filter(([url]) => url === '/projects')).toHaveLength(1)
  })

  it('offers every project and puts the choice into the address', async () => {
    replies.projects = async () => [ALPHA, BETA, project('Gamma')]
    renderPage()
    const picker = await screen.findByTestId('project-switcher')
    for (const name of ['Alpha', 'Beta', 'Gamma'])
      expect(within(picker).getByText(name)).toBeInTheDocument()
    await userEvent.click(within(picker).getByText('Beta'))
    expect(route.navigate).toHaveBeenCalledWith({
      to: '/project',
      search: { project: 'Beta' },
      replace: true,
    })
  })

  it('has a menu above four projects', async () => {
    replies.projects = async () => ['A1', 'B2', 'C3', 'D4', 'E5'].map((id) => project(id))
    renderPage()
    const picker = await screen.findByRole('combobox', { name: 'Вибір проєкту' })
    await userEvent.click(picker)
    await userEvent.click(await screen.findByRole('option', { name: 'E5' }))
    expect(route.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: { project: 'E5' } }),
    )
  })

  it('opens the project of the address, and its legend goes along', async () => {
    replies.projects = async () => [ALPHA, BETA]
    route.search = { project: 'Beta' }
    renderPage()
    expect(await screen.findByTestId('project-identity')).toHaveTextContent('BillingBeta')
    expect(screen.getByTestId('persona-open-legend-btn')).toHaveAttribute(
      'href',
      '/legend?project=Beta',
    )
    expect(get).toHaveBeenCalledWith('/projects/Beta/hr-contact')
    expect(get).not.toHaveBeenCalledWith('/projects/Alpha/hr-contact')
  })

  it('falls back to the first project for one the viewer is not on', async () => {
    replies.projects = async () => [ALPHA, BETA]
    route.search = { project: 'gone' }
    renderPage()
    expect(await screen.findByTestId('project-identity')).toHaveTextContent('Alpha')
  })

  it('reads any address without an error', () => {
    const { validateSearch } = (
      Route as unknown as { options: { validateSearch: (s: unknown) => unknown } }
    ).options
    expect(validateSearch({ project: 'p1', other: 1 })).toEqual({ project: 'p1' })
    expect(validateSearch({ project: 5 })).toEqual({ project: undefined })
    expect(validateSearch({})).toEqual({})
  })
})

describe('/project: no project to show', () => {
  it('says so to a JUNIOR who is on none', async () => {
    replies.projects = async () => []
    renderPage()
    expect(await screen.findByTestId('my-project-none')).toHaveTextContent(
      'Вас ще не додали до проєкту',
    )
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/projects'])
  })

  it('does not call a failed load an empty one, and asks again', async () => {
    replies.projects = () => Promise.reject(failure(500))
    renderPage()
    const error = await screen.findByTestId('project-load-error')
    expect(screen.queryByTestId('my-project-none')).toBeNull()
    replies.projects = async () => [ALPHA]
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('project-identity')).toBeVisible()
  })

  it('keeps the project under a warning when a refresh fails', async () => {
    const { client } = renderPage()
    await screen.findByTestId('project-identity')
    replies.projects = () => Promise.reject(failure())
    await act(() => client.refetchQueries({ queryKey: ['junior', 'projects'] }))
    const notice = await screen.findByTestId('projects-stale')
    expect(screen.getByTestId('project-identity')).toBeVisible()
    replies.projects = async () => [ALPHA]
    await userEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('projects-stale')).toBeNull())
  })

  it('says offline that the data is old and the passwords are out of reach', async () => {
    renderPage()
    await screen.findByTestId('project-identity')
    setOnline(false)
    expect(screen.getByTestId('projects-offline')).toHaveTextContent(
      'Немає з’єднання. Показано останні завантажені дані. Паролі зараз недоступні.',
    )
    setOnline(true)
    expect(screen.queryByTestId('projects-offline')).toBeNull()
  })

  it('shows bars only for a slow load', async () => {
    vi.useFakeTimers()
    try {
      replies.projects = () => new Promise(() => {})
      renderPage()
      expect(screen.getByTestId('junior-hub')).toHaveAttribute('aria-busy', 'true')
      expect(screen.queryByRole('status')).toBeNull()
      act(() => vi.advanceTimersByTime(200))
      expect(screen.getByRole('status', { name: 'Завантаження проєкту' })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('/project: one block at a time', () => {
  it.each([
    ['legend', 'persona', 'persona-card'],
    ['hr', 'hr', 'hr-inline'],
    ['salary', 'salary', 'salary-snapshot-card'],
    ['payouts', 'payouts', 'salary-tx-list'],
  ] as const)('a failed %s says so in its own block and asks again', async (part, id, card) => {
    replies[part] = () => Promise.reject(failure(400))
    renderPage()
    const error = await within(await screen.findByTestId(card)).findByTestId(`${id}-error`)
    expect(error).toHaveTextContent('Не вдалося завантажити.')
    expect(screen.getAllByTestId(/-error$/)).toHaveLength(1)
    replies[part] = {
      legend: async () => PERSONA,
      hr: async () => HR,
      salary: async () => SALARY,
      payouts: async () => [],
    }[part]
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId(`${id}-error`)).toBeNull())
  })

  it('keeps the old payouts under a warning when a refresh fails', async () => {
    const { client } = renderPage()
    await screen.findByText('Виплат ще не було')
    replies.payouts = () => Promise.reject(failure(500))
    await act(() => client.refetchQueries({ queryKey: ['transactions', 'salary'] }))
    expect(await screen.findByTestId('payouts-stale')).toHaveTextContent(
      'Не вдалося оновити. Показано завантажене раніше.',
    )
    expect(screen.getByText('Виплат ще не було')).toBeVisible()
  })

  it.each([403, 404])('takes a %s for the HR as nobody assigned', async (status) => {
    replies.hr = () => Promise.reject(failure(status))
    renderPage()
    expect(await screen.findByText('HR не призначений')).toBeVisible()
    expect(screen.queryByTestId('hr-error')).toBeNull()
  })

  it('links the contacts it has and leaves out the ones it has not', async () => {
    renderPage()
    const block = within(await screen.findByTestId('hr-inline'))
    expect(await block.findByRole('link', { name: '@oksana_demo' })).toHaveAttribute(
      'href',
      'https://t.me/oksana_demo',
    )
    expect(block.getByRole('link', { name: HR.phone })).toHaveAttribute('href', `tel:${HR.phone}`)
    cleanup()
    replies.hr = async () => ({ ...HR, displayName: null, telegram: null })
    renderPage()
    const other = within(await screen.findByTestId('hr-inline'))
    expect(await other.findByRole('link', { name: HR.phone })).toBeInTheDocument()
    expect(other.queryByText('Telegram')).toBeNull()
    expect(other.queryByTestId('hr-fullname')).toBeNull()
    cleanup()
    replies.hr = async () => ({ ...HR, telegram: null, phone: null })
    renderPage()
    expect(await screen.findByTestId('hr-fullname')).toHaveTextContent('Oksana Boiko')
    expect(within(screen.getByTestId('hr-inline')).queryByText('Телефон')).toBeNull()
  })

  it('says that nothing is filled in instead of a name', async () => {
    replies.legend = async () => null
    renderPage()
    expect(await screen.findByTestId('persona-fullname')).toHaveTextContent('Не вказано')
    expect(screen.queryByTestId('persona-role')).toBeNull()
  })
})

describe('/project: the money of the viewer', () => {
  it('shows the salary and the day it was changed', async () => {
    renderPage()
    expect(await screen.findByTestId('salary-rate-amount')).toHaveTextContent(/^1\s?200 USDT$/)
    expect(screen.getByTestId('salary-changed-at')).toHaveTextContent('Змінено 01.10.2026')
  })

  it('tells a salary never changed from no salary', async () => {
    replies.salary = async () => ({ ...SALARY, salaryCurrency: null, changedAt: null })
    renderPage()
    expect(await screen.findByTestId('salary-changed-at')).toHaveTextContent(
      'Ставку ще не змінювали',
    )
    expect(screen.getByTestId('salary-rate-amount')).toHaveTextContent('USD')
    cleanup()
    replies.salary = async () => ({ ...SALARY, monthlySalary: null })
    renderPage()
    expect(await screen.findByTestId('salary-no-rate')).toHaveTextContent('Ставку не призначено')
    expect(screen.queryByTestId('salary-rate-amount')).toBeNull()
  })
})

const payout = (n: number, status: string, over: Record<string, unknown> = {}) => ({
  ...Object.fromEntries(
    'senderId senderLabel senderName receiverId receiverLabel receiverName projectId projectName payoutRequestId payoutRequest seniorSharePercent seniorSharePercentSource receiptDocumentId receiptExternalUrl txHash validatedBy validatedAt rejectionReason notes txDate recipientId txFromAddress'
      .split(' ')
      .map((field) => [field, null]),
  ),
  id: `c0000000-0000-4000-8000-00000000000${n}`,
  createdBy: 'a0000000-0000-4000-8000-000000000001',
  type: 'SALARY',
  status,
  amount: `${n}00.00`,
  currency: 'USDT',
  salaryMonth: `2026-0${n}`,
  createdAt: `2026-0${n}-28T12:00:00.000Z`,
  updatedAt: `2026-0${n}-28T12:00:00.000Z`,
  ...over,
})

describe('/project: the last payouts', () => {
  it('shows the last three, the newest first, by the month they are for', async () => {
    replies.payouts = async () => [
      payout(2, 'PAID'),
      payout(5, 'PENDING'),
      payout(3, 'VALIDATED'),
      payout(4, 'PAID', { salaryMonth: null }),
    ]
    renderPage()
    const rows = await screen.findAllByTestId('salary-tx-row')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent(/травень 2026.*500 USDT.*Очікує/)
    expect(rows[1]).toHaveTextContent(/квітень 2026.*400 USDT.*Виплачено/)
    expect(rows[2]).toHaveTextContent(/березень 2026.*300 USDT.*Виплачено/)
    expect(get).toHaveBeenCalledWith('/transactions', { params: { type: 'SALARY' } })
  })
})

describe('/project: who is looking', () => {
  it('draws nothing for another role', () => {
    viewer.role = 'SENIOR'
    renderPage()
    expect(screen.queryByTestId('junior-hub')).toBeNull()
  })

  it('starts over for another account', async () => {
    const { again } = renderPage()
    const before = await screen.findByTestId('junior-hub')
    viewer.id = 'junior-2'
    again()
    expect(await screen.findByTestId('junior-hub')).not.toBe(before)
  })
})
