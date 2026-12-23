/**
 * OverviewTab — ToS acceptance marker tests.
 *
 * Covers Task 3 AC:
 *   AC-1. When `data.overview.tosAcceptedAt` is defined (non-undefined),
 *         the card renders with the accepted date + version.
 *   AC-2. When `data.overview.tosAcceptedAt` is null (defined but null),
 *         the card renders "Не принято".
 *   AC-3. When `data.overview.tosAcceptedAt` is undefined (field absent),
 *         the ToS card is hidden (no permission to see).
 *
 * ADMIN-viewer scenario: backend includes tosAcceptedAt when the viewer is
 * ADMIN or viewing own profile.  Non-ADMIN viewing another user → field is
 * omitted → canSeeTos = false → card hidden.
 */

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto, ViewPermissions } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { OverviewTab } from '../OverviewTab'

beforeEach(async () => {
  me = { id: 'admin-1', role: 'ADMIN' }
  await loadCatalog('uk')
})

// mutation-gate (@crm/web, Fix-round B, CI-MUT): `formatDate(tosAcceptedAt,
// locale, 'short')` -> `formatDate(..., "")` survived. `'short'`'s ONLY
// difference from `Intl`'s no-options default is an explicit UTC timeZone —
// on a CI runner whose OWN local timezone happens to already be UTC (common
// for GitHub Actions), the two styles render byte-identical output for ANY
// date value, so no `screen.getByText`-style assertion could ever
// discriminate them there. Spying on `formatDate`'s call arguments is the
// only environment-independent way to pin the literal.
vi.mock('@crm/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@crm/shared')>()
  return { ...actual, formatDate: vi.fn(actual.formatDate) }
})
const formatDateMock = vi.mocked(formatDate)

let me = { id: 'admin-1', role: 'ADMIN' }
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: me }) }))

// OverviewTab renders AdminNoteDialog conditionally — it imports a mutation
// hook internally. Mock the hook to prevent fetch calls in unit tests.
vi.mock('@/hooks/use-admin-note', () => ({
  useSetAdminNote: () => ({ mutate: vi.fn(), isPending: false }),
}))
// the availability setter fetches on mount; its own tests cover it (no network here)
vi.mock('@/components/senior-availability/SeniorAvailabilitySection', () => ({
  SeniorAvailabilitySection: () => null,
}))

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const BASE_USER: UserProfileDto = {
  id: 'a0000000-0000-4000-8000-000000000001',
  email: 'junior@cheekycheese.dev',
  displayName: 'Junior Dev',
  avatarUrl: null,
  avatarDocumentId: null,
  role: 'JUNIOR',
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
  seniorSharePercent: 0,
  dropSharePercent: null,
  legalFullName: null,
  monthlySalary: null,
  salaryCurrency: 'USD',
  archivedAt: null,
  adminNote: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
}

const NO_ACTIONS_PERMS: ViewPermissions = {
  tabs: ['overview'],
  actions: [],
  fields: {},
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OverviewTab — ToS acceptance marker', () => {
  it('AC-1: renders accepted date and version when tosAcceptedAt is set', () => {
    render(
      <OverviewTab
        user={BASE_USER}
        mode="view"
        permissions={NO_ACTIONS_PERMS}
        data={{
          overview: {
            techStack: null,
            adminNote: null,
            tosAcceptedAt: '2026-01-15T10:00:00.000Z',
            tosVersion: 1,
          },
        }}
      />,
      { wrapper: I18nTestProvider },
    )

    // Card heading
    expect(screen.getByTestId('tos-acceptance-card')).toBeInTheDocument()
    const text = screen.getByTestId('tos-accepted-text').textContent ?? ''
    expect(text).toMatch(/^Прийнято 15 січня 2026.*, v1$/)
    expect(formatDateMock).toHaveBeenCalledWith('2026-01-15T10:00:00.000Z', 'uk', 'long')
  })

  it('AC-2: renders "Не принято" when tosAcceptedAt is null', () => {
    render(
      <OverviewTab
        user={BASE_USER}
        mode="view"
        permissions={NO_ACTIONS_PERMS}
        data={{
          overview: {
            techStack: null,
            adminNote: null,
            tosAcceptedAt: null,
            tosVersion: null,
          },
        }}
      />,
      { wrapper: I18nTestProvider },
    )

    expect(screen.getByTestId('tos-acceptance-card')).toBeInTheDocument()
    expect(screen.getByTestId('tos-not-accepted-text')).toBeInTheDocument()
    expect(screen.queryByTestId('tos-accepted-text')).not.toBeInTheDocument()
  })

  it('AC-3: hides ToS card when tosAcceptedAt is absent (undefined)', () => {
    render(
      <OverviewTab
        user={BASE_USER}
        mode="view"
        permissions={NO_ACTIONS_PERMS}
        data={{
          overview: {
            techStack: null,
            adminNote: null,
            // tosAcceptedAt intentionally omitted → undefined → canSeeTos = false
          },
        }}
      />,
      { wrapper: I18nTestProvider },
    )

    expect(screen.queryByTestId('tos-acceptance-card')).not.toBeInTheDocument()
  })
})
