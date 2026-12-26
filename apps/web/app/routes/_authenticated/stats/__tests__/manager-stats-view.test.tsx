/**
 * `ManagerStatsView` (MANAGER `/stats`, `docs/design/partner-accounts.md` §5): the manager's own account only —
 * the company-wide list is never requested. Owner 2026-12-12: the page shows ONLY who owes whom
 * relative to CheekyCheeseIT — one balance card and one sentence.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { ManagerFinanceSummaryDto, PartnerAccountDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const summaryMock = vi.fn<() => Promise<ManagerFinanceSummaryDto>>()
const listMock = vi.fn()
vi.mock('../../finance/api', () => ({
  PARTNER_ACCOUNTS_QUERY_KEY: ['finance-summary', 'partner-accounts'],
  partnerAccountsApi: { managerSummary: () => summaryMock(), list: () => listMock() },
}))

import {
  MANAGER_SUMMARY_QUERY_KEY,
  ManagerStatsView,
} from '../components/partner-accounts/ManagerStatsView'

beforeAll(async () => {
  await loadCatalog('en')
})
beforeEach(() => {
  summaryMock.mockReset()
  listMock.mockReset()
})

const ID = '00000000-0000-4000-8000-000000000001'

function account(over: Partial<PartnerAccountDto> = {}): PartnerAccountDto {
  return {
    userId: ID,
    displayName: 'Kostya',
    legacy: 100,
    earned: 50,
    inHand: 30,
    balance: 120,
    negative: false,
    stale: false,
    archived: false,
    drilldown: [],
    legacyBreakdown: null,
    ...over,
  }
}

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  return { qc, ...render(<ManagerStatsView />, { wrapper }) }
}

describe('ManagerStatsView (§5, owner 2026-12-12)', () => {
  it('loads behind one balance-card skeleton and a sentence skeleton, hidden from assistive tech', () => {
    summaryMock.mockReturnValue(new Promise(() => {}))
    renderView()
    const skeleton = screen.getByTestId('manager-stats-skeleton')
    expect(skeleton).toHaveAttribute('aria-hidden', 'true')
    // QA-R8-LOW-1: the real card renders with a value-height placeholder, plus a sentence line of
    // the loaded height, so the page does not jump when the figure lands.
    // eslint-disable-next-line testing-library/no-node-access
    const values = skeleton.querySelectorAll('[data-slot="stat-value-skeleton"]')
    expect(values).toHaveLength(1)
    expect(values[0]).toHaveClass('h-8', 'w-32')
    // eslint-disable-next-line testing-library/no-node-access
    expect(skeleton.querySelector('[data-slot="stat-value"]')).toBeNull()
    expect(screen.getByTestId('manager-direction-skeleton')).toHaveClass(
      'h-5',
      'w-64',
      'max-w-full',
    )
    expect(screen.queryByText(/CheekyCheeseIT/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-partner-balance')).not.toBeInTheDocument()
  })

  it('keys under finance-summary so a payout invalidates it', () => {
    expect(MANAGER_SUMMARY_QUERY_KEY).toEqual(['finance-summary', 'manager'])
  })

  it('shows only the balance card and the CheekyCheeseIT sentence, never the company-wide list', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account() })
    renderView()
    const balance = await screen.findByTestId('manager-partner-balance')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Statistics$/)
    expect(balance).toHaveTextContent(/^Balance120\.00 USD/)
    expect(within(balance).getByText('120.00 USD')).toHaveClass('text-blue-500')
    // eslint-disable-next-line testing-library/no-node-access
    expect(document.querySelectorAll('[data-slot="stat-card"]')).toHaveLength(1)
    expect(screen.queryByTestId('manager-stats-skeleton')).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-direction-skeleton')).not.toBeInTheDocument()
    expect(screen.getByText('CheekyCheeseIT owes you 120.00 USD')).toBeInTheDocument()
    // The breakdown figures and tiles are gone: earlier balance, earned, in hand.
    for (const gone of [
      '100.00 USD',
      '50.00 USD',
      '30.00 USD',
      'Earlier balance',
      'Earned',
      'In hand',
    ]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument()
    }
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('My partner account')
    expect(listMock).not.toHaveBeenCalled()
  })

  it.each([
    [-0.004, '0.00 USD', 'text-blue-500'],
    [-0.005, '−0.01 USD', 'text-red-500'],
  ] as const)(
    'SO-1: balance %s follows the displayed cents, not the server flag (%s)',
    async (balance, text, colour) => {
      // the server flag says the opposite of the displayed cents
      const negative = colour === 'text-blue-500'
      summaryMock.mockResolvedValue({ partnerAccount: account({ balance, negative }) })
      renderView()
      const figure = await screen.findByTestId('manager-partner-balance')
      expect(within(figure).getByText(text)).toHaveClass(colour)
    },
  )

  it('a negative balance is red, names CheekyCheeseIT, and carries no duplicate debt badge', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account({ balance: -40, negative: true }) })
    renderView()
    const balance = await screen.findByTestId('manager-partner-balance')
    expect(within(balance).getByText('−40.00 USD')).toHaveClass('text-red-500')
    expect(screen.getByText('You owe CheekyCheeseIT 40.00 USD')).toBeInTheDocument()
    // QA-L-1 of #1622: the badge repeated the sentence.
    expect(screen.queryByTestId(`partner-account-negative-${ID}`)).not.toBeInTheDocument()
  })

  it('a settled balance says Settled', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account({ balance: 0 }) })
    renderView()
    await screen.findByTestId('manager-partner-balance')
    expect(screen.getByText('Settled')).toBeInTheDocument()
  })

  it('a stale balance is approximate and says so with an icon and a word', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account({ stale: true }) })
    renderView()
    expect(await screen.findByTestId('manager-partner-balance')).toHaveTextContent('≈ 120.00 USD')
    expect(screen.getByText('CheekyCheeseIT owes you ≈ 120.00 USD')).toBeInTheDocument()
    expect(screen.getByTestId(`partner-account-stale-${ID}`)).toHaveTextContent('Approximate rate')
  })

  it('an unknown balance shows Unknown and the status note, never 0.00 USD and no sentence', async () => {
    summaryMock.mockResolvedValue({
      partnerAccount: account({
        legacy: null,
        balance: null,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
      }),
    })
    renderView()
    const balance = await screen.findByTestId('manager-partner-balance')
    expect(balance).toHaveTextContent('Unknown')
    expect(balance).not.toHaveTextContent('0.00 USD')
    expect(screen.getByRole('status')).toHaveTextContent('Your balance is temporarily unknown')
    expect(screen.queryByText(/CheekyCheeseIT/)).not.toBeInTheDocument()
  })

  it('a response without the account shows the error, not a skeleton that never ends', async () => {
    summaryMock.mockResolvedValue({} as ManagerFinanceSummaryDto)
    renderView()
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your account")
    expect(screen.queryByTestId('manager-stats-skeleton')).not.toBeInTheDocument()
  })

  it('a failed load shows the error with a retry', async () => {
    summaryMock.mockRejectedValueOnce(new Error('boom'))
    renderView()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn't load your account")
    summaryMock.mockResolvedValueOnce({ partnerAccount: account() })
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('manager-partner-balance')).toHaveTextContent('120.00 USD')
  })
})
