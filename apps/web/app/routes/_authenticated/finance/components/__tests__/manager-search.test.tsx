/**
 * A MANAGER's row names both parties only on a MANAGER_PAYOUT and an ADMIN-period row. The search of
 * the finance table and of the profile tab finds a row by the names that row shows, so both are
 * tested here with the real TransactionRow and the DTOs of the real `mapTxForManager`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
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

const SURFACES = {
  'the finance table': () => (
    <TransactionsTable
      transactions={ROWS}
      loading={false}
      role="MANAGER"
      canCreate
      rates={undefined}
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
  ),
  'the profile tab': () => <FinanceTab userId={VIEWER_ID} targetRole="MANAGER" />,
}

beforeAll(() => loadCatalog('uk'))
beforeEach(() => {
  list.rows = ROWS
})

describe.each(Object.entries(SURFACES))('a MANAGER searches %s', (_name, surface) => {
  async function search(text: string) {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nTestProvider>{surface()}</I18nTestProvider>
      </QueryClientProvider>,
    )
    await screen.findAllByTestId(/^tx-row-/)
    fireEvent.change(screen.getByPlaceholderText(/^Пошук/), { target: { value: text } })
    const [, ...rows] = screen.queryAllByRole('row')
    return rows.map((row) => row.textContent)
  }

  it.each([
    ['cheekycheese', 1],
    ['manager name', 0],
    ['admin name', 3],
    ['office rent', 0],
    ['staff name', 3],
    ['other junior', 1],
    ['mia manager', 1],
    ['former admin', 1],
    ['second admin', 1],
    ['earlier admin', 1],
  ])('"%s" finds %i rows, each with that text', async (text, count) => {
    const rows = await search(text)
    expect(rows).toHaveLength(count)
    expect(rows.filter((row) => !row.toLowerCase().includes(text))).toEqual([])
  })
})
