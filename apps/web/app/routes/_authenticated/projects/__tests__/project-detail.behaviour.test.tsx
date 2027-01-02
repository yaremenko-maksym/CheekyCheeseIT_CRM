/**
 * What `/projects/$projectId` does for each role, through the REAL page: which tabs, actions and
 * sections a role has, which requests leave, and what stays hidden.
 * Written against the screen before the v2 redesign; the redesign may change how it looks, not this.
 *
 * Mocked at the boundaries only (auth, router, axios); react-query is real.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProjectDetailDto, SessionUser } from '@crm/shared'
import { TooltipProvider } from '@/components/ui/tooltip'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { viewer, replies, get } = vi.hoisted(() => ({
  viewer: { role: 'ADMIN' as string, id: 'viewer-1' },
  replies: { project: null as unknown },
  get: vi.fn(),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: viewer.id, role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    useBlocker: () => ({ status: 'idle' }),
    Link: ({ children, to, 'data-testid': id }: Record<string, never>) => (
      <a href={to} data-testid={id}>
        {children}
      </a>
    ),
    createFileRoute: () => (options: unknown) => ({
      options,
      useParams: () => ({ projectId: 'p-1' }),
    }),
  }
})
vi.mock('@/lib/axios', () => ({
  api: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

import { todayRateStaleTime } from '@/routes/_authenticated/finance/constants'
import { Route } from '../$projectId'
import { detail, member } from './project-fixture'

const WITH_DROP: Partial<ProjectDetailDto> = {
  dropId: 'drop-1',
  dropName: 'Denys Drop',
  paymentType: 'FOP',
  effectiveDropSharePercent: 10,
  members: [member('June')],
}

let qc: QueryClient

function renderPage(role: SessionUser['role'], over: Partial<ProjectDetailDto> = WITH_DROP) {
  viewer.role = role
  replies.project = detail(over)
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <Page />
      </TooltipProvider>
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const requests = () => get.mock.calls.map(([url]) => url as string).sort()
// Tabs before the redesign, buttons since.
const tabs = () => {
  const bar = within(screen.getByTestId('project-detail-tabs-p-1'))
  return [...bar.queryAllByRole('tab'), ...bar.queryAllByRole('button')].map((b) => b.textContent)
}
const has = (testId: string) => screen.queryAllByTestId(testId).length > 0

beforeEach(async () => {
  await loadCatalog('uk')
  viewer.id = 'viewer-1'
  get.mockReset()
  get.mockImplementation((url: string) =>
    Promise.resolve({
      data:
        url === '/projects/p-1'
          ? replies.project
          : url === '/finance/exchange-rate'
            ? { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-01-01' }
            : url.endsWith('/legend')
              ? null
              : [],
    }),
  )
})

it('the rate of today is kept as long as the other pages keep it', async () => {
  renderPage('ADMIN')
  await screen.findByTestId('project-detail-tabs-p-1')
  const rate = qc.getQueryCache().find({ queryKey: ['exchange-rate', 'today'] })
  const options = rate?.observers[0]?.options as { staleTime?: unknown } | undefined
  expect(options?.staleTime).toBe(todayRateStaleTime)
})

const RATE = '/finance/exchange-rate'
const PROJECT = '/projects/p-1'
const LEGEND = '/projects/p-1/legend'
const PASSWORDS = '/projects/p-1/credentials'
const PEOPLE = '/users'

describe('/projects/$projectId: tabs, actions, sections and requests per role', () => {
  it.each([
    // role, tabs, edit, archive, drop mark, share, payment type, requests
    ['ADMIN', 3, true, true, true, true, true, [RATE, PROJECT, PASSWORDS, LEGEND, PEOPLE]],
    ['HR', 2, true, false, true, false, true, [RATE, PROJECT, PASSWORDS, LEGEND, PEOPLE]],
    ['MANAGER', 3, false, true, false, true, true, [RATE, PROJECT, PEOPLE]],
    ['SENIOR', 3, false, false, false, true, true, [RATE, PROJECT]],
    ['JUNIOR', 2, false, false, false, false, false, [RATE, PROJECT, LEGEND]],
  ] as const)('%s', async (role, count, edit, archive, dropMark, share, payment, sent) => {
    renderPage(role)
    await screen.findByText('p-1 app')
    await waitFor(() => expect(requests()).toEqual([...sent]))
    expect(tabs()).toEqual(['Огляд', 'Склад', 'Фінанси'].slice(0, count))
    expect(has('project-edit-button')).toBe(edit)
    expect(has('project-archive-button')).toBe(archive)
    expect(has('project-drop-badge')).toBe(dropMark)
    expect(has('project-senior-share')).toBe(share)
    expect(has('project-drop-share')).toBe(share)
    expect(screen.queryAllByText(/^Тип оплати/).length > 0).toBe(payment)
    expect(has('legend-section')).toBe((sent as readonly string[]).includes(LEGEND))
    expect(has('credentials-section')).toBe((sent as readonly string[]).includes(PASSWORDS))
  })

  it('a JUNIOR reads a masked project with nothing filled in for what is hidden', async () => {
    const { container } = renderPage('JUNIOR', {
      seniorId: null,
      seniorName: null,
      rate: null,
      currency: null,
      paymentType: null,
    })
    await screen.findByText('p-1 app')
    expect(container).not.toHaveTextContent(/null|undefined|NaN|USD|Ставка/)
  })

  it('a JUNIOR reads the persona of the legend as a plain name, as before', async () => {
    renderPage('JUNIOR', {
      seniorId: null,
      seniorName: 'Persona Kit',
      seniorPresentedRole: 'Lead',
      effectiveTeam: undefined,
    })
    await userEvent.click(await screen.findByTestId('tab-members'))
    const senior = screen.getByTestId('effective-team-senior')
    expect(senior).toHaveTextContent('Persona Kit')
    expect(within(senior).queryByRole('link')).toBeNull()
  })

  it('the subject of the legend never gets it, whatever the role', async () => {
    viewer.id = 'senior-anna'
    renderPage('ADMIN')
    await screen.findByText('p-1 app')
    await waitFor(() => expect(requests()).toContain(PASSWORDS))
    expect(requests()).not.toContain(LEGEND)
  })
})

describe('/projects/$projectId: another width class', () => {
  let width = 1440
  const listeners = new Set<() => void>()
  const resize = (to: number) =>
    act(() => {
      width = to
      for (const tell of [...listeners]) tell()
    })
  beforeEach(() => {
    width = 1440
    listeners.clear()
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          get matches() {
            const [, size, unit] = /min-width: (\d+)(px|rem)/.exec(query) ?? []
            return size !== undefined && width >= Number(size) * (unit === 'rem' ? 16 : 1)
          },
          addEventListener: (_: string, tell: () => void) => listeners.add(tell),
          removeEventListener: (_: string, tell: () => void) => listeners.delete(tell),
        }) as unknown as MediaQueryList,
    )
  })
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['legend', 'legend-edit-button', LEGEND],
    ['password', 'credentials-add-btn', PASSWORDS],
  ])('keeps a typed %s and asks nothing again', async (_what, button, url) => {
    renderPage('ADMIN')
    await waitFor(() => expect(requests()).toContain(url))
    await userEvent.click(await screen.findByTestId(button))
    const field = (await screen.findAllByRole('textbox'))[0]!
    await userEvent.type(field, 'half a word')
    const sent = requests()
    for (const to of [1100, 700, 375, 1440]) {
      resize(to)
      expect(screen.getByDisplayValue('half a word'), String(to)).toBe(field)
      // The team stands beside the overview only where there is room for both.
      expect(has('effective-team-card'), String(to)).toBe(to >= 1440)
      expect(screen.getByTestId('project-overview-columns').className, String(to)).toBe(
        to >= 1440 ? 'grid grid-cols-2 items-start gap-3' : 'grid grid-cols-1 gap-3',
      )
    }
    expect(requests()).toEqual(sent)
  })
})

describe('/projects/$projectId: team tab', () => {
  it.each([
    // role, sees the drop, may unlink it, sees the junior
    ['ADMIN', true, true, true],
    ['HR', true, true, true],
    ['MANAGER', true, false, true],
    ['SENIOR', false, false, false],
    ['JUNIOR', false, false, true],
  ] as const)('%s', async (role, drop, detach, junior) => {
    renderPage(role)
    await userEvent.click(await screen.findByTestId('tab-members'))
    expect(has('effective-team-senior')).toBe(true)
    expect(has('effective-team-drop')).toBe(drop)
    expect(has('detach-drop-btn')).toBe(detach)
    expect(has('effective-team-juniors')).toBe(junior)
  })

  it.each([
    ['ADMIN', true],
    ['HR', true],
    ['MANAGER', false],
    ['SENIOR', false],
  ] as const)('%s on a project without a drop: may link one, %s', async (role, attach) => {
    renderPage(role, {})
    await userEvent.click(await screen.findByTestId('tab-members'))
    expect(has('attach-drop-btn')).toBe(attach)
  })

  it('an archived project offers no edit, no archive and no drop change', async () => {
    renderPage('ADMIN', { ...WITH_DROP, archivedAt: '2026-04-01T00:00:00.000Z' })
    await userEvent.click(await screen.findByTestId('tab-members'))
    expect(has('project-unarchive-button')).toBe(true)
    expect(has('project-edit-button')).toBe(false)
    expect(has('project-archive-button')).toBe(false)
    expect(has('detach-drop-btn')).toBe(false)
  })
})

describe('/projects/$projectId: finance tab', () => {
  it.each([
    ['ADMIN', 'viewer-1', true],
    ['SENIOR', 'senior-anna', true],
    ['SENIOR', 'viewer-1', false],
    ['MANAGER', 'viewer-1', false],
  ] as const)('%s (%s): reads the transactions, the split %s', async (role, id, split) => {
    viewer.id = id
    renderPage(role)
    await userEvent.click(await screen.findByTestId('tab-finance'))
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/transactions', { params: { projectId: 'p-1' } }),
    )
    expect(await screen.findByText('Транзакцій за проєктом ще немає')).toBeInTheDocument()
    expect(has('project-drop-distribution')).toBe(split)
    expect(has('project-transactions-senior-share')).toBe(true)
  })
})
