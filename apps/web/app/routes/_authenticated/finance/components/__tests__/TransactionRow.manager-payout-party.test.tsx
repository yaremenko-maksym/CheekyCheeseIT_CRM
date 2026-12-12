/**
 * PR #1629 QA-MED-1: a MANAGER reads his own MANAGER_PAYOUT with the receiver masked
 * (`mapTxForManager`), and the API returns only his own payouts to him. The row names the
 * pair "CheekyCheeseIT -> <his display name>" from the session user; every other row type
 * keeps the MANAGER no-pair gate, and ADMIN keeps the DTO's own parties.
 */
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

const mockUser = vi.fn()
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: mockUser() }) }))

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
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
          return <Tag {...rest}>{children as React.ReactNode}</Tag>
        },
    },
  ),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) => (
    <a {...(props as Record<string, unknown>)}>{children}</a>
  ),
}))

import { TransactionRow } from '../TransactionRow'

const VIEWER_ID = '00000000-0000-4000-8000-0000000000bb'
const TX_ID = '33333333-3333-4333-8333-333333333333'
const ROW_ID = 'tx-row-' + TX_ID

// The masked shape a MANAGER reads (`mapTxForManager`): every party field is null.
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

describe('TransactionRow — the MANAGER sees the parties of his own payout (QA-MED-1)', () => {
  it('names CheekyCheeseIT -> his display name on his MANAGER_PAYOUT row', () => {
    renderRow(makeTx(), 'MANAGER')
    const row = screen.getByTestId(ROW_ID)
    expect(within(row).getByText('CheekyCheeseIT')).toBeInTheDocument()
    expect(within(row).getByText('Марія Менеджер')).toBeInTheDocument()
  })

  it('keeps the no-pair gate on any other type he reads', () => {
    renderRow(makeTx({ type: 'EXPENSE' }), 'MANAGER')
    const row = screen.getByTestId(ROW_ID)
    expect(within(row).queryByText('CheekyCheeseIT')).toBeNull()
    expect(within(row).queryByText('Марія Менеджер')).toBeNull()
  })

  it('leaves ADMIN on the DTO parties, never the session name', () => {
    mockUser.mockReturnValue({ id: 'admin-id', role: 'ADMIN', displayName: 'Адмін Власник' })
    renderRow(
      makeTx({
        receiverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        receiverName: 'Олег Менеджер',
      }),
      'ADMIN',
    )
    const row = screen.getByTestId(ROW_ID)
    expect(within(row).getByText('CheekyCheeseIT')).toBeInTheDocument()
    expect(within(row).getByText('Олег Менеджер')).toBeInTheDocument()
    expect(within(row).queryByText('Адмін Власник')).toBeNull()
  })
})
