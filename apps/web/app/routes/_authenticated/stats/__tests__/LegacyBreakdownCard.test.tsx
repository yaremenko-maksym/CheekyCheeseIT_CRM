/**
 * `LegacyBreakdownCard` (former partner history §5.2, `docs/design/former-partner-history.md` §1):
 * the MANAGER's earlier-period block — both legacy HOLDINGs, the half-difference figure with its
 * direction wording, and the late-row note. It reads the DTO only and never recomputes the figure.
 * The schema refuses a breakdown with an unknown legacy, so "legacy null" always means "no card"
 * and the page keeps its existing unknown-balance alert.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { ManagerFinanceSummaryDto, PartnerAccountDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const summaryMock = vi.fn<() => Promise<ManagerFinanceSummaryDto>>()
vi.mock('../../finance/api', () => ({
  PARTNER_ACCOUNTS_QUERY_KEY: ['finance-summary', 'partner-accounts'],
  partnerAccountsApi: { managerSummary: () => summaryMock(), list: vi.fn() },
}))

import { LegacyBreakdownCard } from '../components/partner-accounts/LegacyBreakdownCard'
import { ManagerStatsView } from '../components/partner-accounts/ManagerStatsView'

const ID = '00000000-0000-4000-8000-000000000001'
const BREAKDOWN = { ownerHoldingUsd: 105502.22, partnerHoldingUsd: 100809.7, lateRowCount: 3 }

function account(over: Partial<PartnerAccountDto> = {}): PartnerAccountDto {
  return {
    userId: ID,
    displayName: 'Kostya',
    legacy: 2346.26,
    earned: 50,
    inHand: 30,
    balance: 2366.26,
    negative: false,
    stale: false,
    archived: false,
    drilldown: [],
    legacyBreakdown: BREAKDOWN,
    ...over,
  }
}

function renderCard(a: PartnerAccountDto) {
  return render(<LegacyBreakdownCard account={a} />, { wrapper: I18nTestProvider })
}

describe('LegacyBreakdownCard (en)', () => {
  beforeAll(async () => {
    await loadCatalog('en')
  })

  it('shows owner and partner HOLDINGs, the half-difference figure and the late-row count', () => {
    renderCard(account())
    const card = screen.getByTestId('manager-legacy-breakdown')
    expect(within(card).getByRole('heading', { level: 3 })).toHaveTextContent(
      'Earlier period (to 30 Nov)',
    )
    expect(card).toHaveTextContent('In the owner’s hands')
    expect(screen.getByTestId('manager-legacy-owner-holding')).toHaveTextContent('105,502.22 USD')
    expect(card).toHaveTextContent('In your hands')
    expect(screen.getByTestId('manager-legacy-partner-holding')).toHaveTextContent('100,809.70 USD')
    expect(card).toHaveTextContent('Earlier balance (half the difference)')
    expect(screen.getByTestId('manager-legacy-figure')).toHaveTextContent('2,346.26 USD')
    expect(card).toHaveTextContent('CheekyCheeseIT owes you 2,346.26 USD')
    expect(screen.getByTestId('manager-legacy-late-note')).toHaveTextContent(
      'Includes 3 entries booked on or after 1 December',
    )
  })

  it('one late row reads in the singular', () => {
    renderCard(account({ legacyBreakdown: { ...BREAKDOWN, lateRowCount: 1 } }))
    expect(screen.getByTestId('manager-legacy-late-note')).toHaveTextContent(
      'Includes 1 entry booked on or after 1 December',
    )
  })

  it('no late rows: no note at all, never "0 rows"', () => {
    renderCard(account({ legacyBreakdown: { ...BREAKDOWN, lateRowCount: 0 } }))
    expect(screen.queryByTestId('manager-legacy-late-note')).toBeNull()
  })

  it('every value cell is pushed to the right edge, so a wrapped value (320) is right-aligned', () => {
    renderCard(account())
    // Layout is a class contract (jsdom has no flex layout): the <dd> carries ml-auto.
    for (const testId of [
      'manager-legacy-owner-holding',
      'manager-legacy-partner-holding',
      'manager-legacy-figure',
    ]) {
      // eslint-disable-next-line testing-library/no-node-access -- pins the value cell class
      expect(screen.getByTestId(testId).closest('dd')).toHaveClass('ml-auto')
    }
  })

  it('a negative legacy is destructive and reads as the manager owing', () => {
    renderCard(account({ legacy: -120.5, balance: -100 }))
    const figure = screen.getByTestId('manager-legacy-figure')
    expect(figure).toHaveTextContent(/[−-]120\.50 USD/)
    expect(figure).toHaveClass('text-destructive')
    expect(screen.getByTestId('manager-legacy-breakdown')).toHaveTextContent(
      'You owe CheekyCheeseIT 120.50 USD',
    )
  })

  it('a stale account marks the figure approximate and shows the stale badge', () => {
    renderCard(account({ stale: true }))
    expect(screen.getByTestId('manager-legacy-figure')).toHaveTextContent('≈')
    expect(screen.getByTestId('manager-legacy-stale')).toBeInTheDocument()
  })

  it('hidden when legacyBreakdown is null and legacy is known (hired after the cutoff)', () => {
    const { container } = renderCard(account({ legacy: 0, legacyBreakdown: null }))
    expect(container).toBeEmptyDOMElement()
  })
})

describe('LegacyBreakdownCard (uk)', () => {
  beforeAll(async () => {
    await loadCatalog('uk')
  })

  it('reads the glossary words and the uk plural', () => {
    renderCard(account({ legacyBreakdown: { ...BREAKDOWN, lateRowCount: 3 } }))
    const card = screen.getByTestId('manager-legacy-breakdown')
    expect(card).toHaveTextContent('Попередній період (по 30.11)')
    expect(card).toHaveTextContent('На руках у власника')
    expect(card).toHaveTextContent('На руках у вас')
    expect(card).toHaveTextContent('Попередній баланс (половина різниці)')
    expect(screen.getByTestId('manager-legacy-late-note')).toHaveTextContent(
      'Враховано 3 записи, внесені з 1 грудня',
    )
  })
})

describe('ManagerStatsView with the earlier-period block', () => {
  beforeAll(async () => {
    await loadCatalog('en')
  })
  beforeEach(() => summaryMock.mockReset())

  function renderView() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    return render(<ManagerStatsView />, { wrapper })
  }

  it('renders the block under the balance card for a former partner', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account() } as ManagerFinanceSummaryDto)
    renderView()
    expect(await screen.findByTestId('manager-legacy-breakdown')).toBeInTheDocument()
    expect(screen.getByTestId('manager-partner-balance')).toBeInTheDocument()
  })

  it('an unknown legacy shows the existing unknown-balance alert and no block', async () => {
    summaryMock.mockResolvedValue({
      partnerAccount: account({
        legacy: null,
        balance: null,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
        legacyBreakdown: null,
      }),
    } as ManagerFinanceSummaryDto)
    renderView()
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Your balance is temporarily unknown',
    )
    expect(screen.queryByTestId('manager-legacy-breakdown')).toBeNull()
  })
})
