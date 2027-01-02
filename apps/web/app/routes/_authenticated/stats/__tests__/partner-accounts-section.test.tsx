/**
 * `PartnerAccountsSection` (ADMIN `/stats`, `docs/design/partner-accounts.md` §3, §4): the list
 * states, the table vs card layouts, the unknown row, the stale footnote and the drill-down sheet.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ComponentProps, ReactNode } from 'react'
import type { PartnerAccountDto, PartnerAccountsListDto, UncountedProfitRow } from '@crm/shared'
import { DEVICE_QUERIES, type DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { ResponsiveSheet as RealSheet } from '@/components/ui/responsive-sheet'

const listMock = vi.fn<() => Promise<PartnerAccountsListDto>>()
vi.mock('../../finance/api', () => ({
  PARTNER_ACCOUNTS_QUERY_KEY: ['finance-summary', 'partner-accounts'],
  partnerAccountsApi: { list: () => listMock() },
}))

// The real sheet, wrapped only to read the mobile-only `detents` prop happy-dom cannot show.
const sheetProps: ComponentProps<typeof RealSheet>[] = []
vi.mock('@/components/ui/responsive-sheet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/responsive-sheet')>()
  return {
    ...actual,
    ResponsiveSheet: (props: ComponentProps<typeof RealSheet>) => {
      sheetProps.push(props)
      return <actual.ResponsiveSheet {...props} />
    },
  }
})

import { PartnerAccountsSection } from '../components/partner-accounts/PartnerAccountsSection'

beforeAll(async () => {
  await loadCatalog('en')
})

const realMatchMedia = window.matchMedia
/**
 * `wide` = the 80rem query the Status column waits for (a 1280+ screen); a 1024 laptop is not wide.
 * `column` = the 90rem query from which the section is the narrow column beside the chart.
 */
