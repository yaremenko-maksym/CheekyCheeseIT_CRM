/**
 * Backlog 504, on the row, ADMIN only: the mark of a junior salary taken from the profile because the
 * projects disagree, and the action of its «…» menu that opens the manager attribution edit.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const get = vi.fn()
vi.mock('@/lib/axios', () => ({ api: { get: (...args: unknown[]) => get(...args) } }))

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  m: {
    tr: ({ children, ...props }: Record<string, unknown>) => {
      const { layout, initial, animate, exit, transition, ...rest } = props
      void [layout, initial, animate, exit, transition]
      return <tr {...rest}>{children as React.ReactNode}</tr>
    },
  },
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="#">{children}</a>,
}))

import { RowActionMenu } from '../RowActionButtons'
import { TransactionRow } from '../TransactionRow'

const TX_ID = '22222222-2222-4222-8222-222222222222'
const JUNIOR = '33333333-3333-4333-8333-333333333333'
const HR = '44444444-4444-4444-8444-444444444444'
const BADGE = 'tx-salary-conflict-badge'
const ACTION = `tx-row-manager-attribution-${TX_ID}`

/** An unpaid junior salary of the first month the attribution can be edited for. */
function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
    type: 'SALARY',
    status: 'PENDING',
    amount: '800',
    currency: 'USD',
    senderId: null,
    senderLabel: 'COMPANY',
    senderName: null,
    receiverId: JUNIOR,
    receiverLabel: null,
    receiverName: 'Junior One',
    projectId: null,
    projectName: null,
    payoutRequestId: null,
    seniorSharePercent: null,
    seniorSharePercentSource: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    txFromAddress: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: '2026-12',
    salaryOverrideConflict: true,
    txDate: null,
    recipientId: JUNIOR,
    createdBy: null,
    createdAt: '2027-01-01T10:00:00.000Z',
    updatedAt: '2027-01-01T10:00:00.000Z',
    ...overrides,
  }
}

const noop = () => {}
const onEditManagerAttribution = vi.fn()

const USERS = [
  { id: JUNIOR, displayName: 'Junior One', role: 'JUNIOR' },
  { id: HR, displayName: 'HR One', role: 'HR' },
]

function renderRow(tx: TransactionDto, role = 'ADMIN', loadedUsers?: typeof USERS) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (loadedUsers) qc.setQueryData(['users-all'], loadedUsers)
  return render(
    <QueryClientProvider client={qc}>
      <table>
        <tbody>
          <TransactionRow
            tx={tx}
            role={role}
            rates={undefined}
            currentUserId="viewer-1"
            onValidate={noop}
            onEdit={noop}
            onAdminEdit={noop}
            onDelete={noop}
            onPaySalary={noop}
            onAddSalaryPart={noop}
            onSettleSeniorPayout={noop}
            onInitiatePayout={noop}
            onOpenPayoutDetail={noop}
            onConfirmPayout={noop}
            onAttachReceipt={noop}
            onRestore={noop}
          />
        </tbody>
      </table>
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

/** The menu of the row, already open. */
function renderMenu(tx: TransactionDto, role = 'ADMIN', loadedUsers?: typeof USERS) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (loadedUsers) qc.setQueryData(['users-all'], loadedUsers)
  return render(
    <QueryClientProvider client={qc}>
      <RowActionMenu
        tx={tx}
        role={role}
        currentUserId="viewer-1"
        onOpen={noop}
        open
        onEditManagerAttribution={onEditManagerAttribution}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  onEditManagerAttribution.mockReset()
  get.mockReset()
  get.mockResolvedValue({ data: USERS })
})

describe('TransactionRow — the mark of different project salaries', () => {
  it('ADMIN sees it on true, with the reason in words', () => {
    renderRow(makeTx())
    expect(screen.getByTestId(BADGE)).toHaveTextContent('Різні зарплати в проєктах')
    expect(screen.getByTestId(BADGE)).toHaveTextContent(
      'під час нарахування взято місячну зарплату з профілю',
    )
    // Without it the hidden text leaves the table's scroll box and the whole page scrolls sideways.
    expect(screen.getByTestId(BADGE)).toHaveClass('relative')
  })

  it.each([false, null, undefined])('no mark when the value is %s', (salaryOverrideConflict) => {
    renderRow(makeTx({ salaryOverrideConflict }))
    expect(screen.getByTestId(`tx-row-${TX_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(BADGE)).not.toBeInTheDocument()
  })

  it('no mark on a row that is not a salary', () => {
    renderRow(makeTx({ type: 'ADMIN_INCOME' }))
    expect(screen.getByTestId(`tx-row-${TX_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(BADGE)).not.toBeInTheDocument()
  })

  it.each(['MANAGER', 'SENIOR', 'JUNIOR', 'HR'])('%s never sees it', (role) => {
    renderRow(makeTx(), role)
    expect(screen.getByTestId(`tx-row-${TX_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(BADGE)).not.toBeInTheDocument()
  })
})

describe('the menu of the row — the manager attribution action', () => {
  it('ADMIN opens it for an unpaid junior salary', async () => {
    const tx = makeTx()
    renderMenu(tx)
    const button = await screen.findByRole('menuitem', { name: 'Змінити менеджера' })
    fireEvent.click(button)
    expect(onEditManagerAttribution).toHaveBeenCalledWith(tx)
  })

  it('an expense shared with a manager has it without waiting for the users list', () => {
    get.mockReturnValue(new Promise(() => {}))
    renderMenu(makeTx({ type: 'EXPENSE', expenseScope: 'MANAGER_SETTLEMENT', salaryMonth: null }))
    expect(screen.getByTestId(ACTION)).toBeInTheDocument()
  })

  it('a salary whose receiver the list cannot name keeps it: the API decides', async () => {
    get.mockRejectedValue(new Error('offline'))
    renderMenu(makeTx())
    expect(await screen.findByTestId(ACTION)).toBeInTheDocument()
  })

  // The list is there from the first render: a row that still waits for it has no action either.
  it('an HR salary has none, a junior salary beside it does', () => {
    const { unmount } = renderMenu(makeTx({ receiverId: HR }), 'ADMIN', USERS)
    expect(screen.getByTestId(`tx-row-open-${TX_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(ACTION)).not.toBeInTheDocument()
    unmount()
    renderMenu(makeTx(), 'ADMIN', USERS)
    expect(screen.getByTestId(ACTION)).toBeInTheDocument()
  })

  it('a salary has none until the users list has answered', () => {
    get.mockReturnValue(new Promise(() => {}))
    renderMenu(makeTx())
    expect(get).toHaveBeenCalledWith('/users')
    expect(screen.queryByTestId(ACTION)).not.toBeInTheDocument()
  })

  it.each<[string, Partial<TransactionDto>]>([
    ['a paid salary', { status: 'PAID' }],
    ['a salary of the legacy months', { salaryMonth: '2026-11' }],
    ['a salary without a month', { salaryMonth: null }],
    ['an income that carries a month', { type: 'ADMIN_INCOME' }],
    ['a company expense', { type: 'EXPENSE', expenseScope: 'GENERAL' }],
    ['a row of a former partner period', { adminPeriod: true }],
  ])('%s has none, and the users list is not asked for', (_name, overrides) => {
    renderMenu(makeTx(overrides))
    expect(screen.getByTestId(`tx-row-open-${TX_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(ACTION)).not.toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })

  it.each(['MANAGER', 'SENIOR', 'JUNIOR', 'HR'])('%s has none, even if handed one', (role) => {
    renderMenu(makeTx(), role)
    expect(screen.getByTestId(`tx-row-open-${TX_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(ACTION)).not.toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })
})
