/**
 * UserProfileShell.manager-viewer.test.tsx — manager-role plan PR 3 part 2b, item 7.
 *
 * A MANAGER now opens foreign profiles (item 3). What he may not change there (login email, payout
 * requisites, role, the manager share in the contract) stays read-only for him:
 *   - every edit dialog (UserDialog edit, personal email, archive) hangs off `AdminActionsMenu`,
 *     which renders only for the API's `permissions.actions` — the API emits none for a MANAGER;
 *   - the contract tab (the manager share is a contract value) is editable for an ADMIN viewer only;
 *   - the requisites tab edits only in `mode === 'self'`.
 *
 * Mock strategy mirrors `UserProfileShell.notifications-tab.test.tsx`; the header and the tab
 * bodies are stubs that expose the props the shell hands them.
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

function makeData(actions: ActionKey[]): NonNullable<typeof queryData> {
  return {
    user: { id: 'target-1', role: 'SENIOR', avatarDocumentId: null, avatarUrl: null },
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

beforeEach(async () => {
  viewer.role = 'MANAGER'
  viewer.signedOut = false
  queryData = makeData([])
  await loadCatalog('uk')
})

describe('UserProfileShell — a MANAGER on a foreign profile (item 7)', () => {
  it('no edit menu when the API gives him no actions', () => {
    renderView('overview')
    expect(screen.getByTestId('stub-header')).toBeInTheDocument()
    expect(screen.queryByTestId('stub-admin-actions')).not.toBeInTheDocument()
  })

  it('the edit menu is driven by the API actions alone, not by his role', () => {
    queryData = makeData(['edit-profile'])
    renderView('overview')
    expect(screen.getByTestId('stub-admin-actions')).toBeInTheDocument()
  })

  it('the contract tab (manager share) is read-only for him', () => {
    renderView('contract')
    expect(screen.getByTestId('stub-contract')).toHaveAttribute('data-can-edit', 'false')
  })

  it('the contract tab stays editable for an ADMIN viewer', () => {
    viewer.role = 'ADMIN'
    renderView('contract')
    const tab = screen.getByTestId('stub-contract')
    expect(tab).toHaveAttribute('data-can-edit', 'true')
    expect(tab).toHaveAttribute('data-templates', 'true')
    expect(tab).toHaveAttribute('data-signed-pdf', 'true')
  })

  it('the contract tab is editable for him when the API grants contractWrite (his own person)', () => {
    queryData = {
      ...makeData([]),
      permissions: { ...makeData([]).permissions, fields: { contractWrite: true } },
    }
    renderView('contract')
    expect(screen.getByTestId('stub-contract')).toHaveAttribute('data-can-edit', 'true')
  })

  it('a contractWrite flag does not make a non-MANAGER viewer an editor', () => {
    viewer.role = 'SENIOR'
    queryData = {
      ...makeData([]),
      permissions: { ...makeData([]).permissions, fields: { contractWrite: true } },
    }
    renderView('contract')
    expect(screen.getByTestId('stub-contract')).toHaveAttribute('data-can-edit', 'false')
  })

  it('no template link and no signed PDF for him', () => {
    renderView('contract')
    const tab = screen.getByTestId('stub-contract')
    expect(tab).toHaveAttribute('data-templates', 'false')
    expect(tab).toHaveAttribute('data-signed-pdf', 'false')
  })

  // task-manager-share-slider AC 9: a MANAGER has no contract, so his own profile shows no
  // contract tab (the signed-PDF access above is for a non-MANAGER target)
  it('his own profile has no contract tab', () => {
    queryData = { ...makeData([]), user: { ...makeData([]).user, id: 'viewer-1', role: 'MANAGER' } }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UserProfileShell mode="view" userId="viewer-1" tab="contract" onTabChange={vi.fn()} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.queryByTestId('stub-contract')).not.toBeInTheDocument()
  })

  it('the resume tab offers him no erase (the API refuses it)', () => {
    renderView('resume')
    expect(screen.getByTestId('stub-resume')).toHaveAttribute('data-can-delete', 'false')
  })

  it('the resume tab keeps the erase for an ADMIN viewer', () => {
    viewer.role = 'ADMIN'
    renderView('resume')
    expect(screen.getByTestId('stub-resume')).toHaveAttribute('data-can-delete', 'true')
  })

  it('the requisites tab renders in view mode (no edit form)', () => {
    renderView('requisites')
    expect(screen.getByTestId('stub-requisites')).toHaveAttribute('data-mode', 'view')
  })
})

describe('UserProfileShell — before the session user is known', () => {
  beforeEach(() => {
    viewer.signedOut = true
  })

  it('the contract tab renders with no edit and no template link', () => {
    renderView('contract')
    const tab = screen.getByTestId('stub-contract')
    expect(tab).toHaveAttribute('data-can-edit', 'false')
    expect(tab).toHaveAttribute('data-templates', 'false')
    expect(tab).toHaveAttribute('data-signed-pdf', 'true')
  })

  it('the resume tab renders', () => {
    renderView('resume')
    expect(screen.getByTestId('stub-resume')).toHaveAttribute('data-can-delete', 'true')
  })
})
