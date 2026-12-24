/**
 * UserProfileShell.manager-target-contract.test.tsx — task-manager-share-slider, AC 9.
 *
 * A MANAGER has no contract: his profile shows no contract tab, whoever looks at it (an ADMIN
 * viewer, or the MANAGER himself on his own profile). Every other role keeps the tab.
 * Mocks mirror `UserProfileShell.manager-viewer.test.tsx`.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ActionKey, ViewPermissions } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const viewer = vi.hoisted(() => ({ role: 'MANAGER', signedOut: false }))

vi.mock('@tanstack/react-router', () => ({
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: viewer.signedOut ? null : { id: 'viewer-1', role: viewer.role } }),
}))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({
    isComplete: true,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}))
vi.mock('@/hooks/use-active-team', () => ({ useActiveTeam: () => ({ isTeamless: false }) }))
vi.mock('@/lib/axios', () => ({
  api: {
    get: () => Promise.reject(new Error('not mocked')),
    post: () => Promise.reject(new Error('not mocked')),
    patch: () => Promise.reject(new Error('not mocked')),
    put: () => Promise.reject(new Error('not mocked')),
    delete: () => Promise.reject(new Error('not mocked')),
  },
}))

vi.mock('../ProfileIdentity', () => ({
  ProfileIdentitySkeleton: () => <div data-slot="skeleton" />,
  ProfileIdentity: ({ actions }: { actions?: ReactNode }) => (
    <div data-testid="stub-header">{actions}</div>
  ),
}))
vi.mock('../admin-actions/AdminActionsMenu', () => ({
  AdminActionsMenu: () => <div data-testid="stub-admin-actions" />,
}))
vi.mock('../AvatarUploadDialog', () => ({ AvatarUploadDialog: () => null }))
vi.mock('../tabs/OverviewTab', () => ({ OverviewTab: () => <div data-testid="stub-overview" /> }))
vi.mock('../tabs/RequisitesTab', () => ({
  RequisitesTab: ({ mode }: { mode: string }) => (
    <div data-testid="stub-requisites" data-mode={mode} />
  ),
}))
vi.mock('../contract/ContractTab', () => ({
  ContractTab: ({
    canEdit,
    canManageTemplates,
    canViewSignedPdf,
  }: {
    canEdit?: boolean
    canManageTemplates?: boolean
    canViewSignedPdf?: boolean
  }) => (
    <div
      data-testid="stub-contract"
      data-can-edit={String(canEdit)}
      data-templates={String(canManageTemplates)}
      data-signed-pdf={String(canViewSignedPdf)}
    />
  ),
}))

vi.mock('../resume/ResumeTab', () => ({
  ResumeTab: ({ canDelete }: { canDelete?: boolean }) => (
    <div data-testid="stub-resume" data-can-delete={String(canDelete)} />
  ),
}))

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

import { UserProfileShell } from '../UserProfileShell'

function makeData(actions: ActionKey[], role = 'SENIOR'): NonNullable<typeof queryData> {
  return {
    user: { id: 'target-1', role, avatarDocumentId: null, avatarUrl: null },
    permissions: { tabs: ['overview', 'requisites', 'contract', 'resume'], actions, fields: {} },
    data: {},
  }
}

function renderView(tab: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <UserProfileShell mode="view" userId="target-1" tab={tab} onTabChange={vi.fn()} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

function renderSelf(tab: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <UserProfileShell mode="self" userId="target-1" tab={tab} onTabChange={vi.fn()} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const contractTab = () => screen.queryByRole('button', { name: 'Контракт' })

beforeEach(async () => {
  viewer.role = 'ADMIN'
  viewer.signedOut = false
  await loadCatalog('uk')
})

describe('UserProfileShell — the profile of a MANAGER has no contract (AC 9)', () => {
  it('an ADMIN viewer sees no contract tab or contract body on a MANAGER profile', () => {
    queryData = makeData(['edit-profile'], 'MANAGER')
    renderView('contract')
    expect(contractTab()).toBeNull()
    expect(screen.queryByTestId('stub-contract')).not.toBeInTheDocument()
  })

  it('the MANAGER himself sees no contract tab on his own profile', () => {
    viewer.role = 'MANAGER'
    queryData = makeData([], 'MANAGER')
    renderSelf('contract')
    expect(contractTab()).toBeNull()
    expect(screen.queryByTestId('stub-contract')).not.toBeInTheDocument()
  })

  it('another role keeps the contract tab', () => {
    queryData = makeData(['edit-profile'], 'SENIOR')
    renderView('contract')
    expect(contractTab()).not.toBeNull()
    expect(screen.getByTestId('stub-contract')).toBeInTheDocument()
  })
})
