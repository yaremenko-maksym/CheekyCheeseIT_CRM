/**
 * `PartnerAccountsSection` (ADMIN `/stats`, `docs/design/partner-accounts.md` §3, §4): the list
 * states, the table vs card layouts, the unknown row, the stale footnote and the drill-down sheet.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { PartnerAccountDto, PartnerAccountsListDto } from '@crm/shared'
import { DEVICE_QUERIES, type DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const listMock = vi.fn<() => Promise<PartnerAccountsListDto>>()
vi.mock('../../finance/api', () => ({
  PARTNER_ACCOUNTS_QUERY_KEY: ['finance', 'partner-accounts'],
  partnerAccountsApi: { list: () => listMock() },
}))

import { PartnerAccountsSection } from '../components/partner-accounts/PartnerAccountsSection'

beforeAll(async () => {
  await loadCatalog('en')
})

const realMatchMedia = window.matchMedia
function setDevice(device: DeviceClass) {
  window.matchMedia = ((query: string) => ({
    matches: device === 'desktop' || (device === 'tablet' && query === DEVICE_QUERIES.tablet),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
}
beforeEach(() => {
  listMock.mockReset()
  setDevice('desktop')
})
afterEach(() => {
  window.matchMedia = realMatchMedia
})

const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'
const OWNER = '00000000-0000-4000-8000-000000000009'

function account(over: Partial<PartnerAccountDto> = {}): PartnerAccountDto {
  return {
    userId: A,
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

function list(accounts: PartnerAccountDto[]): PartnerAccountsListDto {
  return {
    accounts,
    owners: [{ userId: OWNER, displayName: 'Owner', holdingAfterCutoff: 10, stale: false }],
  }
}

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  return render(<PartnerAccountsSection />, { wrapper })
}

describe('PartnerAccountsSection — states (§3.3)', () => {
  it('shows the skeleton while loading, hidden from assistive tech', () => {
    listMock.mockReturnValue(new Promise(() => {}))
    renderSection()
    expect(screen.getByTestId('partner-accounts-skeleton')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('stats-partner-accounts')).toHaveTextContent('Partner accounts')
  })

  it('shows the error with a retry that refetches', async () => {
    listMock.mockRejectedValueOnce(new Error('boom'))
    renderSection()
    const alert = await screen.findByTestId('partner-accounts-error')
    expect(alert).toHaveTextContent("Couldn't load partner accounts")
    listMock.mockResolvedValueOnce(list([account()]))
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId(`partner-account-row-${A}`)).toBeInTheDocument()
    expect(listMock).toHaveBeenCalledTimes(2)
  })

  it('shows the empty state when there are no managers, owners still listed', async () => {
    listMock.mockResolvedValue(list([]))
    renderSection()
    expect(await screen.findByTestId('partner-accounts-empty')).toHaveTextContent('No managers yet')
    expect(screen.getByTestId('stats-owner-holdings')).toHaveTextContent('Owner')
  })
})

describe('PartnerAccountsSection — layout per device (§3.1, §9)', () => {
  const rows = () => [
    account({ userId: B, displayName: 'Archived', archived: true }),
    account({ userId: A, displayName: 'Active' }),
  ]

  it('desktop: a table with a Status column, active managers before archived ones', async () => {
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    const table = await screen.findByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeInTheDocument()
    const names = within(table)
      .getAllByRole('rowheader')
      .map((h) => h.textContent)
    expect(names[0]).toContain('Active')
    expect(names[1]).toContain('Archived')
    expect(screen.getByTestId(`partner-account-balance-${A}`)).toHaveTextContent('$120.00')
  })

  it('tablet: the same table without the Status column', async () => {
    setDevice('tablet')
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    const table = await screen.findByRole('table')
    expect(within(table).queryByRole('columnheader', { name: 'Status' })).not.toBeInTheDocument()
  })

  it('mobile: a card per manager with a full-width Details button', async () => {
    setDevice('mobile')
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    const card = await screen.findByTestId(`partner-account-row-${A}`)
    expect(card.tagName).toBe('LI')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Account details for Active' })).toHaveClass(
      'min-h-11',
      'w-full',
    )
  })
})

describe('PartnerAccountsSection — unknown and stale (§3.2)', () => {
  it('an unknown balance gets a message row the name cell points at, never $0.00', async () => {
    listMock.mockResolvedValue(
      list([
        account({
          legacy: null,
          balance: null,
          legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
        }),
      ]),
    )
    renderSection()
    const msg = await screen.findByTestId(`partner-account-legacy-error-${A}`)
    expect(msg).toHaveTextContent(
      "Can't compute the earlier balance: there must be exactly one other partner. The balance is not shown until this is fixed.",
    )
    expect(screen.getByRole('rowheader', { name: /Kostya/ })).toHaveAttribute(
      'aria-describedby',
      msg.id,
    )
    expect(screen.getByTestId(`partner-account-balance-${A}`)).toHaveTextContent('Unknown')
  })

  it('a stale balance is marked approximate and the footnote appears', async () => {
    listMock.mockResolvedValue(list([account({ stale: true })]))
    renderSection()
    expect(await screen.findByTestId(`partner-account-balance-${A}`)).toHaveTextContent('≈ $120.00')
    expect(screen.getByText(/approximate NBU exchange rate/)).toBeInTheDocument()
  })

  it('no footnote when nothing is stale', async () => {
    listMock.mockResolvedValue(list([account()]))
    renderSection()
    await screen.findByTestId(`partner-account-row-${A}`)
    expect(screen.queryByText(/approximate NBU exchange rate/)).not.toBeInTheDocument()
  })
})

describe('PartnerAccountsSection — drill-down sheet (§4)', () => {
  it('Details opens the sheet for that manager; Close closes it', async () => {
    listMock.mockResolvedValue(list([account(), account({ userId: B, displayName: 'Other' })]))
    renderSection()
    await userEvent.click(await screen.findByTestId(`partner-account-details-${A}`))
    const dialog = await screen.findByRole('dialog', { name: 'Account: Kostya' })
    expect(within(dialog).getByTestId('partner-account-sheet')).toHaveTextContent('Kostya')
    expect(within(dialog).getByText('All amounts in USD.')).toBeInTheDocument()
    // The sheet's own X and the footer button are both "Close"; the footer one is the 44px target.
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!)
    await waitFor(() =>
      expect(screen.queryByTestId('partner-account-sheet')).not.toBeInTheDocument(),
    )
  })
})
