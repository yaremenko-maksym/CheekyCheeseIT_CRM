/**
 * TransactionRow.admin-gates.test.tsx — PR #1526 (ACCOUNTANT removal).
 *
 * The ACCOUNTANT branch was dropped from three row gates, leaving them ADMIN-only:
 *   - «Подтвердить» (validate) on a PENDING SENIOR_INCOME row
 *   - «Подтвердить оплату» (confirm payout) on a PENDING_PAYMENT PAYOUT row
 *   - the snapshot share % on a SENIOR_INCOME row (ADMIN, or the receiving SENIOR)
 *
 * Each gate gets a truth table: one all-true case plus one case per conjunct
 * flipped, every negative paired with the positive on the same test id.
 */
import { describe, expect, it, vi, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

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

const VIEWER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '33333333-3333-4333-8333-333333333333'
const TX_ID = '22222222-2222-4222-8222-222222222222'

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    amount: '560',
    currency: 'USDT',
    senderId: null,
    senderLabel: 'CLIENT',
    senderName: null,
    receiverId: OTHER_ID,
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
    recipientId: OTHER_ID,
    createdBy: OTHER_ID,
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    ...overrides,
  }
}

function renderRow(tx: TransactionDto, role: string, currentUserId: string | null = VIEWER_ID) {
  return render(
    <table>
      <tbody>
        <TransactionRow
          tx={tx}
          role={role}
          rates={undefined}
          currentUserId={currentUserId}
          onValidate={() => {}}
          onEdit={() => {}}
          onAdminEdit={() => {}}
          onDelete={() => {}}
          onPaySalary={() => {}}
          onOpenPayoutDetail={() => {}}
          onConfirmPayout={() => {}}
        />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
}

const DELETED = { deletedAt: '2026-10-04T18:00:00.000Z' } as Partial<TransactionDto>

describe('TransactionRow — validate gate (ADMIN, SENIOR_INCOME, PENDING, not deleted)', () => {
  const ID = `tx-row-validate-${TX_ID}`

  it('ADMIN sees validate on a PENDING SENIOR_INCOME row', () => {
    renderRow(makeTx(), 'ADMIN')
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  it('SENIOR does not see validate on the same row', () => {
    renderRow(makeTx(), 'SENIOR')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('ADMIN does not see validate on a PENDING row of another type', () => {
    renderRow(makeTx({ type: 'ADMIN_INCOME' }), 'ADMIN')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('ADMIN does not see validate on a VALIDATED SENIOR_INCOME row', () => {
    renderRow(makeTx({ status: 'VALIDATED' }), 'ADMIN')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('ADMIN does not see validate on a deleted row', () => {
    renderRow(makeTx(DELETED), 'ADMIN')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })
})

describe('TransactionRow — confirm payout gate (ADMIN, PAYOUT, PENDING_PAYMENT, not deleted)', () => {
  const ID = `confirm-payout-button-${TX_ID}`
  const payout = (o: Partial<TransactionDto> = {}) =>
    makeTx({ type: 'PAYOUT', status: 'PENDING_PAYMENT', ...o })

  it('ADMIN sees confirm payout on a PENDING_PAYMENT PAYOUT row', () => {
    renderRow(payout(), 'ADMIN')
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  it('SENIOR does not see confirm payout on the same row', () => {
    renderRow(payout(), 'SENIOR')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('ADMIN does not see confirm payout on a PENDING_PAYMENT row of another type', () => {
    renderRow(payout({ type: 'SALARY' }), 'ADMIN')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('ADMIN does not see confirm payout on a PAID PAYOUT row', () => {
    renderRow(payout({ status: 'PAID' }), 'ADMIN')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('ADMIN does not see confirm payout on a deleted row', () => {
    renderRow(payout(DELETED), 'ADMIN')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })
})

describe('TransactionRow — senior share % (ADMIN, or the receiving SENIOR)', () => {
  const ID = `tx-row-senior-share-${TX_ID}`
  const share = (o: Partial<TransactionDto> = {}) =>
    makeTx({ status: 'VALIDATED', seniorSharePercent: 40, ...o })

  it('ADMIN sees the share on a row received by someone else', () => {
    renderRow(share({ seniorSharePercentSource: 'PROJECT' }), 'ADMIN')
    expect(screen.getByTestId(ID).textContent).toBe('Частка: 40%, проєкт')
  })

  it('SENIOR sees the share on their own row', () => {
    renderRow(share({ receiverId: VIEWER_ID }), 'SENIOR')
    expect(screen.getByTestId(ID)).toHaveTextContent('40%')
  })

  it("SENIOR does not see the share on another senior's row", () => {
    renderRow(share(), 'SENIOR')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('SENIOR without a user id does not see the share on a row without a receiver', () => {
    renderRow(share({ receiverId: null }), 'SENIOR', null)
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('HR does not see the share even when HR is the receiver', () => {
    renderRow(share({ receiverId: VIEWER_ID }), 'HR')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })
})
