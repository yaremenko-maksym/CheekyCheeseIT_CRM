/** The mark of an on-chain transfer that two records name, in the table and in the narrow list. */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { TransactionList } from '../TransactionList'
import { TransactionsTable } from '../TransactionsTable'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'u-1', role: 'ADMIN', displayName: 'Admin' } }),
}))

beforeAll(async () => {
  await loadCatalog('uk')
})

const row = (id: string, over: Partial<TransactionDto> = {}) =>
  ({
    id,
    type: 'ADMIN_INCOME',
    status: 'PAID',
    amount: '560.00',
    currency: 'USDT',
    senderId: null,
    senderLabel: null,
    senderName: null,
    receiverId: 'u-1',
    receiverLabel: null,
    receiverName: `Name ${id}`,
    projectId: null,
    projectName: null,
    payoutRequestId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    notes: null,
    salaryMonth: null,
    txDate: '2026-12-01T00:00:00.000Z',
    createdBy: 'u-1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  }) as TransactionDto

const noop = () => undefined
const LIST = {
  loading: false,
  error: false,
  role: 'ADMIN',
  rates: undefined,
  currentUserId: 'u-1',
  search: {},
  onSearchChange: noop,
  onRetry: noop,
  onDetail: noop,
}
const ROWS = {
  shared: row('shared', { isTransferShared: true }),
  plain: row('plain', { isTransferShared: false }),
  period: row('period', { adminPeriod: true }),
}

describe('the marks of a row', () => {
  it('the table marks the shared transfer only', () => {
    render(
      <TransactionsTable
        {...LIST}
        transactions={Object.values(ROWS)}
        canCreate
        onValidate={noop}
        onEdit={noop}
        onAdminEdit={noop}
        onDelete={noop}
        onPaySalary={noop}
        onAddSalaryPart={noop}
        onSettleSeniorPayout={noop}
        onOpenPayoutDetail={noop}
        onConfirmPayout={noop}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getAllByTestId('tx-shared-transfer-badge')).toHaveLength(1)
    expect(
      within(screen.getByTestId('tx-row-shared')).getByTestId('tx-shared-transfer-badge'),
    ).toHaveTextContent(/^Спільний переказ\. Той самий переказ у блокчейні/)
  })

  it.each([
    ['shared', 'tx-shared-transfer-badge', /Спільний переказ/],
    ['period', 'tx-admin-period-badge', /Попередній період/],
  ] as const)('the list marks and names the %s row', (key, badge, name) => {
    render(<TransactionList {...LIST} transactions={[ROWS[key]]} />, { wrapper: I18nTestProvider })
    expect(screen.getByTestId(badge)).toBeInTheDocument()
    expect(
      within(screen.getByTestId('finance-list-row')).getByRole('button', { name }),
    ).toBeInTheDocument()
  })

  it('the list marks no other row', () => {
    render(<TransactionList {...LIST} transactions={[ROWS.plain]} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.queryByTestId(/^tx-(shared-transfer|admin-period)-badge$/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Спільний переказ/ })).toBeNull()
  })
})
