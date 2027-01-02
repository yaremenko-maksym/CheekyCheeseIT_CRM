/**
 * UserProfileShell — the route-pending phases (header, tab bar and content placeholders, then
 * skeletons) and the view-mode "no access" notice, which only a loaded profile with no visible
 * tab may show. Same boundary mocks as UserProfileShell.tab-labels.test.tsx.
 */
import { useState, type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ViewPermissions } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useBlocker: () => ({ status: 'idle' }),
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
vi.mock('../tabs/FinanceTab', () => ({
  FinanceTab: ({ userId }: { userId: string }) => {
    const [openedFor] = useState(userId)
    return <div data-testid="stub-finance">{openedFor}</div>
  },
}))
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
vi.mock('../resume/ResumeTab', () => ({ ResumeTab: () => <div data-testid="stub-resume" /> }))
vi.mock('../contract/ContractTab', () => ({
  ContractTab: () => <div data-testid="stub-contract" />,
}))
vi.mock('../ProfileIdentity', () => ({
  ProfileIdentitySkeleton: () => <div data-slot="skeleton" />,
  ProfileIdentity: () => <div data-testid="stub-header" />,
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

function loaded(tabs: ViewPermissions['tabs'], id = 'target-1') {
  query = {
    data: {
      user: { id, role: 'SENIOR', avatarDocumentId: null, avatarUrl: null },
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
  it('starts the transactions tab anew for another person', () => {
    const qc = new QueryClient()
    const shell = (id: string) => (
      <QueryClientProvider client={qc}>
        <UserProfileShell mode="view" userId={id} tab="finance" onTabChange={vi.fn()} />
      </QueryClientProvider>
    )
    loaded(['finance'])
    const { rerender } = render(shell('target-1'), { wrapper: I18nTestProvider })
    expect(screen.getByTestId('stub-finance')).toHaveTextContent('target-1')
    loaded(['finance'], 'target-2')
    rerender(shell('target-2'))
    expect(screen.getByTestId('stub-finance')).toHaveTextContent('target-2')
  })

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
    // Not even whose profile it is.
    expect(screen.queryByTestId('stub-header')).toBeNull()
    expect(screen.getByTestId('profile-no-access')).toHaveTextContent('Немає доступу до профілю')
  })

  it('your own loaded profile with no server tabs still shows the notifications tab, no notice', () => {
    loaded([])
    renderShell('self')
    expect(screen.getByText('Сповіщення')).toBeInTheDocument()
    expect(screen.queryByTestId('profile-no-access')).toBeNull()
  })
})
