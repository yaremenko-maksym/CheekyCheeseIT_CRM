/**
 * PR #1629 mutation pass: pins the MANAGER row's receiver fallback. A DTO receiver id wins over
 * the session user's id, a missing session user leaves the dash, and the payee line is reserved
 * for non-MANAGER_PAYOUT rows (the payout row already names the receiver in its pair).
 */
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

const mockUser = vi.fn()
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: mockUser() }) }))

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  m: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({ children, ...props }: Record<string, unknown>) => {
          const Tag = tag as keyof React.JSX.IntrinsicElements
          const { layout, initial, animate, exit, transition, ...rest } = props as Record<
            string,
            unknown
          >
          void layout
          void initial
          void animate
          void exit
          void transition
          return <Tag {...rest}>{children as ReactNode}</Tag>
        },
    },
  ),
}))

// The link resolves its route params into an href so a test can read which user id it targets.
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode
    to: string
    params?: Record<string, string>
  }) => <a href={to.replace(/\$(\w+)/g, (_m, k: string) => params?.[k] ?? '')}>{children}</a>,
}))

import { TransactionRow } from '../TransactionRow'

const VIEWER_ID = 'mgr-1'
const TX_ID = '33333333-3333-4333-8333-333333333333'
const ROW_ID = 'tx-row-' + TX_ID

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
    type: 'MANAGER_PAYOUT',
    status: 'PAID',
    amount: '500',
    currency: 'USDT',
    senderId: null,
    senderLabel: null,
    senderName: null,
    receiverId: null,
    receiverLabel: null,
    receiverName: null,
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
    salaryMonth: null,
    txDate: null,
    recipientId: null,
    createdBy: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  } as TransactionDto
}

function renderRow(tx: TransactionDto, role: string) {
  return render(
    <table>
      <tbody>
        <TransactionRow
          tx={tx}
          role={role}
          rates={undefined}
          currentUserId={VIEWER_ID}
          onValidate={() => {}}
          onEdit={() => {}}
          onAdminEdit={() => {}}
          onDelete={() => {}}
          onPaySalary={() => {}}
          onAddSalaryPart={() => {}}
          onSettleSeniorPayout={() => {}}
          onOpenPayoutDetail={() => {}}
          onConfirmPayout={() => {}}
          onAttachReceipt={() => {}}
        />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(() => {
  mockUser.mockReturnValue({ id: VIEWER_ID, role: 'MANAGER', displayName: 'Марія Менеджер' })
})

describe('TransactionRow — MANAGER_PAYOUT receiver fallback (mutants)', () => {
  it('links the DTO receiver id, not the session user id', () => {
    renderRow(makeTx({ receiverId: 'mgr-2', receiverName: 'Other' }), 'MANAGER')
    const row = screen.getByTestId(ROW_ID)
    expect(within(row).getByRole('link', { name: 'Other' })).toHaveAttribute(
      'href',
      '/profile/mgr-2',
    )
    expect(within(row).queryByText('Марія Менеджер')).toBeNull()
  })

  it('links the session MANAGER on his masked payout', () => {
    renderRow(makeTx(), 'MANAGER')
    const row = screen.getByTestId(ROW_ID)
    expect(within(row).getByRole('link', { name: 'Марія Менеджер' })).toHaveAttribute(
      'href',
      '/profile/mgr-1',
    )
  })

  it('renders the dash receiver when there is no session user', () => {
    mockUser.mockReturnValue(null)
    renderRow(makeTx(), 'MANAGER')
    const row = screen.getByTestId(ROW_ID)
    expect(within(row).getByText('CheekyCheeseIT')).toBeInTheDocument()
    expect(within(row).getAllByText('Не вказано').length).toBeGreaterThan(0)
  })

  it('shows no payee line on a MANAGER_PAYOUT row even with a receiver name', () => {
    renderRow(makeTx({ receiverId: 'mgr-2', receiverName: 'Other' }), 'MANAGER')
    expect(screen.queryByTestId('tx-row-manager-payee')).toBeNull()
  })

  it('shows the payee line on another type that carries a receiver name', () => {
    renderRow(makeTx({ type: 'SALARY', receiverName: 'Other' }), 'MANAGER')
    expect(screen.getByTestId('tx-row-manager-payee')).toHaveTextContent('Other')
  })
})