function setDevice(device: DeviceClass, wide = device === 'desktop', column = false) {
  window.matchMedia = ((query: string) => ({
    matches:
      query === '(max-width: 63.99rem), (min-width: 90rem)'
        ? column || device === 'mobile'
        : query === '(min-width: 80rem)'
          ? wide
          : device === 'desktop' || (device === 'tablet' && query === DEVICE_QUERIES.tablet),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
}
beforeEach(() => {
  listMock.mockReset()
  sheetProps.length = 0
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
    legacyBreakdown: null,
    ...over,
  }
}

function list(
  accounts: PartnerAccountDto[],
  uncountedRows: PartnerAccountsListDto['uncountedRows'] = [],
): PartnerAccountsListDto {
  return {
    accounts,
    uncountedRows,
    owners: [{ userId: OWNER, displayName: 'Owner', holdingAfterCutoff: 10, stale: false }],
  }
}

function renderSection(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  return render(<PartnerAccountsSection />, { wrapper })
}

describe('PartnerAccountsSection — rows no figure counts (backlog 509)', () => {
  const row = (n: number, over: Partial<UncountedProfitRow> = {}): UncountedProfitRow => ({
    transactionId: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
    type: 'EXPENSE',
    managerId: A,
    projectName: `P${n}`,
    periodMonth: '2026-12',
    amount: '100.000000',
    currency: 'USD',
    reason: 'NO_MANAGER_SHARE',
    ...over,
  })

  it('shows nothing when every profit row is counted', async () => {
    listMock.mockResolvedValue(list([account()]))
    renderSection()
    await screen.findByTestId('stats-owner-holdings')
    expect(screen.queryByTestId('partner-accounts-uncounted-rows')).toBeNull()
  })

  it('counts the rows and names the project, the reason and the manager of each', async () => {
    listMock.mockResolvedValue(
      list(
        [account()],
        [
          row(1),
          row(2, { type: 'DROP_INCOME', managerId: null, projectName: null, reason: 'NO_SHARES' }),
          row(3, { type: 'NEW_TYPE', managerId: B }),
        ],
      ),
    )
    renderSection()
    const block = await screen.findByTestId('partner-accounts-uncounted-rows')
    expect(block).toHaveTextContent('Not counted in the figures (3 entries)')
    expect(block).toHaveTextContent(
      'A share is missing on these entries, so “Earned” and “Balance” may be inaccurate.',
    )
    const items = within(block).getAllByRole('listitem')
    // `\s` also matches the no-break space of the formatted amount.
    expect(items.map((i) => i.textContent?.replace(/\s/g, ' '))).toEqual([
      'P1, December 2026100.00 USDExpense, no manager share was recorded, Kostya',
      'December 2026100.00 USDDrop income, no senior or drop share was recorded',
      'P3, December 2026100.00 USDNEW_TYPE, no manager share was recorded, Unknown person',
    ])
    expect(within(block).queryByRole('button')).toBeNull()
  })

  it('shows exactly 5 rows with no button: there is nothing more to show', async () => {
    listMock.mockResolvedValue(
      list(
        [account()],
        [1, 2, 3, 4, 5].map((n) => row(n)),
      ),
    )
    renderSection()
    const block = await screen.findByTestId('partner-accounts-uncounted-rows')
    expect(within(block).getAllByRole('listitem')).toHaveLength(5)
    expect(within(block).queryByRole('button')).toBeNull()
  })

  it('shows the first 5 rows until «Show all» is pressed', async () => {
    listMock.mockResolvedValue(
      list(
        [account()],
        [1, 2, 3, 4, 5, 6].map((n) => row(n)),
      ),
    )
    renderSection()
    const block = await screen.findByTestId('partner-accounts-uncounted-rows')
    expect(within(block).getAllByRole('listitem')).toHaveLength(5)
    const toggle = within(block).getByRole('button', { name: 'Show all (6)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    // QA1947-L-1: 44 px on a touch screen (below 1024 px).
    expect(toggle).toHaveClass('min-h-11', 'lg:min-h-8')
    fireEvent.click(toggle)
    expect(within(block).getAllByRole('listitem')).toHaveLength(6)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveTextContent('Show less')
    fireEvent.click(toggle)
    expect(within(block).getAllByRole('listitem')).toHaveLength(5)
    expect(toggle).toHaveTextContent('Show all (6)')
  })
})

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
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId(`partner-account-row-${A}`)).toBeInTheDocument()
    expect(listMock).toHaveBeenCalledTimes(2)
  })

  it('a failed refresh keeps the figures and says so, in the place of the intro; the retry clears it', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    listMock.mockResolvedValueOnce(list([account()]))
    renderSection(qc)
    const row = await screen.findByTestId(`partner-account-row-${A}`)
    const intro = screen.getByText(/^Each manager/)
    expect(intro).not.toHaveClass('invisible')
    expect(screen.queryByTestId('partner-accounts-stale')).not.toBeInTheDocument()

    listMock.mockRejectedValueOnce(new Error('boom'))
    await act(() => qc.refetchQueries())
    const stale = await screen.findByTestId('partner-accounts-stale')
    expect(stale).toHaveTextContent('Not updated')
    expect(row).toBeInTheDocument()
    expect(intro).toHaveClass('invisible')
    expect(screen.queryByTestId('partner-accounts-error')).not.toBeInTheDocument()

    listMock.mockResolvedValueOnce(list([account()]))
    await userEvent.click(within(stale).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByTestId('partner-accounts-stale')).toBeNull())
    expect(listMock).toHaveBeenCalledTimes(3)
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
    account({ userId: B, displayName: 'Former', archived: true }),
    account({ userId: A, displayName: 'Active' }),
  ]

  it('desktop: a table with a Status column, active managers before archived ones', async () => {
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    const table = await screen.findByRole('table')
    // §10: a visually hidden caption names the table for screen readers.
    expect(table).toHaveAccessibleName('Partner accounts')
    expect(within(table).getByText('Partner accounts')).toHaveClass('sr-only')
    expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeInTheDocument()
    const names = within(table)
      .getAllByRole('rowheader')
      .map((h) => h.textContent)
    expect(names[0]).toContain('Active')
    expect(names[1]).toContain('Former')
    expect(screen.getByTestId(`partner-account-balance-${A}`)).toHaveTextContent('120.00 USD')
    // The Balance header explains the formula.
    expect(
      within(within(table).getByRole('columnheader', { name: /Balance/ })).getByRole('button', {
        name: 'About the balance',
      }),
    ).toBeInTheDocument()
    // Archived names are muted, active ones are not.
    expect(within(table).getByText('Former')).toHaveClass('text-muted-foreground')
    expect(within(table).getByText('Active')).toHaveClass('text-foreground')
    // Desktop: the markers live in the Status cell, not under the name.
    const archivedRow = screen.getByTestId(`partner-account-row-${B}`)
    const archivedName = within(archivedRow).getByRole('rowheader')
    expect(within(archivedName).queryByTestId(`partner-account-archived-${B}`)).toBeNull()
    expect(within(archivedRow).getByTestId(`partner-account-archived-${B}`)).toBeInTheDocument()
    // QA-R2-L-1: no trailing action column (it overflowed at 1024); the row name opens the account.
    expect(within(archivedRow).getAllByRole('cell')).toHaveLength(5)
    expect(within(table).getAllByRole('columnheader')).toHaveLength(6)
    // The four money columns: right-aligned with a floor width; name and Status are not.
    const heads = within(table).getAllByRole('columnheader')
    heads.slice(1, 5).forEach((h) => expect(h).toHaveClass('min-w-[6.5rem]', 'text-right'))
    for (const h of [heads[0], heads[5]]) expect(h).not.toHaveClass('min-w-[6.5rem]')
    // 515: the row header is read before every amount, so it is the plain name; the drill-down
    // phrase is the button's description.
    expect(archivedName).toHaveAccessibleName('Former')
    const details = within(archivedName).getByRole('button', { name: 'Former' })
    expect(details).toHaveAccessibleDescription('Account details for Former')
    expect(details).toHaveAttribute('data-testid', `partner-account-details-${B}`)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // SO-R3-3: below 80rem the Status column and markers under the name pushed a wide row past the card.
  it.each([
    { label: 'tablet', device: 'tablet' as const },
    { label: 'laptop below 1280', device: 'desktop' as const },
  ])('$label: the same table without the Status column', async ({ device }) => {
    setDevice(device, false)
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    const table = await screen.findByRole('table')
    expect(within(table).queryByRole('columnheader', { name: 'Status' })).not.toBeInTheDocument()
    // No Status cell: the markers get a full-width row of their own, which the name cell points at.
    const archivedRow = screen.getByTestId(`partner-account-row-${B}`)
    const markers = screen.getByTestId(`partner-account-markers-${B}`)
    expect(within(markers).getByTestId(`partner-account-archived-${B}`)).toBeInTheDocument()
    expect(markers).toHaveAttribute('colspan', '5')
    expect(archivedRow).not.toContainElement(markers)
    expect(within(archivedRow).getByRole('rowheader')).toHaveAttribute(
      'aria-describedby',
      `partner-account-markers-${B}`,
    )
    // A row with no marker gets no empty row.
    expect(screen.queryByTestId(`partner-account-markers-${A}`)).not.toBeInTheDocument()
    // QA-R2-L-1: no trailing action column (it overflowed at 768); the row name opens the account.
    expect(within(archivedRow).getAllByRole('cell')).toHaveLength(4)
    expect(within(table).getAllByRole('columnheader')).toHaveLength(5)
    const archivedName = within(archivedRow).getByRole('rowheader')
    expect(archivedName).toHaveAccessibleName('Former')
    // 517: the full-width markers cell names its manager as its header.
    expect(markers).toHaveAttribute('headers', archivedName.id)
    const details = within(archivedName).getByRole('button', { name: 'Former' })
    expect(details).toHaveAccessibleDescription('Account details for Former')
    expect(details).toHaveAttribute('data-testid', `partner-account-details-${B}`)
  })

  // Each marker alone earns the markers row below 80rem, not only the archived one.
  it.each([
    { label: 'negative', over: { balance: -5 }, badge: 'negative' },
    { label: 'stale', over: { stale: true }, badge: 'stale' },
  ])('below 1280 a $label-only row gets the markers row', async ({ over, badge }) => {
    setDevice('tablet', false)
    listMock.mockResolvedValue(list([account(over)]))
    renderSection()
    const markers = await screen.findByTestId(`partner-account-markers-${A}`)
    expect(within(markers).getByTestId(`partner-account-${badge}-${A}`)).toBeInTheDocument()
    expect(screen.getByRole('rowheader')).toHaveAttribute(
      'aria-describedby',
      `partner-account-markers-${A}`,
    )
  })

  // QA-R4-L-1: a divider between a manager row and that manager's own badge row cut one account in two.
  it('below 1280 the manager row has no bottom border when its badge row follows; the badge row keeps it', async () => {
    setDevice('tablet', false)
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    const archivedRow = await screen.findByTestId(`partner-account-row-${B}`)
    const tableRows = screen.getAllByRole('row')
    const markersRow = tableRows[tableRows.indexOf(archivedRow) + 1]!
    expect(within(markersRow).getByTestId(`partner-account-markers-${B}`)).toBeInTheDocument()
    expect(archivedRow).toHaveClass('border-b-0')
    expect(markersRow).not.toHaveClass('border-b-0')
    // SO-R7-L-1: the badge row reads as part of its manager row, so it takes no hover tint of its own.
    expect(markersRow).toHaveClass('hover:bg-transparent')
    // A row without a badge row keeps its divider.
    expect(screen.getByTestId(`partner-account-row-${A}`)).not.toHaveClass('border-b-0')
  })

  it('at 1280+ no manager row drops its bottom border', async () => {
    setDevice('desktop', true)
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    expect(await screen.findByTestId(`partner-account-row-${B}`)).not.toHaveClass('border-b-0')
  })

  it('below 1280 an unknown row points the name cell at both the markers and the message rows', async () => {
    setDevice('tablet', false)
    listMock.mockResolvedValue(list([account({ legacy: null, balance: null })]))
    renderSection()
    await screen.findByTestId(`partner-account-legacy-error-${A}`)
    expect(screen.getByTestId(`partner-account-markers-${A}`)).toBeInTheDocument()
    expect(screen.getByRole('rowheader')).toHaveAttribute(
      'aria-describedby',
      `partner-account-markers-${A} partner-account-legacy-error-${A}`,
    )
    const nameId = screen.getByRole('rowheader').id
    expect(nameId).not.toBe('')
    for (const id of [`partner-account-markers-${A}`, `partner-account-legacy-error-${A}`])
      expect(screen.getByTestId(id)).toHaveAttribute('headers', nameId)
  })

  // SO-R5-1 / QA-R5-L-1: one account's rows (manager, badges, "balance unknown" message) read as one group; only its last row carries the divider.
  describe('one divider per account group', () => {
    const unknown = (over: Partial<PartnerAccountDto> = {}) =>
      account({ legacy: null, balance: null, ...over })
    const rowAfter = (row: HTMLElement) => {
      const all = screen.getAllByRole('row')
      return all[all.indexOf(row) + 1]!
    }

    it('below 1280 an unknown row with badges: manager -> badges -> message, one divider after the message', async () => {
      setDevice('tablet', false)
      listMock.mockResolvedValue(list([unknown({ userId: B, archived: true }), account()]))
      renderSection()
      const manager = await screen.findByTestId(`partner-account-row-${B}`)
      const badges = rowAfter(manager)
      const message = rowAfter(badges)
      expect(within(badges).getByTestId(`partner-account-markers-${B}`)).toBeInTheDocument()
      expect(within(message).getByTestId(`partner-account-legacy-error-${B}`)).toBeInTheDocument()
      expect(manager).toHaveClass('border-b-0')
      expect(badges).toHaveClass('border-b-0')
      expect(message).not.toHaveClass('border-b-0')
    })

    it('below 1280 an unknown row alone still gets the badge row: manager -> badges -> message', async () => {
      setDevice('tablet', false)
      listMock.mockResolvedValue(list([unknown()]))
      renderSection()
      const manager = await screen.findByTestId(`partner-account-row-${A}`)
      const badges = rowAfter(manager)
      const message = rowAfter(badges)
      expect(manager).toHaveClass('border-b-0')
      expect(badges).toHaveClass('border-b-0')
      expect(message).not.toHaveClass('border-b-0')
    })

    it('at 1280+ an unknown row: manager -> message, one divider after the message', async () => {
      setDevice('desktop', true)
      listMock.mockResolvedValue(list([unknown()]))
      renderSection()
      const manager = await screen.findByTestId(`partner-account-row-${A}`)
      const message = rowAfter(manager)
      expect(within(message).getByTestId(`partner-account-legacy-error-${A}`)).toHaveAttribute(
        'headers',
        within(manager).getByRole('rowheader').id,
      )
      expect(manager).toHaveClass('border-b-0')
      expect(message).not.toHaveClass('border-b-0')
    })

    it.each([
      { label: 'below 1280', device: 'tablet' as const, wide: false },
      { label: 'at 1280+', device: 'desktop' as const, wide: true },
    ])('$label a plain row keeps its own divider', async ({ device, wide }) => {
      setDevice(device, wide)
      listMock.mockResolvedValue(list([account()]))
      renderSection()
      expect(await screen.findByTestId(`partner-account-row-${A}`)).not.toHaveClass('border-b-0')
    })

    it('at 1280+ an archived-only row keeps its own divider (the badge sits in the Status cell)', async () => {
      setDevice('desktop', true)
      listMock.mockResolvedValue(list([account({ archived: true })]))
      renderSection()
      expect(await screen.findByTestId(`partner-account-row-${A}`)).not.toHaveClass('border-b-0')
    })

    it('exactly one divider between different managers', async () => {
      setDevice('tablet', false)
      listMock.mockResolvedValue(list([unknown({ userId: B }), account()]))
      renderSection()
      await screen.findByTestId(`partner-account-row-${B}`)
      const body = within(screen.getByRole('table')).getAllByRole('row').slice(1)
      const ids = body.map(
        (r) => r.getAttribute('data-testid') ?? r.firstElementChild?.getAttribute('data-testid'),
      )
      // Group of B (manager, badges, message) then plain A: a divider after the message and after A only.
      expect(ids).toEqual([
        `partner-account-row-${B}`,
        `partner-account-markers-${B}`,
        `partner-account-legacy-error-${B}`,
        `partner-account-row-${A}`,
      ])
      expect(body.map((r) => r.classList.contains('border-b-0'))).toEqual([
        true,
        true,
        false,
        false,
      ])
    })
  })

  it('the Status column follows the 80rem query as it changes, and stops listening on unmount', async () => {
    let wide = false
    const listeners = new Map<string, () => void>()
    const removed: [string, () => void][] = []
    window.matchMedia = ((query: string) => ({
      get matches() {
        if (query === '(max-width: 63.99rem), (min-width: 90rem)') return false
        return query === '(min-width: 80rem)' ? wide : true
      },
      media: query,
      addEventListener: (type: string, fn: () => void) => {
        if (query === '(min-width: 80rem)' && type === 'change') listeners.set(query, fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (query === '(min-width: 80rem)') removed.push([type, fn])
      },
    })) as unknown as typeof window.matchMedia
    listMock.mockResolvedValue(list(rows()))
    const { unmount } = renderSection()
    const table = await screen.findByRole('table')
    expect(within(table).queryByRole('columnheader', { name: 'Status' })).not.toBeInTheDocument()
    wide = true
    act(() => listeners.get('(min-width: 80rem)')?.())
    expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeInTheDocument()
    const listener = listeners.get('(min-width: 80rem)')
    unmount()
    expect(removed).toContainEqual(['change', listener])
  })

  // Redesign v2: from 1440 px the section stands beside the chart in one third of the width.
  it('1440+: cards, not the table', async () => {
    setDevice('desktop', true, true)
    listMock.mockResolvedValue(list([account()]))
    renderSection()
    expect(await screen.findByTestId(`partner-account-details-${A}`)).toHaveTextContent('Details')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('a retry keeps the error in place, with the button busy, until the answer comes', async () => {
    listMock.mockRejectedValueOnce(new Error('boom'))
    renderSection()
    const retry = await screen.findByTestId('partner-accounts-retry')
    expect(retry).not.toHaveAttribute('aria-disabled')
    listMock.mockReturnValue(new Promise(() => {}))
    await userEvent.click(retry)
    expect(screen.getByTestId('partner-accounts-retry')).toBe(retry)
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(retry).toHaveTextContent('Retry')
    await userEvent.click(retry)
    expect(listMock).toHaveBeenCalledTimes(2)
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
    expect(within(card).getByText('Active')).toHaveClass('text-foreground')
    // §10: the card heading is the manager name, one level under the section's h3 title.
    expect(within(card).getByRole('heading', { level: 4, name: 'Active' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Partner accounts' })).toBeInTheDocument()
    expect(within(screen.getByTestId(`partner-account-row-${B}`)).getByText('Former')).toHaveClass(
      'text-muted-foreground',
    )
    expect(screen.queryByTestId(`partner-account-legacy-error-${A}`)).not.toBeInTheDocument()
  })

  it("mobile: the card's Details button opens the sheet for that card's manager", async () => {
    setDevice('mobile')
    listMock.mockResolvedValue(list(rows()))
    renderSection()
    const card = await screen.findByTestId(`partner-account-row-${B}`)
    const details = within(card).getByRole('button', { name: 'Account details for Former' })
    expect(details).toHaveAttribute('data-testid', `partner-account-details-${B}`)
    await userEvent.click(details)
    expect(await screen.findByRole('dialog', { name: 'Account: Former' })).toBeInTheDocument()
  })

  it('mobile: an unknown balance gets its reason inside the card', async () => {
    setDevice('mobile')
    listMock.mockResolvedValue(
      list([account(), account({ userId: B, displayName: 'Lost', legacy: null, balance: null })]),
    )
    renderSection()
    const msg = await screen.findByTestId(`partner-account-legacy-error-${B}`)
    expect(msg).toHaveTextContent('The earlier balance is unavailable.')
    expect(screen.getByTestId(`partner-account-row-${B}`)).toContainElement(msg)
    expect(screen.queryByTestId(`partner-account-legacy-error-${A}`)).not.toBeInTheDocument()
  })
})

describe('PartnerAccountsSection — unknown and stale (§3.2)', () => {
  it('an unknown balance gets a message row the name cell points at, never 0.00 USD', async () => {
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
    expect(await screen.findByTestId(`partner-account-balance-${A}`)).toHaveTextContent(
      '≈ 120.00 USD',
    )
    expect(screen.getByText(/approximate NBU exchange rate/)).toBeInTheDocument()
  })

  it('one stale account among fresh ones is enough for the footnote', async () => {
    listMock.mockResolvedValue(list([account(), account({ userId: B, stale: true })]))
    renderSection()
    await screen.findByTestId(`partner-account-row-${A}`)
    expect(screen.getByText(/approximate NBU exchange rate/)).toBeInTheDocument()
  })

  it('no footnote when nothing is stale', async () => {
    listMock.mockResolvedValue(list([account()]))
    renderSection()
    await screen.findByTestId(`partner-account-row-${A}`)
    expect(screen.queryByText(/approximate NBU exchange rate/)).not.toBeInTheDocument()
  })
})

describe('PartnerAccountsSection — who owes whom (owner 2026-12-10)', () => {
  it.each([
    [120, 'You owe the manager 120.00 USD'],
    [-5, 'The manager owes you 5.00 USD'],
    [0, 'Settled'],
    [0.004, 'Settled'],
  ])('a balance of %s reads "%s" under the figure', async (balance, sentence) => {
    listMock.mockResolvedValue(list([account({ balance, negative: balance < 0 })]))
    renderSection()
    expect(await screen.findByTestId(`partner-account-debt-${A}`)).toHaveTextContent(sentence)
  })

  it('an unknown balance gets no sentence', async () => {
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
    await screen.findByTestId(`partner-account-balance-${A}`)
    expect(screen.queryByTestId(`partner-account-debt-${A}`)).not.toBeInTheDocument()
  })

  it('a stale balance keeps the approximate mark in the sentence', async () => {
    listMock.mockResolvedValue(list([account({ stale: true })]))
    renderSection()
    expect(await screen.findByTestId(`partner-account-debt-${A}`)).toHaveTextContent(
      'You owe the manager ≈ 120.00 USD',
    )
  })

  it('mobile: the card shows the sentence too', async () => {
    setDevice('mobile')
    listMock.mockResolvedValue(list([account({ balance: -5, negative: true })]))
    renderSection()
    expect(await screen.findByTestId(`partner-account-debt-${A}`)).toHaveTextContent(
      'The manager owes you 5.00 USD',
    )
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

  // CR-R3-M-1 / QA-R3-M-1: the side sheet (tablet/desktop) returned focus to <body> on close.
  it.each(['desktop', 'tablet'] as const)(
    '%s: closing with Escape returns focus to the name button that opened the sheet',
    async (device) => {
      setDevice(device)
      listMock.mockResolvedValue(list([account(), account({ userId: B, displayName: 'Other' })]))
      renderSection()
      const name = await screen.findByTestId(`partner-account-details-${A}`)
      await userEvent.click(name)
      await screen.findByRole('dialog', { name: 'Account: Kostya' })
      await userEvent.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(name).toHaveFocus()
    },
  )

  it('closing with the footer Close returns focus to the name button that opened the sheet', async () => {
    listMock.mockResolvedValue(list([account(), account({ userId: B, displayName: 'Other' })]))
    renderSection()
    const name = await screen.findByTestId(`partner-account-details-${B}`)
    await userEvent.click(name)
    const dialog = await screen.findByRole('dialog', { name: 'Account: Other' })
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(name).toHaveFocus()
  })

  it('closing keeps the last account in the sheet through the exit animation', async () => {
    listMock.mockResolvedValue(list([account()]))
    renderSection()
    const details = await screen.findByTestId(`partner-account-details-${A}`)
    // Before any account is opened, the closed sheet's title names nobody.
    const { title: firstTitle } = sheetProps.at(-1)!
    const unopened = render(<div data-testid="unopened-title">{firstTitle}</div>, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId('unopened-title')).toHaveTextContent(/^Account:$/)
    unopened.unmount()
    await userEvent.click(details)
    const dialog = await screen.findByRole('dialog', { name: 'Account: Kostya' })
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!)
    const { open, title, children: body } = sheetProps.at(-1)!
    expect(open).toBe(false)
    // The closing sheet still carries the account: its title and body never go blank or "undefined".
    render(
      <div data-testid="closing-sheet">
        {title}
        {body}
      </div>,
      { wrapper: I18nTestProvider },
    )
    const closed = screen.getByTestId('closing-sheet')
    expect(closed).toHaveTextContent(/^Account: Kostya/)
    expect(closed).not.toHaveTextContent('undefined')
    expect(within(closed).getByTestId('partner-account-sheet')).toHaveTextContent('Kostya')
  })

  it('the sheet opens at half height with a full detent, and the footer Close is a 44px outline button', async () => {
    listMock.mockResolvedValue(list([account()]))
    renderSection()
    await userEvent.click(await screen.findByTestId(`partner-account-details-${A}`))
    const dialog = await screen.findByRole('dialog', { name: 'Account: Kostya' })
    expect(sheetProps.at(-1)?.detents).toEqual(['half', 'full'])
    expect(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)).toHaveClass(
      'border-input-border',
      'min-h-11',
      'w-full',
      'sm:w-auto',
    )
  })

  it('late rows in the sheet name owners as well as managers', async () => {
    listMock.mockResolvedValue(
      list([
        account({
          lateLegacyRows: [
            {
              transactionId: '00000000-0000-4000-8000-000000000101',
              userId: OWNER,
              type: 'ADMIN_INCOME',
              periodMonth: '2026-11',
              txDate: '2026-12-02T10:00:00.000Z',
              amount: '10.00',
              currency: 'USD',
              usd: 10,
            },
          ],
        }),
      ]),
    )
    renderSection()
    await userEvent.click(await screen.findByTestId(`partner-account-details-${A}`))
    const late = await screen.findByTestId('partner-account-late-rows')
    expect(within(late).getAllByRole('row')[1]).toHaveTextContent('Owner')
  })
})
