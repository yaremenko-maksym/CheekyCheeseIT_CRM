/**
 * `ManagerStatsView` (MANAGER `/stats`, `docs/design/partner-accounts.md` §5): the manager's own account only —
 * the company-wide list is never requested.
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

import { cutoffMonthLabel } from '../components/partner-accounts/partner-format'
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

describe('ManagerStatsView (§5)', () => {
  it('loads behind four tile skeletons and a breakdown skeleton, hidden from assistive tech', () => {
    summaryMock.mockReturnValue(new Promise(() => {}))
    renderView()
    const skeleton = screen.getByTestId('manager-stats-skeleton')
    expect(skeleton).toHaveAttribute('aria-hidden', 'true')
    // eslint-disable-next-line testing-library/no-node-access
    expect(skeleton.firstElementChild!.children).toHaveLength(4)
    // QA-R8-LOW-1: the real tiles render with a value-height placeholder, plus a direction line and
    // a breakdown block of the loaded heights, so the page does not jump when the figures land.
    // eslint-disable-next-line testing-library/no-node-access
    const values = skeleton.querySelectorAll('[data-slot="stat-value-skeleton"]')
    expect(values).toHaveLength(4)
    values.forEach((v) => expect(v).toHaveClass('h-8', 'w-32'))
    // eslint-disable-next-line testing-library/no-node-access
    expect(skeleton.querySelector('[data-slot="stat-value"]')).toBeNull()
    expect(screen.getByTestId('manager-direction-skeleton')).toHaveClass(
      'h-5',
      'w-64',
      'max-w-full',
    )
    expect(screen.getByTestId('manager-breakdown-skeleton')).toHaveClass('h-[158px]', 'w-full')
    expect(screen.queryByText('The company owes you')).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-partner-balance')).not.toBeInTheDocument()
  })

  it('keys under finance-summary so a payout invalidates it', () => {
    expect(MANAGER_SUMMARY_QUERY_KEY).toEqual(['finance-summary', 'manager'])
  })

  it('shows the four figures and the direction, and never requests the company-wide list', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account() })
    renderView()
    const balance = await screen.findByTestId('manager-partner-balance')
    expect(balance).toHaveTextContent('$120.00')
    expect(screen.queryByTestId('manager-stats-skeleton')).not.toBeInTheDocument()
    // eslint-disable-next-line testing-library/no-node-access
    expect(document.querySelector('[data-slot="stat-value-skeleton"]')).toBeNull()
    expect(screen.queryByTestId('manager-direction-skeleton')).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-breakdown-skeleton')).not.toBeInTheDocument()
    expect(screen.getByText('$100.00')).toBeInTheDocument()
    // Earned shows twice: the stat card and the breakdown total under it.
    expect(screen.getAllByText('$50.00')).toHaveLength(2)
    expect(screen.getByText('$30.00')).toBeInTheDocument()
    expect(screen.getByText('The company owes you')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('My partner account')
    expect(listMock).not.toHaveBeenCalled()
  })

  it('titles the four tiles in order, and a positive balance stays blue', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account() })
    renderView()
    const balance = await screen.findByTestId('manager-partner-balance')
    // eslint-disable-next-line testing-library/no-node-access
    const tiles = [...balance.parentElement!.children].map((c) => c.textContent)
    // Title, then value; the visible hint follows (checked per tile below).
    expect(tiles).toEqual([
      expect.stringMatching(/^Earlier balance\$100\.00/),
      expect.stringMatching(/^Earned\$50\.00/),
      expect.stringMatching(/^In hand\$30\.00/),
      expect.stringMatching(/^Balance\$120\.00/),
    ])
    expect(within(balance).getByText('$120.00')).toHaveClass('text-blue-500')
  })

  it.each([
    [0, () => `The manager's share of the admins' shared money up to ${cutoffMonthLabel()}.`],
    [
      1,
      () => `Your share of project profit from ${cutoffMonthLabel()} on, minus your settlements.`,
    ],
    [2, () => 'Money the manager received and has not yet handed over or spent.'],
    [
      3,
      () =>
        'Balance = earlier balance + earned − in hand. Positive: the company owes the manager. Negative: the manager owes the company.',
    ],
  ])('tile %i explains itself in visible text, not a hover-only tooltip', async (index, hint) => {
    // QA-R2-L-3: a tooltip on a bare icon never reaches keyboard, screen reader or touch.
    // The month label reads the active locale, so it is built after the en catalog loads.
    summaryMock.mockResolvedValue({ partnerAccount: account() })
    renderView()
    const balance = await screen.findByTestId('manager-partner-balance')
    // eslint-disable-next-line testing-library/no-node-access
    const tile = balance.parentElement!.children[index]! as HTMLElement
    expect(within(tile).getByText(hint())).toBeVisible()
    // eslint-disable-next-line testing-library/no-node-access
    expect(tile.querySelector('.cursor-help')).toBeNull()
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it.each([
    [-0.004, '$0.00', 'text-blue-500'],
    [-0.005, '−$0.01', 'text-red-500'],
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

  it('a negative balance is red and says the manager owes the company', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account({ balance: -40, negative: true }) })
    renderView()
    const balance = await screen.findByTestId('manager-partner-balance')
    expect(balance).toHaveTextContent('−$40.00')
    expect(within(balance).getByText('−$40.00')).toHaveClass('text-red-500')
    expect(screen.getByText('You owe the company')).toBeInTheDocument()
  })

  it('a stale balance is approximate', async () => {
    summaryMock.mockResolvedValue({ partnerAccount: account({ stale: true }) })
    renderView()
    expect(await screen.findByTestId('manager-partner-balance')).toHaveTextContent('≈ $120.00')
  })

  it('an unknown balance shows Unknown and the status note, never $0.00', async () => {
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
    expect(balance).not.toHaveTextContent('$0.00')
    expect(screen.getByRole('status')).toHaveTextContent(/temporarily unavailable/)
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
    expect(await screen.findByTestId('manager-partner-balance')).toHaveTextContent('$120.00')
  })
})
