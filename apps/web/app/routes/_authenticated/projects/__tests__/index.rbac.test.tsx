/**
 * PR #1526 (ACCOUNTANT removal) — /projects list RBAC through the REAL page:
 *   - only ADMIN gets the owner filter, and only when there is an owner to pick;
 *   - with the filter on «all», ADMIN sees every project; picking an owner
 *     narrows the list to that owner's projects;
 *   - in the create form only ADMIN may change «Тип оплати» (HR can create a
 *     project but the field stays locked).
 *
 * Mocked at the boundaries only (auth, router, axios); react-query is real.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProjectDto, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { viewer, data } = vi.hoisted(() => ({
  viewer: { role: 'ADMIN' as string | null },
  data: { users: [] as unknown[], boardSeniors: [] as unknown[] },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewer.role ? { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' } : null,
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({}),
      useNavigate: () => vi.fn(),
    }),
  }
})

const SENIOR_A = '00000000-0000-4000-8000-0000000000a1'
const SENIOR_B = '00000000-0000-4000-8000-0000000000b1'

function makeProject(id: string, name: string, seniorId: string, seniorName: string): ProjectDto {
  return {
    id,
    name,
    companyName: `${name} Corp`,
    domain: 'SaaS',
    logoDocumentId: null,
    logoExternalUrl: null,
    startDate: '2026-01-01T00:00:00.000Z',
    seniorId,
    seniorName,
    managerId: null,
    dropId: null,
    dropName: null,
    dropSharePercent: null,
    rate: 4500,
    currency: 'USD',
    seniorSharePercentOverride: null,
    seniorSharePercentDefault: 26,
    members: [],
    techStack: null,
    teamSize: null,
    benefits: null,
    paymentType: null,
    salaryReview: null,
    corpTech: null,
    notesGeneral: null,
    status: 'ACTIVE',
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

const PROJECT_A = makeProject('00000000-0000-4000-8000-0000000000c1', 'Alpha', SENIOR_A, 'Anna')
const PROJECT_B = makeProject('00000000-0000-4000-8000-0000000000c2', 'Beta', SENIOR_B, 'Bohdan')
const SENIORS = [
  { id: SENIOR_A, role: 'SENIOR', displayName: 'Anna', email: 'a@x.io', archivedAt: null },
  { id: SENIOR_B, role: 'SENIOR', displayName: 'Bohdan', email: 'b@x.io', archivedAt: null },
]

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) => {
      if (url.startsWith('/projects')) return Promise.resolve({ data: [PROJECT_A, PROJECT_B] })
      if (url === '/users') return Promise.resolve({ data: data.users })
      if (url === '/interviews/seniors') return Promise.resolve({ data: data.boardSeniors })
      return Promise.resolve({ data: [] })
    }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { Route } from '../index'

function renderPage(role: SessionUser['role'] | null, users: unknown[] = SENIORS) {
  viewer.role = role
  data.users = users
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const cardA = `project-card-${PROJECT_A.id}`
const cardB = `project-card-${PROJECT_B.id}`

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('/projects — owner filter', () => {
  it('ADMIN sees every project and the owner filter', async () => {
    renderPage('ADMIN')
    expect(await screen.findByTestId(cardA)).toBeInTheDocument()
    expect(screen.getByTestId(cardB)).toBeInTheDocument()
    expect(await screen.findByTestId('projects-senior-filter')).toBeInTheDocument()
  })

  it('ADMIN picking an owner narrows the list to that owner', async () => {
    const user = userEvent.setup()
    renderPage('ADMIN')
    await user.click(await screen.findByTestId('projects-senior-filter'))
    const listbox = await screen.findByRole('listbox')
    await user.click(within(listbox).getByRole('option', { name: 'Anna' }))
    await waitFor(() => expect(screen.queryByTestId(cardB)).not.toBeInTheDocument())
    expect(screen.getByTestId(cardA)).toBeInTheDocument()
  })

  it('ADMIN with no owner to pick gets no filter', async () => {
    renderPage('ADMIN', [])
    expect(await screen.findByTestId(cardA)).toBeInTheDocument()
    // The filter holds its place until the users answer.
    await waitFor(() =>
      expect(screen.queryByTestId('projects-senior-filter')).not.toBeInTheDocument(),
    )
  })

  it('HR (who also loads the user list) gets no owner filter', async () => {
    renderPage('HR')
    expect(await screen.findByTestId(cardA)).toBeInTheDocument()
    expect(screen.queryByTestId('projects-senior-filter')).not.toBeInTheDocument()
  })
})

describe('/projects — «Тип оплати» in the create form', () => {
  async function openCreate() {
    const user = userEvent.setup()
    await screen.findByTestId(cardA)
    await user.click(screen.getAllByRole('button', { name: /Новий проєкт/ })[0]!)
    return screen.findByTestId('project-payment-type-trigger')
  }

  it('ADMIN can change it', async () => {
    renderPage('ADMIN')
    expect(await openCreate()).toBeEnabled()
    expect(screen.queryByText('Змінювати може лише адміністратор.')).not.toBeInTheDocument()
  })

  it('HR can create a project but the field is locked', async () => {
    renderPage('HR')
    expect(await openCreate()).toBeDisabled()
    expect(screen.getByText('Змінювати може лише адміністратор.')).toBeInTheDocument()
  })
})

describe('/projects — senior share of a drop-project in the create form', () => {
  const DROP = {
    id: '00000000-0000-4000-8000-0000000000d1',
    role: 'DROP',
    displayName: 'Dmytro',
    email: 'd@x.io',
    archivedAt: null,
  }

  async function openCreateWithDrop() {
    const user = userEvent.setup()
    await screen.findByTestId(cardA)
    await user.click(screen.getAllByRole('button', { name: /Новий проєкт/ })[0]!)
    await user.selectOptions(await screen.findByTestId('create-project-drop-select'), DROP.id)
    return screen.findByTestId('create-project-senior-share-section')
  }

  it.each(['ADMIN', 'MANAGER'] as const)('%s gets the editable slider at 20', async (role) => {
    renderPage(role, [...SENIORS, DROP])
    await openCreateWithDrop()
    expect(screen.getByTestId('create-project-senior-share')).toHaveValue(20)
    expect(screen.queryByTestId('create-project-senior-share-readonly')).not.toBeInTheDocument()
  })

  it('HR sees the read-only 20% hint and no slider', async () => {
    renderPage('HR', [...SENIORS, DROP])
    await openCreateWithDrop()
    expect(screen.getByTestId('create-project-senior-share-readonly')).toHaveTextContent('20%')
    expect(screen.queryByTestId('create-project-senior-share')).not.toBeInTheDocument()
  })
})

// QA-M-22 (PR #1724): the form offered every senior of the company, and the API refused (403) those
// outside the HR's teams and those a MANAGER shares. `/interviews/seniors` applies the same rules.
describe('/projects — seniors offered in the create form', () => {
  const board = (canWriteB: boolean) =>
    SENIORS.map((s) => ({
      id: s.id,
      displayName: s.displayName,
      avatarUrl: null,
      avatarDocumentId: null,
      canWrite: s.id === SENIOR_A || canWriteB,
    }))

  async function offered() {
    const user = userEvent.setup()
    await screen.findByTestId(cardA)
    await user.click(screen.getAllByRole('button', { name: /Новий проєкт/ })[0]!)
    const select = await screen.findByLabelText('Сеньйор')
    await within(select).findByRole('option', { name: 'Anna' })
    return within(select)
      .getAllByRole('option')
      .map((o) => o.textContent)
  }

  it('HR gets only the seniors of his teams', async () => {
    data.boardSeniors = board(true).slice(0, 1)
    renderPage('HR')
    expect(await offered()).toEqual(['— виберіть сеньйора —', 'Anna'])
  })

  it('MANAGER does not get a senior shared with another manager', async () => {
    data.boardSeniors = board(false)
    renderPage('MANAGER')
    expect(await offered()).toEqual(['— виберіть сеньйора —', 'Anna'])
  })

  it('ADMIN gets every senior', async () => {
    data.boardSeniors = board(true)
    renderPage('ADMIN')
    expect(await offered()).toEqual(['— виберіть сеньйора —', 'Anna', 'Bohdan'])
  })

  it('HR without a senior reads that there are none', async () => {
    data.boardSeniors = []
    const user = userEvent.setup()
    renderPage('HR')
    await screen.findByTestId(cardA)
    await user.click(screen.getAllByRole('button', { name: /Новий проєкт/ })[0]!)
    expect(await screen.findByText('Немає сеньйорів')).toBeInTheDocument()
  })

  it('reads the list again at each opening, so a new senior is there', async () => {
    data.boardSeniors = board(true).slice(0, 1)
    const user = userEvent.setup()
    renderPage('HR')
    expect(await offered()).toEqual(['— виберіть сеньйора —', 'Anna'])
    data.boardSeniors = board(true)
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    await user.click(screen.getAllByRole('button', { name: /Новий проєкт/ })[0]!)
    expect(await screen.findByRole('option', { name: 'Bohdan' })).toBeInTheDocument()
  })
})

describe('/projects — no session yet', () => {
  it('renders without a create action or an owner filter', () => {
    renderPage(null)
    expect(screen.queryByRole('button', { name: /Новий проєкт/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('projects-senior-filter')).not.toBeInTheDocument()
  })
})

// #1615 g3 (review round 1 on PR #1623, CR-H-1): the status tab bar renders only for a role with
// more than one tab; a single-tab role's list is always ACTIVE, so it gets no tab bar at all.
describe('/projects — status tab bar', () => {
  it.each(['HR', 'JUNIOR'] as const)('%s (a single tab) gets no tab bar', async (role) => {
    renderPage(role)
    expect(await screen.findByTestId(cardA)).toBeInTheDocument()
    expect(screen.queryByTestId('projects-status-tabs')).not.toBeInTheDocument()
    expect(screen.queryByTestId('projects-status-tabs-mobile')).not.toBeInTheDocument()
  })

  it.each(['ADMIN', 'MANAGER'] as const)('%s (several tabs) gets the tab bar', async (role) => {
    renderPage(role)
    expect(await screen.findByTestId(cardA)).toBeInTheDocument()
    expect(screen.getByTestId('projects-status-tabs')).toBeInTheDocument()
    expect(screen.getByTestId('projects-status-tabs-mobile')).toBeInTheDocument()
  })
})
