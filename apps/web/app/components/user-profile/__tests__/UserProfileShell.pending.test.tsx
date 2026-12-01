/**
 * UserProfileShell — the route-pending phases (header, tab bar and content placeholders, then
 * skeletons) and the view-mode "no access" notice, which only a loaded profile with no visible
 * tab may show. Same boundary mocks as UserProfileShell.tab-labels.test.tsx.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ViewPermissions } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }),
}))

vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ isTeamless: false }),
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
vi.mock('../UserProfileHeader', () => ({
  UserProfileHeader: () => <div data-testid="stub-header" />,
}))
vi.mock('../AvatarUploadDialog', () => ({ AvatarUploadDialog: () => null }))

let query: {
  data:
    | {
        user: { id: string; role: string; avatarDocumentId: null; avatarUrl: null }
        permissions: ViewPermissions
        data: Record<string, unknown>
      }
    | undefined
  isLoading: boolean
} = { data: undefined, isLoading: false }

vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false }),
}))

vi.mock('@/hooks/use-user-profile', () => ({
  useMe: () => ({ ...query, isError: false, error: null }),
  useUser: () => ({ ...query, isError: false, error: null }),
}))

// Import AFTER mocks are registered.
import { UserProfileShell } from '../UserProfileShell'

function loaded(tabs: ViewPermissions['tabs']) {
  query = {
    data: {
      user: { id: 'target-1', role: 'SENIOR', avatarDocumentId: null, avatarUrl: null },
      permissions: { tabs, actions: [], fields: {} },
      data: {},
    },
    isLoading: false,
  }
}

function renderShell(mode: 'view' | 'self' = 'view') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <UserProfileShell mode={mode} userId="target-1" tab="overview" onTabChange={vi.fn()} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  query = { data: undefined, isLoading: false }
  await loadCatalog('uk')
})

describe('UserProfileShell — loading', () => {
  it('shows no skeleton before the pending delay, then the skeletons, and never the no-access notice', async () => {
    query = { data: undefined, isLoading: true }
    renderShell()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId('stub-header')).toBeNull()
    expect(screen.queryByTestId('profile-no-access')).toBeNull()
  })
})

describe('UserProfileShell — loaded', () => {
  it('a profile with visible tabs shows its header and tabs, no notice', () => {
    loaded(['overview'])
    renderShell()
    expect(screen.getByTestId('stub-header')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Огляд' })).toBeInTheDocument()
    expect(screen.getByTestId('stub-overview')).toBeInTheDocument()
    expect(screen.queryByTestId('profile-no-access')).toBeNull()
  })

  it('a viewed profile with no visible tab says there is no access', () => {
    loaded([])
    renderShell()
    expect(screen.getByTestId('stub-header')).toBeInTheDocument()
    expect(screen.getByTestId('profile-no-access')).toHaveTextContent('Немає доступу до профілю')
  })

  it('your own profile that failed to load shows no no-access notice (self always has a tab)', () => {
    query = { data: undefined, isLoading: false }
    renderShell('self')
    expect(screen.queryByTestId('profile-no-access')).toBeNull()
  })
})
