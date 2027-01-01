/**
 * A MANAGER's row names both parties only on a MANAGER_PAYOUT and an ADMIN-period row. The search of
 * the finance table and of the profile tab finds a row by the names that row shows, so both are
 * tested here with the real TransactionRow and the DTOs of the real `mapTxForManager`.
 */
import { useState } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const VIEWER_ID = '00000000-0000-4000-8000-0000000000bb'
const list = vi.hoisted(() => ({ rows: [] as unknown[] }))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: VIEWER_ID, role: 'MANAGER', displayName: 'Mia Manager' } }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
vi.mock('@/lib/axios', () => ({
  api: {
    get: (url: string) =>
      Promise.resolve({
        data: url.endsWith('/transactions') ? list.rows : { usdUah: '41.5', eurUah: '44.8' },
      }),
  },
}))
vi.mock('../dialogs/TransactionDetailDialog', () => ({ TransactionDetailDialog: () => null }))

import { FinanceTab } from '@/components/user-profile/tabs/FinanceTab'
import type { FinanceSearch } from '../../finance-search'
import { TransactionList } from '../TransactionList'
import { TransactionsTable } from '../TransactionsTable'
import { MANAGER_DTO } from './__fixtures__/manager-mapped-dtos'

const ROWS: TransactionDto[] = [
  ...Object.entries(MANAGER_DTO).map(([id, dto]) => ({ ...dto, id })),
  { ...MANAGER_DTO.ownSalary, id: 'ownPayout', type: 'MANAGER_PAYOUT' },
  {
    ...MANAGER_DTO.ownHandover,
    id: 'adminPeriod',
    senderName: 'Former Admin',
    receiverName: 'Second Admin',
    adminPeriod: true,
  },
  {
    ...MANAGER_DTO.ownHandover,
    id: 'adminPeriodNoReceiver',
    senderName: 'Earlier Admin',
    receiverId: null,
    receiverName: null,
    adminPeriod: true,
  },
]

const noop = () => undefined

function DeskList() {
  const [search, setSearch] = useState<FinanceSearch>({})
  return (
    <TransactionsTable
      transactions={ROWS}
      loading={false}
      role="MANAGER"
      canCreate
      rates={undefined}
      currentUserId={VIEWER_ID}
      search={search}
      onSearchChange={setSearch}
      onDetail={noop}
      onValidate={noop}
      onEdit={noop}
      onAdminEdit={noop}
      onDelete={noop}
      onPaySalary={noop}
      onAddSalaryPart={noop}
      onSettleSeniorPayout={noop}
      onOpenPayoutDetail={noop}
      onConfirmPayout={noop}
    />
  )
}

function NarrowList() {
  const [search, setSearch] = useState<FinanceSearch>({})
  return (
    <TransactionList
      transactions={ROWS}
      loading={false}
      error={false}
      onRetry={noop}
      role="MANAGER"
      rates={undefined}
      currentUserId={VIEWER_ID}
      search={search}
      onSearchChange={setSearch}
      onDetail={noop}
    />
  )
}

const SURFACES = {
  'the finance table': () => <DeskList />,
  'the finance list': () => <NarrowList />,
  'the profile tab': () => <FinanceTab userId={VIEWER_ID} targetRole="MANAGER" />,
}

beforeAll(() => loadCatalog('uk'))
beforeEach(() => {
  list.rows = ROWS
})

describe.each(Object.entries(SURFACES))('a MANAGER searches %s', (name, surface) => {
  async function search(text: string) {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nTestProvider>{surface()}</I18nTestProvider>
      </QueryClientProvider>,
    )
    const shown = () => {
      const items = screen.queryAllByTestId('finance-list-row')
      // The first row of a table is its head.
      return items.length > 0 ? items : screen.queryAllByRole('row').slice(1)
    }
    await waitFor(() => expect(shown()).toHaveLength(ROWS.length))
    fireEvent.change(screen.getByPlaceholderText(/^Пошук/), { target: { value: text } })
    await waitFor(() => expect(shown().length).toBeLessThan(ROWS.length))
    return shown().map((row) => row.textContent)
  }

  // The profile tab keeps the row of the table of a person: no title, both names in the row.
  const isProfile = name === 'the profile tab'

  it.each([
    ['cheekycheese', isProfile ? 1 : 2],
    ['manager name', 0],
    ['admin name', 3],
    ['office rent', isProfile ? 0 : 1],
    ['staff name', 3],
    ['other junior', 1],
    ['mia manager', 1],
    ['former admin', 1],
    ['second admin', 1],
    ['earlier admin', 1],
  ])('"%s" finds %i rows, each with that text', async (text, count) => {
    const rows = await search(text)
    expect(rows).toHaveLength(count)
    // A row with a title names one party, the other one is in its details.
    const isInDetails = !isProfile && (text === 'mia manager' || text === 'former admin')
    expect(rows.filter((row) => !isInDetails && !row.toLowerCase().includes(text))).toEqual([])
  })
})
