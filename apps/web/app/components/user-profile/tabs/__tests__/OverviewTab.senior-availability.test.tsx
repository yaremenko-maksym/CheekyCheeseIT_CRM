/**
 * OverviewTab — who sees the senior-availability setter (vacancy-queue design §5.2).
 * Viewer → target: SENIOR → self and ADMIN → an active SENIOR see it; ADMIN → a non-senior or an
 * archived senior, and every other viewer → a senior, do not. Issue #1615 group 2 (owner 2026-12-10):
 * a MANAGER sees it on a senior he can open (his read scope) and may edit it only when the senior
 * is exclusively his (`fields.contractWrite`, the same `isExclusivelyMine`). The API enforces the
 * same pairs; this pins that the UI never offers a form the API would refuse.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@lingui/react'
import { i18n } from '@lingui/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Role, UserProfileDto, ViewPermissions } from '@crm/shared'
import { OverviewTab } from '../OverviewTab'

vi.mock('@/hooks/use-admin-note', () => ({
  useSetAdminNote: () => ({ mutate: vi.fn(), isPending: false }),
}))
const viewer: { role: Role } = { role: 'SENIOR' }
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer', role: viewer.role }, invalidate: vi.fn() }),
}))
vi.mock('@/components/senior-availability/SeniorAvailabilitySection', () => ({
  SeniorAvailabilitySection: ({ userId, canEdit }: { userId: string; canEdit: boolean }) => (
    <div
      data-testid="senior-availability-section"
      data-user={userId}
      data-can-edit={String(canEdit)}
    />
  ),
}))

// manager-role plan PR 2: the credentials section is a JUNIOR-only branch, read by the MANAGER block
vi.mock('../../ProfileCredentialsSection', () => ({
  ProfileCredentialsSection: () => <div data-testid="profile-credentials-section" />,
}))

i18n.load('uk', {})
i18n.activate('uk')

const SENIOR: UserProfileDto = {
  id: 'a0000000-0000-4000-8000-000000000001',
  email: 'senior@cheekycheese.dev',
  displayName: 'Senior Dev',
  avatarUrl: null,
  avatarDocumentId: null,
  role: 'SENIOR',
  telegram: null,
  phone: null,
  techStack: null,
  technicalRoles: [],
  paymentMethod: null,
  walletUsdtErc20: null,
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
  seniorSharePercent: 26,
  dropSharePercent: null,
  legalFullName: null,
  monthlySalary: null,
  salaryCurrency: 'USD',
  archivedAt: null,
  adminNote: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
}
const PERMS: ViewPermissions = { tabs: ['overview'], actions: [], fields: {} }

function renderTab(user: UserProfileDto, mode: 'self' | 'view', permissions = PERMS) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={qc}>
        <OverviewTab user={user} mode={mode} permissions={permissions} data={{}} />
      </QueryClientProvider>
    </I18nProvider>,
  )
}
const section = () => screen.queryByTestId('senior-availability-section')

beforeEach(() => {
  viewer.role = 'SENIOR'
})

describe('OverviewTab — senior availability setter', () => {
  it('SENIOR → self: shown and editable, for their own id', () => {
    renderTab(SENIOR, 'self')
    expect(section()).toHaveAttribute('data-user', SENIOR.id)
    expect(section()).toHaveAttribute('data-can-edit', 'true')
  })

  it('ADMIN → an active SENIOR: shown and editable', () => {
    viewer.role = 'ADMIN'
    renderTab(SENIOR, 'view')
    expect(section()).toHaveAttribute('data-can-edit', 'true')
  })

  it('MANAGER → a senior exclusively his: shown and editable (#1615 g2)', () => {
    viewer.role = 'MANAGER'
    renderTab(SENIOR, 'view', { ...PERMS, fields: { contractWrite: true } })
    expect(section()).toHaveAttribute('data-user', SENIOR.id)
    expect(section()).toHaveAttribute('data-can-edit', 'true')
  })

  it.each([
    ['shared (contractWrite false)', { contractWrite: false }],
    ['no write flag', {}],
  ])('MANAGER → a senior he reads, %s: shown read-only (#1615 g2)', (_what, fields) => {
    viewer.role = 'MANAGER'
    renderTab(SENIOR, 'view', { ...PERMS, fields })
    expect(section()).toHaveAttribute('data-can-edit', 'false')
  })

  it('MANAGER → an HR profile or an archived senior: absent', () => {
    viewer.role = 'MANAGER'
    const perms = { ...PERMS, fields: { contractWrite: true } }
    const { unmount } = renderTab({ ...SENIOR, role: 'HR' }, 'view', perms)
    expect(section()).toBeNull()
    unmount()
    renderTab({ ...SENIOR, archivedAt: new Date('2026-10-01T00:00:00Z') }, 'view', perms)
    expect(section()).toBeNull()
  })

  it.each<Role>(['SENIOR', 'HR', 'JUNIOR'])('%s → another senior: absent', (role) => {
    viewer.role = role
    renderTab(SENIOR, 'view')
    expect(section()).toBeNull()
  })

  it('ADMIN → an HR profile or an archived senior: absent', () => {
    viewer.role = 'ADMIN'
    const { unmount } = renderTab({ ...SENIOR, role: 'HR' }, 'view')
    expect(section()).toBeNull()
    unmount()
    renderTab({ ...SENIOR, archivedAt: new Date('2026-10-01T00:00:00Z') }, 'view')
    expect(section()).toBeNull()
  })
})

// manager-role plan PR 2: a MANAGER profile takes none of the SENIOR / DROP / JUNIOR branches —
// no availability setter, no technical roles, no share or pending badge; the stack card stays
describe('OverviewTab — MANAGER profile', () => {
  const MANAGER: UserProfileDto = { ...SENIOR, role: 'MANAGER', seniorSharePercent: 0 }

  it.each<['self' | 'view', Role]>([
    ['self', 'MANAGER'],
    ['view', 'ADMIN'],
  ])('%s (viewer %s): only the shared cards render', (mode, role) => {
    viewer.role = role
    // the flags the backend could set do not unlock a role branch for him
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={qc}>
          <OverviewTab
            user={MANAGER}
            mode={mode}
            permissions={{ ...PERMS, fields: { projectCredentials: true } }}
            data={{}}
          />
        </QueryClientProvider>
      </I18nProvider>,
    )
    expect(section()).toBeNull()
    expect(screen.queryByTestId('profile-credentials-section')).toBeNull()
    expect(screen.getByTestId('profile-tech-stack')).toBeInTheDocument()
    expect(screen.queryByTestId('profile-technical-roles')).toBeNull()
    expect(screen.queryByTestId('user-senior-share-pending-badge')).toBeNull()
    expect(screen.queryByTestId('drop-requisites-snippet')).toBeNull()
    expect(screen.queryByTestId('drop-requisites-missing-banner')).toBeNull()
  })

  it('CONTROL: a JUNIOR with the same flag does get the credentials section', () => {
    viewer.role = 'ADMIN'
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={qc}>
          <OverviewTab
            user={{ ...MANAGER, role: 'JUNIOR' }}
            mode="view"
            permissions={{ ...PERMS, fields: { projectCredentials: true } }}
            data={{}}
          />
        </QueryClientProvider>
      </I18nProvider>,
    )
    expect(screen.getByTestId('profile-credentials-section')).toBeInTheDocument()
  })
})
