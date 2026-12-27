/**
 * Former partner history (`docs/design/former-partner-history.md` §2): a row of the ADMIN era
 * (`tx.adminPeriod === true`) carries the «Попередній період» badge and renders NO action in the row,
 * whichever action its type, status and the viewer's role would otherwise open (settle, salary
 * pay, restore, attach receipt, edit, delete). Each case has a control without `adminPeriod` that
 * does render a button, so "no button" is never vacuous.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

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
    // `href` gives the anchor its link role, so a party link is told apart from a plain alias.
    <a href="#" {...(props as Record<string, unknown>)}>
      {children}
    </a>
  ),
}))

import { TransactionRow } from '../TransactionRow'

const ME = '11111111-1111-4111-8111-111111111111'
const TX_ID = '22222222-2222-4222-8222-222222222222'

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
    type: 'SENIOR_PENDING_PAYOUT',
    status: 'PENDING_PAYMENT',
    amount: '560',
    currency: 'USDT',
    senderId: null,
    senderLabel: 'COMPANY',
    senderName: null,
    receiverId: ME,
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
    recipientId: ME,
    createdBy: ME,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  }
}

const noop = () => {}

function renderRow(tx: TransactionDto, role: string) {
  return render(
    <table>
      <tbody>
        <TransactionRow
          tx={tx}
          role={role}
          rates={undefined}
          currentUserId={ME}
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
    </table>,
    { wrapper: I18nTestProvider },
  )
}

const CASES: { name: string; role: string; tx: Partial<TransactionDto> }[] = [
  { name: 'ADMIN settle on SENIOR_PENDING_PAYOUT', role: 'ADMIN', tx: {} },
  {
    name: 'ADMIN salary pay on a PENDING SALARY',
    role: 'ADMIN',
    tx: { type: 'SALARY', status: 'PENDING', senderLabel: null },
  },
  {
    name: 'ADMIN restore on a deleted row',
    role: 'ADMIN',
    tx: { type: 'EXPENSE', status: 'PAID', deletedAt: '2026-11-20T10:00:00.000Z' },
  },
  {
    name: 'MANAGER salary pay and attach receipt',
    role: 'MANAGER',
    tx: {
      type: 'SALARY',
      status: 'PENDING',
      senderLabel: null,
      receiverName: 'Junior',
      canAttachReceipt: true,
    },
  },
]

describe('TransactionRow — ADMIN-period row is read-only (former partner history §2)', () => {
  it.each(CASES)('control without adminPeriod: $name renders a button', ({ role, tx }) => {
    renderRow(makeTx(tx), role)
    expect(
      within(screen.getByTestId(`tx-row-${TX_ID}`)).queryAllByRole('button').length,
    ).toBeGreaterThan(0)
    expect(screen.queryByTestId('tx-admin-period-badge')).toBeNull()
  })

  it.each(CASES)('adminPeriod: $name renders no button and the badge', ({ role, tx }) => {
    renderRow(makeTx({ ...tx, adminPeriod: true }), role)
    const row = screen.getByTestId(`tx-row-${TX_ID}`)
    expect(within(row).queryAllByRole('button')).toHaveLength(0)
    expect(within(row).getByTestId('tx-admin-period-badge')).toHaveTextContent('Попередній період')
  })

  it('canSettleSeniorPayout is switched off: no settle button on an ADMIN-period IOU', () => {
    renderRow(makeTx({ adminPeriod: true }), 'ADMIN')
    expect(screen.queryByTestId(`tx-row-settle-senior-payout-${TX_ID}`)).toBeNull()
  })
})

describe('TransactionRow — a transfer that another income names too (#1721)', () => {
  it.each([false, undefined])('isTransferShared %s: no badge', (isTransferShared) => {
    renderRow(makeTx({ type: 'SENIOR_INCOME', isTransferShared }), 'ADMIN')
    expect(screen.queryByTestId('tx-shared-transfer-badge')).toBeNull()
  })

  it('isTransferShared: the badge says what to check', () => {
    renderRow(makeTx({ type: 'SENIOR_INCOME', isTransferShared: true }), 'ADMIN')
    const badge = screen.getByTestId('tx-shared-transfer-badge')
    expect(badge).toHaveTextContent(
      'Спільний переказ. Той самий переказ у блокчейні вказано ще в одному записі. Перевірте, чи це не одна операція, записана двічі',
    )
    expect(badge).toHaveAttribute('title', expect.stringContaining('ще в одному записі'))
  })
})

// Each gate the `locked` flag joins is pinned on both sides: the open row shows its one button,
// and every single condition flipped (lock, role, type, status, deletion) hides it.
describe('TransactionRow — the action gates around the ADMIN-period lock', () => {
  const PAYOUT_ID = '33333333-3333-4333-8333-333333333333'
  const INITIATE: Partial<TransactionDto> = {
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    senderLabel: null,
  }
  const PAY_PAYOUT: Partial<TransactionDto> = {
    type: 'PAYOUT',
    status: 'PENDING_PAYMENT',
    senderLabel: null,
    senderId: ME,
    payoutRequestId: PAYOUT_ID,
  }
  const EDIT: Partial<TransactionDto> = {
    type: 'SENIOR_INCOME',
    status: 'REJECTED',
    senderLabel: null,
  }
  const DELETED: Partial<TransactionDto> = {
    type: 'EXPENSE',
    status: 'PAID',
    deletedAt: '2026-11-20T10:00:00.000Z',
  }
  const initiateId = `tx-row-initiate-payout-${TX_ID}`
  const payPayoutId = `row-pay-payout-${TX_ID}`
  const editId = `tx-row-edit-${TX_ID}`
  const restoreId = `tx-row-restore-${TX_ID}`

  it('SENIOR sees «Виплатити» on his own open VALIDATED income, not on an ADMIN-period one', () => {
    const { unmount } = renderRow(makeTx(INITIATE), 'SENIOR')
    expect(screen.getByTestId(initiateId)).toBeInTheDocument()
    unmount()
    renderRow(makeTx({ ...INITIATE, adminPeriod: true }), 'SENIOR')
    expect(screen.queryByTestId(initiateId)).toBeNull()
  })

  it('SENIOR sees «Оплатити» on his own open PAYOUT, not on an ADMIN-period one', () => {
    const { unmount } = renderRow(makeTx(PAY_PAYOUT), 'SENIOR')
    expect(screen.getByTestId(payPayoutId)).toBeInTheDocument()
    unmount()
    renderRow(makeTx({ ...PAY_PAYOUT, adminPeriod: true }), 'SENIOR')
    expect(screen.queryByTestId(payPayoutId)).toBeNull()
  })

  it('SENIOR sees «Виправити» on an open REJECTED SENIOR_INCOME', () => {
    renderRow(makeTx(EDIT), 'SENIOR')
    expect(screen.getByTestId(editId)).toBeInTheDocument()
  })

  it.each([
    { name: 'an ADMIN-period row', role: 'SENIOR', tx: { ...EDIT, adminPeriod: true } },
    { name: 'an ADMIN viewer', role: 'ADMIN', tx: EDIT },
    { name: 'a REJECTED row of another type', role: 'SENIOR', tx: { ...EDIT, type: 'EXPENSE' } },
    { name: 'a PENDING SENIOR_INCOME', role: 'SENIOR', tx: { ...EDIT, status: 'PENDING' } },
  ] as { name: string; role: string; tx: Partial<TransactionDto> }[])(
    'no «Виправити» for $name',
    ({ role, tx }) => {
      renderRow(makeTx(tx), role)
      expect(screen.queryByTestId(editId)).toBeNull()
    },
  )

  it('ADMIN sees «Відновити» on a deleted row', () => {
    renderRow(makeTx(DELETED), 'ADMIN')
    expect(screen.getByTestId(restoreId)).toBeInTheDocument()
  })

  it.each([
    { name: 'a live row (ADMIN)', role: 'ADMIN', tx: { ...DELETED, deletedAt: null } },
    { name: 'a deleted row seen by a MANAGER', role: 'MANAGER', tx: DELETED },
    { name: 'a deleted ADMIN-period row', role: 'ADMIN', tx: { ...DELETED, adminPeriod: true } },
  ] as { name: string; role: string; tx: Partial<TransactionDto> }[])(
    'no «Відновити» on $name',
    ({ role, tx }) => {
      renderRow(makeTx(tx), role)
      expect(screen.queryByTestId(restoreId)).toBeNull()
    },
  )
})

// QA-LOW-2 (spec §5.1): a former partner reads a pre-cutoff row with its parties, as he did as an
// ADMIN. The API sends them unmasked on these rows; every other MANAGER row keeps the masked layout.
describe('TransactionRow — an ADMIN-period row shows both parties to a former partner', () => {
  const OTHER = '44444444-4444-4444-8444-444444444444'
  const PROJECT = '55555555-5555-4555-8555-555555555555'
  const TRANSFER: Partial<TransactionDto> = {
    type: 'ADMIN_TRANSFER',
    status: 'PAID',
    senderLabel: null,
    senderId: OTHER,
    senderName: 'Partner One',
    receiverId: ME,
    receiverName: 'Partner Two',
  }
  const EXPENSE: Partial<TransactionDto> = {
    type: 'EXPENSE',
    status: 'PAID',
    senderLabel: null,
    senderId: OTHER,
    senderName: 'Partner One',
    receiverId: null,
    receiverLabel: 'Hosting Ltd',
  }
  const INCOME: Partial<TransactionDto> = {
    type: 'ADMIN_INCOME',
    status: 'VALIDATED',
    senderLabel: null,
    projectId: PROJECT,
    projectName: 'Acme',
    receiverName: 'Partner Two',
  }
  const rowEl = () => screen.getByTestId(`tx-row-${TX_ID}`)

  it('a transfer names the sender and the receiver', () => {
    renderRow(makeTx({ ...TRANSFER, adminPeriod: true }), 'MANAGER')
    expect(within(rowEl()).getByRole('link', { name: 'Partner One' })).toBeInTheDocument()
    expect(within(rowEl()).getByRole('link', { name: 'Partner Two' })).toBeInTheDocument()
    expect(within(rowEl()).queryByTestId('tx-row-manager-payee')).toBeNull()
  })

  it('an expense names who paid and to whom, not an empty cell', () => {
    renderRow(makeTx({ ...EXPENSE, adminPeriod: true }), 'MANAGER')
    expect(within(rowEl()).getByRole('link', { name: 'Partner One' })).toBeInTheDocument()
    expect(within(rowEl()).getByText('Hosting Ltd')).toBeInTheDocument()
  })

  it('an income names the project once, in the pair, with no second project link', () => {
    renderRow(makeTx({ ...INCOME, adminPeriod: true }), 'MANAGER')
    expect(within(rowEl()).getAllByText('Acme')).toHaveLength(1)
    expect(within(rowEl()).queryByRole('link', { name: 'Acme' })).toBeNull()
  })

  it('a live MANAGER transfer keeps the masked layout: the payee only, no sender', () => {
    renderRow(makeTx(TRANSFER), 'MANAGER')
    expect(within(rowEl()).getByTestId('tx-row-manager-payee')).toHaveTextContent('Partner Two')
    expect(within(rowEl()).queryByText('Partner One')).toBeNull()
  })

  it('a live MANAGER income keeps the project link (he has no pair)', () => {
    renderRow(makeTx(INCOME), 'MANAGER')
    expect(within(rowEl()).getByRole('link', { name: 'Acme' })).toBeInTheDocument()
  })

  it('an ADMIN reads the same transfer with both parties (the layout he had)', () => {
    renderRow(makeTx(TRANSFER), 'ADMIN')
    expect(within(rowEl()).getByRole('link', { name: 'Partner One' })).toBeInTheDocument()
    expect(within(rowEl()).getByRole('link', { name: 'Partner Two' })).toBeInTheDocument()
  })
})
