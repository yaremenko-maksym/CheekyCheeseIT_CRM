/* eslint-disable testing-library/no-node-access, testing-library/no-container --
   these tests pin token classes and an icon that have no role or label to query by */
/**
 * Unit tests for the partner-account building blocks (`docs/design/partner-accounts.md`
 * §3, §4): the money figure, the markers, the owner block, the late rows and the detail.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  render as rtlRender,
  screen,
  fireEvent,
  within,
  type RenderResult,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import type { PartnerAccountDto } from '@crm/shared'
import { DEVICE_QUERIES, type DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { PartnerBalanceFigure } from '../components/partner-accounts/PartnerBalanceFigure'
import {
  PartnerAccountMarkers,
  StaleBadge,
} from '../components/partner-accounts/PartnerAccountMarkers'
import { OwnerHoldings } from '../components/partner-accounts/OwnerHoldings'
import { LateLegacyRows } from '../components/partner-accounts/LateLegacyRows'
import {
  DirectionSentence,
  PartnerAccountDetail,
} from '../components/partner-accounts/PartnerAccountDetail'

beforeAll(async () => {
  await loadCatalog('en')
})

function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

const realMatchMedia = window.matchMedia
function setDevice(device: DeviceClass) {
  window.matchMedia = ((query: string) => ({
    matches: device === 'desktop' || (device === 'tablet' && query === DEVICE_QUERIES.tablet),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
}
afterEach(() => {
  window.matchMedia = realMatchMedia
})

const ID = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const P1 = '00000000-0000-4000-8000-0000000000a1'
const P2 = '00000000-0000-4000-8000-0000000000a2'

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

function lateRow(i: number, over: Record<string, unknown> = {}) {
  return {
    transactionId: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
    userId: ID,
    type: 'ADMIN_INCOME',
    periodMonth: '2026-11',
    txDate: `2026-12-${String(i).padStart(2, '0')}T10:00:00.000Z`,
    amount: '10.00',
    currency: 'USD',
    usd: i,
    ...over,
  }
}

describe('PartnerBalanceFigure (§3.4)', () => {
  it('renders an unknown value as the muted Unknown label with an icon, never 0.00 USD', () => {
    const { container } = render(<PartnerBalanceFigure value={null} testId="fig" />)
    const fig = screen.getByTestId('fig')
    expect(fig).toHaveTextContent(/^Unknown$/)
    expect(fig).toHaveClass('text-muted-foreground')
    expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  })

  it('takes an override for the unknown label', () => {
    render(<PartnerBalanceFigure value={null} unknownLabel="n/a" testId="fig" />)
    expect(screen.getByTestId('fig')).toHaveTextContent(/^n\/a$/)
  })

  it('strong + negative is semibold and destructive', () => {
    render(<PartnerBalanceFigure value={-12.5} emphasis="strong" testId="fig" />)
    const fig = screen.getByTestId('fig')
    expect(fig).toHaveTextContent('−12.50 USD')
    expect(fig).toHaveClass('font-semibold', 'text-destructive', 'tabular-nums')
    expect(fig).not.toHaveClass('text-foreground')
  })

  it('strong + a negative that rounds to zero is not destructive', () => {
    render(<PartnerBalanceFigure value={-0.004} emphasis="strong" testId="fig" />)
    expect(screen.getByTestId('fig')).toHaveClass('text-foreground')
    expect(screen.getByTestId('fig')).not.toHaveClass('text-destructive')
  })

  it('normal emphasis never paints a negative red and is not semibold', () => {
    render(<PartnerBalanceFigure value={-12.5} testId="fig" />)
    const fig = screen.getByTestId('fig')
    expect(fig).toHaveClass('text-foreground')
    expect(fig).not.toHaveClass('text-destructive')
    expect(fig).not.toHaveClass('font-semibold')
  })

  it('approximate prefixes ≈', () => {
    render(<PartnerBalanceFigure value={10} approximate testId="fig" />)
    expect(screen.getByTestId('fig')).toHaveTextContent(/^≈ 10\.00 USD$/)
  })
})

describe('PartnerAccountMarkers (§3.2)', () => {
  it('renders nothing for a plain account', () => {
    const { container } = render(<PartnerAccountMarkers account={account()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('negative: Owes the company', () => {
    render(<PartnerAccountMarkers account={account({ balance: -5, negative: true })} />)
    expect(screen.getByTestId(`partner-account-negative-${ID}`)).toHaveTextContent(
      'Owes the company',
    )
    expect(screen.getByTestId(`partner-account-negative-${ID}`)).toHaveClass('text-destructive')
  })

  it('negative (uk): the gender-neutral «Борг перед компанією»', async () => {
    await loadCatalog('uk')
    try {
      render(<PartnerAccountMarkers account={account({ balance: -5, negative: true })} />)
      expect(screen.getByTestId(`partner-account-negative-${ID}`)).toHaveTextContent(
        /^Борг перед компанією$/,
      )
    } finally {
      await loadCatalog('en')
    }
  })

  it('unknown replaces negative, never both', () => {
    render(
      <PartnerAccountMarkers
        account={account({
          legacy: null,
          balance: null,
          negative: true,
          legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
        })}
      />,
    )
    expect(screen.getByTestId(`partner-account-unknown-${ID}`)).toHaveTextContent('Balance unknown')
    expect(screen.queryByTestId(`partner-account-negative-${ID}`)).toBeNull()
  })

  it('stale and archived', () => {
    render(<PartnerAccountMarkers account={account({ stale: true, archived: true })} />)
    expect(screen.getByTestId(`partner-account-stale-${ID}`)).toHaveTextContent('Approximate rate')
    expect(screen.getByTestId(`partner-account-archived-${ID}`)).toHaveTextContent('Archived')
  })

  it('StaleBadge uses the yellow tokens', () => {
    render(<StaleBadge testId="s" />)
    expect(screen.getByTestId('s')).toHaveClass('border-yellow-muted', 'bg-yellow-subtle')
  })
})

describe('OwnerHoldings (§3.3)', () => {
  it('renders nothing without owners', () => {
    const { container } = render(<OwnerHoldings owners={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows each owner with the figure, ≈ and the stale badge when stale', () => {
    render(
      <OwnerHoldings
        owners={[
          { userId: ID, displayName: 'Max', holdingAfterCutoff: 1500, stale: false },
          { userId: OTHER, displayName: 'Ira', holdingAfterCutoff: -20, stale: true },
        ]}
      />,
    )
    const block = screen.getByTestId('stats-owner-holdings')
    expect(within(block).getByRole('heading')).toHaveTextContent(
      'In hand with the owner since December 2026',
    )
    expect(block).toHaveTextContent('Not a partner account: money the owner holds')
    const max = screen.getByTestId(`owner-holding-${ID}`)
    expect(max).toHaveTextContent('Max1,500.00 USD')
    expect(within(max).queryByText('Approximate rate')).toBeNull()
    const ira = screen.getByTestId(`owner-holding-${OTHER}`)
    expect(ira).toHaveTextContent('≈ −20.00 USD')
    expect(screen.getByTestId(`partner-account-stale-${OTHER}`)).toBeInTheDocument()
  })
})

describe('LateLegacyRows (§4.4)', () => {
  const people = new Map([[ID, 'Kostya']])

  it('a transfer between the two partners renders one row per holding, with distinct keys, counted as one entry', () => {
    setDevice('desktop')
    const both = new Map([
      [ID, 'Kostya'],
      [OTHER, 'Owner'],
    ])
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      render(
        <LateLegacyRows
          rows={[lateRow(1, { usd: -5 }), lateRow(1, { userId: OTHER, usd: 5 })]}
          people={both}
        />,
      )
      const body = within(screen.getByTestId('partner-account-late-rows'))
        .getAllByRole('row')
        .slice(1)
      expect(body).toHaveLength(2)
      expect(body.map((r) => r.textContent).join(' ')).toMatch(/Kostya.*Owner|Owner.*Kostya/)
      expect(screen.getByTestId('partner-account-late-rows')).toHaveTextContent(
        'Late entries for November 2026 and earlier (1 entry)',
      )
      expect(err.mock.calls.flat().join(' ')).not.toMatch(/same key/)
    } finally {
      err.mockRestore()
    }
  })

  it('renders nothing without rows', () => {
    setDevice('desktop')
    const { container } = render(<LateLegacyRows rows={[]} people={people} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('desktop: heading with a plural count, newest first, first 5, then Show all', () => {
    setDevice('desktop')
    const rows = [1, 2, 3, 4, 5, 6].map((i) => lateRow(i))
    render(<LateLegacyRows rows={rows} people={people} />)
    const block = screen.getByTestId('partner-account-late-rows')
    expect(block).toHaveTextContent('Late entries for November 2026 and earlier (6 entries)')
    expect(block).toHaveTextContent('booked on or after 1 December')
    const headers = within(block)
      .getAllByRole('columnheader')
      .map((h) => h.textContent)
    expect(headers).toEqual(['Date', 'Person', 'Type', 'Amount', 'Impact, USD'])
    let body = within(block).getAllByRole('row').slice(1)
    expect(body).toHaveLength(5)
    expect(body[0]).toHaveTextContent('6.00 USD')
    expect(body[4]).toHaveTextContent('2.00 USD')
    expect(body[0]).toHaveTextContent('Kostya')
    expect(body[0]).toHaveTextContent('Project income')
    expect(within(body[0]!).getAllByRole('cell')[0]).toHaveTextContent(/^06\/12\/26$/)
    const toggle = within(block).getByRole('button', { name: 'Show all (6)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    body = within(block).getAllByRole('row').slice(1)
    expect(body).toHaveLength(6)
    expect(body[5]).toHaveTextContent('1.00 USD')
    fireEvent.click(toggle)
    expect(within(block).getAllByRole('row').slice(1)).toHaveLength(5)
  })

  it('heading counts transactions, Show all counts rows: 3 transfers = 6 rows, 3 entries', () => {
    setDevice('desktop')
    const rows = [1, 2, 3].flatMap((i) => [lateRow(i), lateRow(i, { userId: OTHER, usd: -i })])
    render(<LateLegacyRows rows={rows} people={people} />)
    const block = screen.getByTestId('partner-account-late-rows')
    expect(block).toHaveTextContent('Late entries for November 2026 and earlier (3 entries)')
    expect(within(block).getByRole('button', { name: 'Show all (6)' })).toBeInTheDocument()
  })

  it('no Show all at exactly 5 rows; singular heading for one row', () => {
    setDevice('desktop')
    const { unmount } = render(
      <LateLegacyRows rows={[1, 2, 3, 4, 5].map((i) => lateRow(i))} people={people} />,
    )
    expect(screen.queryByRole('button')).toBeNull()
    unmount()
    render(<LateLegacyRows rows={[lateRow(1)]} people={people} />)
    expect(screen.getByTestId('partner-account-late-rows')).toHaveTextContent(
      'Late entries for November 2026 and earlier (1 entry)',
    )
  })

  it('both renderings are mounted; a container query (not the viewport) decides which shows', () => {
    setDevice('desktop')
    render(<LateLegacyRows rows={[lateRow(1)]} people={people} />)
    const block = screen.getByTestId('partner-account-late-rows')
    expect(block).toHaveClass('@container')
    // jsdom has no container queries: pin the classes that do the switch, not the layout.
    expect(screen.getByTestId('partner-account-late-rows-list')).toHaveClass('@min-[24rem]:hidden')
    expect(screen.getByTestId('partner-account-late-rows-table')).toHaveClass(
      'hidden',
      '@min-[24rem]:block',
    )
    expect(
      within(screen.getByTestId('partner-account-late-rows-table')).getByRole('table'),
    ).toBeInTheDocument()
  })

  it('the stacked list: an unknown person is named as such and an unknown type stays raw', () => {
    setDevice('mobile')
    render(
      <LateLegacyRows
        rows={[lateRow(1, { userId: OTHER, type: 'SOMETHING_NEW' })]}
        people={people}
      />,
    )
    const block = screen.getByTestId('partner-account-late-rows-list')
    const item = within(block).getByRole('listitem')
    expect(item).toHaveTextContent('01/12/26, Unknown person')
    expect(screen.getByTestId('partner-account-late-rows').textContent).not.toMatch(/[·—]/)
    expect(item).toHaveTextContent('SOMETHING_NEW')
    expect(item).toHaveTextContent('1.00 USD')
  })
})

describe('DirectionSentence (§4.2 item 1)', () => {
  it.each([
    ['ADMIN', 120, 'You owe the manager'],
    ['ADMIN', -5, 'The manager owes you'],
    // Owner 2026-12-12: the MANAGER sentence names CheekyCheeseIT and the amount.
    ['MANAGER', 120, 'CheekyCheeseIT owes you 120.00 USD'],
    ['MANAGER', -5, 'You owe CheekyCheeseIT 5.00 USD'],
    ['ADMIN', -0.004, 'Settled'],
    ['MANAGER', -0.004, 'Settled'],
  ] as const)('%s viewer, balance %s → %s', (viewer, balance, text) => {
    render(<DirectionSentence account={account({ balance })} viewer={viewer} />)
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it.each([
    ['ADMIN', 0, 'Розраховано'],
    ['MANAGER', 0, 'Розраховано'],
    ['MANAGER', -5, 'Ви винні CheekyCheeseIT 5,00 USD'],
    ['MANAGER', 120, 'CheekyCheeseIT винна вам 120,00 USD'],
  ] as const)('uk: %s viewer, balance %s → «%s»', async (viewer, balance, text) => {
    await loadCatalog('uk')
    try {
      render(<DirectionSentence account={account({ balance })} viewer={viewer} />)
      expect(screen.getByText(text)).toBeInTheDocument()
    } finally {
      await loadCatalog('en')
    }
  })

  it('says nothing while the balance is unknown', () => {
    const { container } = render(
      <DirectionSentence
        account={account({
          legacy: null,
          balance: null,
          legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
        })}
        viewer="ADMIN"
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('says nothing for a legacy error even when the DTO still carries a balance', () => {
    const { container } = render(
      <DirectionSentence
        account={account({ legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS' })}
        viewer="ADMIN"
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('PartnerAccountDetail (§4.2)', () => {
  const drilldown = [
    { projectId: P1, projectName: 'Alpha', periodMonth: '2026-12', earned: 20 },
    { projectId: P2, projectName: 'Beta', periodMonth: '2026-12', earned: 10 },
    { projectId: P1, projectName: 'Alpha', periodMonth: '2027-01', earned: 20 },
  ]

  it('shows the equation, the direction and the breakdown with the API total', () => {
    setDevice('desktop')
    render(<PartnerAccountDetail account={account({ drilldown })} viewer="ADMIN" />)
    const terms = screen.getAllByRole('term').map((t) => t.textContent)
    expect(terms[0]).toContain('Earlier balance')
    expect(terms[0]).toContain(
      "The manager's share of the admins' shared money up to December 2026.",
    )
    expect(terms[1]).toContain('Earned')
    expect(terms[1]).toContain(
      "Share of project profit from December 2026 on, minus the manager's settlements.",
    )
    expect(terms[2]).toContain('In hand')
    expect(terms.map((t) => t?.charAt(0))).toEqual(['E', '+', '−', '='])
    // The Balance line has no hint: its term is the op and the label, no empty hint line.
    expect(screen.getAllByRole('term')[3]).toHaveTextContent(/^=Balance$/)
    expect(screen.getAllByRole('term')[3]!.children).toHaveLength(1)
    const defs = screen.getAllByRole('definition').map((d) => d.textContent?.replace(/\s/g, ' '))
    expect(defs).toEqual(['100.00 USD', '50.00 USD', '30.00 USD', '120.00 USD'])
    expect(screen.getByText('You owe the manager')).toBeInTheDocument()

    expect(screen.getByRole('radiogroup', { name: 'Earnings breakdown' })).toBeInTheDocument()
    const byProject = screen.getByTestId('partner-breakdown-project')
    const byPeriod = screen.getByTestId('partner-breakdown-period')
    expect(byProject).toHaveAccessibleName('By project')
    expect(byProject).toHaveAttribute('aria-checked', 'true')
    expect(byPeriod).toHaveAccessibleName('By period')
    const rows = () => screen.getAllByRole('row').map((r) => r.textContent?.replace(/\s/g, ' '))
    expect(rows()).toEqual(['Alpha40.00 USD', 'Beta10.00 USD', 'Total50.00 USD'])
    fireEvent.click(byPeriod)
    expect(rows()).toEqual(['January 202720.00 USD', 'December 202630.00 USD', 'Total50.00 USD'])
    fireEvent.click(byProject)
    expect(rows()).toEqual(['Alpha40.00 USD', 'Beta10.00 USD', 'Total50.00 USD'])
  })

  it('no late rows: the Earlier-balance group holds only its equation line', () => {
    render(<PartnerAccountDetail account={account({ lateLegacyRows: [] })} viewer="ADMIN" />)
    const earlier = screen.getAllByRole('term')[0]!.closest('dl')!.parentElement!
    expect(earlier.children).toHaveLength(1)
  })

  it('late rows sit under the Earlier-balance line, outside every <dl> (only dt + dd inside)', () => {
    setDevice('desktop')
    const { container } = render(
      <PartnerAccountDetail account={account({ lateLegacyRows: [lateRow(1)] })} viewer="ADMIN" />,
    )
    const late = screen.getByTestId('partner-account-late-rows')
    expect(late.closest('dl')).toBeNull()
    // Visual order kept: the late rows follow the Earlier-balance line and precede the Earned line.
    const [earlierTerm, earnedTerm] = screen.getAllByRole('term')
    expect(
      earlierTerm!.compareDocumentPosition(late) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      late.compareDocumentPosition(earnedTerm!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    for (const group of container.querySelectorAll('dl > *')) {
      expect([...group.children].map((c) => c.tagName)).toEqual(['DT', 'DD'])
    }
  })

  it('empty drill-down shows the empty line and still the total', () => {
    render(<PartnerAccountDetail account={account({ earned: 0 })} viewer="ADMIN" />)
    expect(screen.getAllByRole('row').map((r) => r.textContent?.replace(/\s/g, ' '))).toEqual([
      'No earnings yet',
      'Total0.00 USD',
    ])
  })

  it('unknown: the reason, no direction, and the balance reads Unknown', () => {
    render(
      <PartnerAccountDetail
        account={account({
          legacy: null,
          balance: null,
          legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
        })}
        viewer="ADMIN"
      />,
    )
    // The section's table row owns the `partner-account-legacy-error-*` testid; the sheet must not repeat it.
    expect(screen.queryByTestId(`partner-account-legacy-error-${ID}`)).toBeNull()
    expect(screen.getByText(/Can't compute the earlier balance/).closest('p')).toHaveTextContent(
      "Can't compute the earlier balance: there must be exactly one other partner. The balance is not shown until this is fixed.",
    )
    expect(screen.queryByText(/owes/)).toBeNull()
    const defs = screen.getAllByRole('definition').map((d) => d.textContent?.replace(/\s/g, ' '))
    expect(defs).toEqual(['Unknown', '50.00 USD', '30.00 USD', 'Unknown'])
  })

  it('unknown without an error code says the earlier balance is unavailable', () => {
    render(
      <PartnerAccountDetail account={account({ legacy: null, balance: null })} viewer="MANAGER" />,
    )
    expect(screen.getByText('The earlier balance is unavailable.')).toBeInTheDocument()
    expect(screen.getByText('The earlier balance is unavailable.').closest('p')).toHaveTextContent(
      'The earlier balance is unavailable.',
    )
  })

  it('stale: the balance carries ≈', () => {
    render(<PartnerAccountDetail account={account({ stale: true })} viewer="ADMIN" />)
    expect(screen.getAllByRole('definition')[3]).toHaveTextContent(/^≈ 120\.00 USD$/)
  })

  it('late rows show for the ADMIN viewer only, named from the account itself', () => {
    setDevice('desktop')
    const a = account({ lateLegacyRows: [lateRow(1)] })
    const { unmount } = render(<PartnerAccountDetail account={a} viewer="ADMIN" />)
    expect(screen.getByTestId('partner-account-late-rows')).toHaveTextContent('Kostya')
    unmount()
    render(<PartnerAccountDetail account={a} viewer="MANAGER" />)
    expect(screen.queryByTestId('partner-account-late-rows')).toBeNull()
  })
})

describe('SO-1: every consumer follows the displayed cents, not the server flag', () => {
  it.each([
    [-0.004, false, '0.00 USD', 'Settled'],
    [-0.005, true, '−0.01 USD', 'The manager owes you'],
  ] as const)(
    'balance %s: negative=%s, shown as %s, says %s',
    (balance, negative, text, sentence) => {
      // the server flag says the opposite of the displayed cents
      const a = account({ balance, negative: !negative })
      render(
        <>
          <PartnerAccountMarkers account={a} />
          <DirectionSentence account={a} viewer="ADMIN" />
          <PartnerBalanceFigure value={a.balance} emphasis="strong" testId="fig" />
        </>,
      )
      const figure = screen.getByTestId('fig')
      expect(figure).toHaveTextContent(text)
      expect(figure.classList.contains('text-destructive')).toBe(negative)
      expect(screen.queryByTestId(`partner-account-negative-${ID}`) !== null).toBe(negative)
      expect(screen.getByText(sentence)).toBeInTheDocument()
    },
  )
})
