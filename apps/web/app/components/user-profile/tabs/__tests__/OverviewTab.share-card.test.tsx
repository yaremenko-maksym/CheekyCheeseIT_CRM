/**
 * OverviewTab — «Доля» card role-aware rendering tests.
 *
 * Bug: карточка «Доля» всегда показывала `seniorSharePercent` (leftover default = 26)
 * для DROP-пользователей, вместо `dropSharePercent` (5/6/7 %).
 *
 * AC-1. DROP-профиль (dropSharePercent: 5, seniorSharePercent: 26, share permission) →
 *       карточка «Доля» показывает «5%».
 * AC-2. SENIOR-профиль (seniorSharePercent: 30, share permission) →
 *       карточка «Доля» показывает «30%».
 * AC-3. Когда share permission отсутствует (fields.share !== true) →
 *       карточка «Доля» не рендерится независимо от роли.
 */

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserProfileDto, ViewPermissions } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { OverviewTab } from '../OverviewTab'

beforeEach(() => loadCatalog('uk'))

// OverviewTab renders AdminNoteDialog conditionally — mock to prevent fetch calls.
vi.mock('@/hooks/use-admin-note', () => ({
  useSetAdminNote: () => ({ mutate: vi.fn(), isPending: false }),
}))
// the availability setter fetches on mount; its own tests cover it (no network here)
vi.mock('@/components/senior-availability/SeniorAvailabilitySection', () => ({
  SeniorAvailabilitySection: () => null,
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeUser(overrides: Partial<UserProfileDto>): UserProfileDto {
  return {
    id: 'a0000000-0000-4000-8000-000000000001',
    email: 'test@cheekycheese.dev',
    displayName: 'Test User',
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
    seniorSharePercent: 0,
    dropSharePercent: null,
    legalFullName: null,
    monthlySalary: null,
    salaryCurrency: 'USD',
    archivedAt: null,
    adminNote: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }
}

const SHARE_PERMS: ViewPermissions = {
  tabs: ['overview'],
  actions: [],
  fields: { share: true },
}

const NO_SHARE_PERMS: ViewPermissions = {
  tabs: ['overview'],
  actions: [],
  fields: {},
}

const EMPTY_DATA = { overview: {} }

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OverviewTab — «Доля» card role-aware display', () => {
  it('AC-1: DROP profile shows dropSharePercent (5%), not seniorSharePercent (26%)', () => {
    render(
      <OverviewTab
        user={makeUser({ role: 'DROP', dropSharePercent: 5, seniorSharePercent: 26 })}
        mode="view"
        permissions={SHARE_PERMS}
        data={EMPTY_DATA}
      />,
      { wrapper: I18nTestProvider },
    )

    const shareCard =
      screen.getByText('Частка').closest('[class*="card"], .rounded-xl, [data-slot="card"]') ??
      screen.getByText('Частка').parentElement?.parentElement?.parentElement

    // The card must exist and show 5%, not 26%
    const cardText = shareCard?.textContent ?? document.body.textContent ?? ''
    expect(cardText).toContain('5%')
    expect(cardText).not.toContain('26%')
  })

  it('AC-2: SENIOR profile shows seniorSharePercent (30%)', () => {
    render(
      <OverviewTab
        user={makeUser({ role: 'SENIOR', seniorSharePercent: 30, dropSharePercent: null })}
        mode="view"
        permissions={SHARE_PERMS}
        data={EMPTY_DATA}
      />,
      { wrapper: I18nTestProvider },
    )

    const cardText =
      screen.getByText('Частка').closest('*')?.parentElement?.parentElement?.textContent ?? ''
    expect(cardText).toContain('30%')
  })

  it('AC-3: «Доля» card is hidden when share permission is absent', () => {
    render(
      <OverviewTab
        user={makeUser({ role: 'DROP', dropSharePercent: 5, seniorSharePercent: 26 })}
        mode="view"
        permissions={NO_SHARE_PERMS}
        data={EMPTY_DATA}
      />,
      { wrapper: I18nTestProvider },
    )

    expect(screen.queryByText('Частка')).not.toBeInTheDocument()
  })

  // manager-role plan PR 2: a MANAGER has no share; the access layer sends no share field, so
  // the KPI grid holds no «Частка» card
  it('MANAGER profile without the share permission shows no «Частка» card', () => {
    render(
      <OverviewTab
        user={makeUser({ role: 'MANAGER', dropSharePercent: null, seniorSharePercent: 0 })}
        mode="view"
        permissions={NO_SHARE_PERMS}
        data={EMPTY_DATA}
      />,
      { wrapper: I18nTestProvider },
    )

    expect(screen.queryByText('Частка')).not.toBeInTheDocument()
  })

  describe('MANAGER: his share of net profit', () => {
    const renderManager = (
      share: Partial<Pick<UserProfileDto, 'managerSharePercent'>>,
      fields: ViewPermissions['fields'],
    ) =>
      render(
        <OverviewTab
          user={makeUser({ role: 'MANAGER', dropSharePercent: null, ...share })}
          mode="view"
          permissions={{ ...NO_SHARE_PERMS, fields }}
          data={EMPTY_DATA}
        />,
        { wrapper: I18nTestProvider },
      )

    it.each([
      [35, '35%'],
      [0, '0%'],
      [null, '—'],
    ])('an ADMIN viewer sees %s as "%s"', (managerSharePercent, shown) => {
      renderManager({ managerSharePercent }, { managerShare: true })
      const card = screen.getByTestId('profile-manager-share')
      expect(card).toHaveTextContent(`Частка чистого прибутку${shown}`)
      // the only KPI card takes the whole row
      expect(card.parentElement).toHaveClass('md:grid-cols-1')
    })

    it('stays hidden without the ADMIN-only flag, even if a value slips into the profile', () => {
      renderManager({ managerSharePercent: 35 }, {})
      expect(screen.queryByTestId('profile-manager-share')).toBeNull()
      expect(document.body).not.toHaveTextContent('35%')
    })
  })
})
