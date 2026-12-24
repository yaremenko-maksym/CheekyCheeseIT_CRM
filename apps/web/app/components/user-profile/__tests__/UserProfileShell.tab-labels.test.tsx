/**
 * UserProfileShell.tab-labels.test.tsx — task-i18n-stage3b (Task 1),
 * mutation-gate coverage.
 *
 * `TAB_LABELS` / `PROJECTS_TAB_JUNIOR_LABEL` (module-level `msg` map) and the
 * dirty-guard title's interpolation (`i18n._(TAB_LABELS[dirtyGuardTab ?? ...])`)
 * had zero unit assertion pinning their RESOLVED text before this file —
 * every existing UserProfileShell test either stubs the tab bodies without
 * asserting every tab's own label, or never triggers the dirty guard at all.
 * Each `it` below asserts a specific uk string, so an empty/garbled `msg`
 * template fails it (mutation-gate `StringLiteral` survivors on
 * UserProfileShell.tsx lines 43-53 / 215 / 342).
 *
 * Pattern mirrors UserProfileShell.notifications-tab.test.tsx (same mocks).
 */
import type { ReactNode } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ViewPermissions } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }),
}))

// manager-role plan PR 2: flipped by the teamless-banner case below
let teamless = false
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ isTeamless: teamless }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: () => Promise.reject(new Error('not mocked')),
    post: () => Promise.reject(new Error('not mocked')),
    patch: () => Promise.reject(new Error('not mocked')),
    put: () => Promise.reject(new Error('not mocked')),
    delete: () => Promise.reject(new Error('not mocked')),
  },
}))

vi.mock('../tabs/OverviewTab', () => ({ OverviewTab: () => <div data-testid="stub-overview" /> }))
vi.mock('../tabs/FinanceTab', () => ({ FinanceTab: () => <div data-testid="stub-finance" /> }))
vi.mock('../tabs/ProjectsTab', () => ({ ProjectsTab: () => <div data-testid="stub-projects" /> }))
vi.mock('../tabs/TeamTab', () => ({ TeamTab: () => <div data-testid="stub-team" /> }))
vi.mock('../tabs/InterviewsTab', () => ({
  InterviewsTab: () => <div data-testid="stub-interviews" />,
}))
vi.mock('../tabs/RequisitesTab', () => ({
  RequisitesTab: () => <div data-testid="stub-requisites" />,
}))
vi.mock('../tabs/DocumentsTab', () => ({
  DocumentsTab: () => <div data-testid="stub-documents" />,
}))
vi.mock('../tabs/NotificationSettingsTab', () => ({
  NotificationSettingsTab: () => <div data-testid="stub-notifications" />,
}))
// mutation-gate (@crm/web, Fix-round B, CI-MUT): a dirty 'resume' tab is the
// ONLY reachable case where `TAB_LABELS[dirtyGuardTab ?? 'contract']` and
// `TAB_LABELS[dirtyGuardTab && 'contract']` diverge — with dirtyGuardTab
// ='contract' (the only case the test above covers) BOTH forms resolve to
// the same key, so that test alone cannot kill the `??`->`&&` mutants on
// line 342. Mirrors the ContractTab stub above.
vi.mock('../resume/ResumeTab', () => ({
  ResumeTab: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) => {
    onDirtyChange(true)
    return <div data-testid="stub-resume" />
  },
}))
// The dirty-guard flow needs a REAL `onDirtyChange` call — this stub fires it
// synchronously on mount (unconditionally dirty) so a tab switch away from
// 'contract' opens the guard without pulling in ContractTab's own deep
// dependency tree (axios queries, CodeMirror, etc.).
// manager-role plan PR 2: the props the shell hands to ContractTab, read by the MANAGER case below
const contractProps: { targetRole?: string; canEdit?: boolean } = {}
vi.mock('../contract/ContractTab', () => ({
  ContractTab: ({
    onDirtyChange,
    targetRole,
    canEdit,
  }: {
    onDirtyChange: (dirty: boolean) => void
    targetRole: string
    canEdit: boolean
  }) => {
    contractProps.targetRole = targetRole
    contractProps.canEdit = canEdit
    onDirtyChange(true)
    return <div data-testid="stub-contract" />
  },
}))
vi.mock('../ProfileIdentity', () => ({
  ProfileIdentitySkeleton: () => <div data-slot="skeleton" />,
  ProfileIdentity: () => <div data-testid="stub-header" />,
}))
vi.mock('../AvatarUploadDialog', () => ({ AvatarUploadDialog: () => null }))

let queryData:
  | {
      user: { id: string; role: string; avatarDocumentId: null; avatarUrl: null }
      permissions: ViewPermissions
      data: Record<string, unknown>
    }
  | undefined

vi.mock('@/hooks/use-user-profile', () => ({
  useMe: () => ({ data: queryData, isLoading: false, isError: false, error: null }),
  useUser: () => ({ data: queryData, isLoading: false, isError: false, error: null }),
}))

// Import AFTER mocks are registered.
import { UserProfileShell } from '../UserProfileShell'

function makeData(role: string, tabs: ViewPermissions['tabs']) {
  return {
    user: { id: 'target-1', role, avatarDocumentId: null, avatarUrl: null },
    permissions: { tabs, actions: [], fields: {} },
    data: {},
  }
}

function renderShell(tab: string, onTabChange = vi.fn()) {
  const qc = new QueryClient()
  return render(
    <QueryClientProvider client={qc}>
      <UserProfileShell mode="view" userId="target-1" tab={tab} onTabChange={onTabChange} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  queryData = undefined
  teamless = false
  await loadCatalog('uk')
})

describe('UserProfileShell — TAB_LABELS resolve to the exact uk catalog text', () => {
  // Every TAB_LABELS key at once — a SENIOR viewed by ADMIN gets all of
  // them except 'notifications' (self-only) and 'audit' (unrouted).
  it('renders every backend-eligible tab with its own exact label', () => {
    queryData = makeData('SENIOR', [
      'overview',
      'finance',
      'projects',
      'team',
      'interviews',
      'requisites',
      'documents',
      'contract',
      'resume',
    ])
    renderShell('overview')
    expect(screen.getByRole('button', { name: 'Огляд' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Фінанси' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Проєкти' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Команда' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Співбесіди' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Реквізити' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Документи' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Контракт' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Резюме' })).toBeInTheDocument()
  })

  // JUNIOR gets the singular override — pins PROJECTS_TAB_JUNIOR_LABEL is
  // actually consulted (not just declared) AND that it wins over the plural
  // TAB_LABELS.projects entry for this one role.
  it('JUNIOR profile: the projects tab reads "Проєкт" (singular), not "Проєкти"', () => {
    queryData = makeData('JUNIOR', ['overview', 'projects'])
    renderShell('overview')
    expect(screen.getByRole('button', { name: 'Проєкт' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Проєкти' })).not.toBeInTheDocument()
  })

  // Non-JUNIOR still gets the plural — the other half of the same branch.
  // manager-role plan PR 2: only JUNIOR takes the singular label
  it('MANAGER profile: the projects tab reads "Проєкти" (plural)', () => {
    queryData = makeData('MANAGER', ['overview', 'projects'])
    renderShell('overview')
    expect(screen.getByRole('button', { name: 'Проєкти' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Проєкт' })).not.toBeInTheDocument()
  })

  it('SENIOR profile: the projects tab reads "Проєкти" (plural)', () => {
    queryData = makeData('SENIOR', ['overview', 'projects'])
    renderShell('overview')
    expect(screen.getByRole('button', { name: 'Проєкти' })).toBeInTheDocument()
  })
})

describe('UserProfileShell — one section at a time', () => {
  const ALL = [
    'overview',
    'finance',
    'projects',
    'team',
    'interviews',
    'requisites',
    'documents',
    'contract',
    'resume',
  ] as const
  it.each(ALL)('%s is open alone', (tab) => {
    queryData = makeData('SENIOR', [...ALL])
    renderShell(tab)
    expect(ALL.filter((one) => screen.queryByTestId(`stub-${one}`) !== null)).toEqual([tab])
  })
})

// Owner 2026-12-05 (MANAGER documents): the Documents tab body renders only while it is the active tab
describe('UserProfileShell — Documents tab body', () => {
  it.each([
    ['documents', true],
    ['overview', false],
  ] as const)('active tab %s: the Documents body is shown = %s', (tab, shown) => {
    queryData = makeData('JUNIOR', ['overview', 'documents'])
    renderShell(tab)
    expect(screen.queryByTestId('stub-documents') !== null).toBe(shown)
    expect(screen.queryByTestId('stub-overview') !== null).toBe(!shown)
  })
})

describe('UserProfileShell — dirty-guard title interpolates the LEAVING tab’s own label', () => {
  it('leaving a dirty "contract" tab shows the guard titled with "Контракт", not a blank/generic string', async () => {
    const onTabChange = vi.fn()
    queryData = makeData('SENIOR', ['overview', 'contract'])
    renderShell('contract', onTabChange)
    expect(screen.getByTestId('stub-contract')).toBeInTheDocument()

    // Attempt to switch to 'overview' — ContractTab's stub already marked
    // itself dirty on mount, so this must open the guard instead of calling
    // onTabChange directly.
    fireEvent.click(screen.getByRole('button', { name: 'Огляд' }))

    const dialog = await screen.findByTestId('contract-dirty-guard-dialog')
    expect(dialog).toHaveTextContent('Покинути вкладку «Контракт»?')
    fireEvent.click(screen.getByRole('button', { name: 'Залишитися' }))
    expect(screen.queryByTestId('contract-dirty-guard-dialog')).not.toBeInTheDocument()
    expect(onTabChange).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Огляд' }))
    fireEvent.click(await screen.findByTestId('contract-dirty-guard-confirm'))
    expect(onTabChange).toHaveBeenCalledExactlyOnceWith('overview')
  })

  it('leaving a dirty "resume" tab shows the guard titled with "Резюме", not "Контракт" (discriminates the ?? fallback from a plain &&)', async () => {
    const onTabChange = vi.fn()
    queryData = makeData('SENIOR', ['overview', 'resume'])
    renderShell('resume', onTabChange)
    expect(screen.getByTestId('stub-resume')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Огляд' }))

    const dialog = await screen.findByTestId('contract-dirty-guard-dialog')
    expect(dialog).toHaveTextContent('Покинути вкладку «Резюме»?')
    expect(onTabChange).not.toHaveBeenCalled()
  })

  // task-manager-share-slider AC 9: a MANAGER has no contract, so even an ADMIN viewer gets no
  // contract tab on his profile (the API may still list it until fix/manager-no-contract lands)
  it('MANAGER profile: no contract tab and no ContractTab for an ADMIN viewer', () => {
    queryData = makeData('MANAGER', ['overview', 'contract'])
    renderShell('contract', vi.fn())
    expect(screen.queryByRole('button', { name: 'Контракт' })).toBeNull()
    expect(screen.queryByTestId('stub-contract')).toBeNull()
  })

  // manager-role plan PR 2: the teamless banner is a SENIOR-only branch of the self profile
  it.each([
    ['MANAGER', false],
    ['SENIOR', true],
  ] as const)('self, teamless: the teamless banner for a %s is %s', (role, shown) => {
    teamless = true
    queryData = makeData(role, ['overview'])
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <UserProfileShell mode="self" userId="target-1" tab="overview" onTabChange={vi.fn()} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.queryByTestId('profile-teamless-banner') !== null).toBe(shown)
  })
})
