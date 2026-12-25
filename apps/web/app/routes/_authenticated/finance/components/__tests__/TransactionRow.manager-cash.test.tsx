/**
 * Manager-role plan PR 7b (item 5): a MANAGER reaches the cash actions the API now allows him —
 * pay a SALARY and settle a company IOU on his own snapshot. His rows arrive masked (no parties),
 * so the row gates on type + status only; the server refuses a row outside his snapshot with a
 * localized 403. Confirm payout follows the `canConfirmPayout` answer the server puts on the row.
 */
import { describe, expect, it, vi, beforeAll } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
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
// SO-7 (fix round 5): DTOs produced by the real `mapTxForManager`.
import { MANAGER_DTO } from './__fixtures__/manager-mapped-dtos'

// The MANAGER the fixture rows were mapped for (`manager-dto-fixture.unit.spec.ts` › ME).
const VIEWER_ID = '00000000-0000-4000-8000-0000000000bb'
const TX_ID = '22222222-2222-4222-8222-222222222222'

// The masked shape a MANAGER reads (`mapTxForManager`): every party field is null.
function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: TX_ID,
    type: 'SALARY',
    status: 'PENDING',
    amount: '560',
    currency: 'USD',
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

function renderRow(tx: TransactionDto, role: string, onClick?: (t: TransactionDto) => void) {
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
          {...(onClick ? { onClick } : {})}
        />
      </tbody>
    </table>,
    { wrapper: I18nTestProvider },
  )
}

const DELETED = { deletedAt: '2026-10-04T18:00:00.000Z' } as Partial<TransactionDto>

describe('TransactionRow — MANAGER pays a PENDING salary (PR 7b; D-PAY-SCOPE)', () => {
  const ID = `tx-row-pay-salary-${TX_ID}`
  const payId = (tx: TransactionDto) => `tx-row-pay-salary-${tx.id}`

  it('ADMIN sees pay salary on a PENDING SALARY row', () => {
    renderRow(makeTx(), 'ADMIN')
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  // SPEC-L-7 / QA-MED-5 / SO-6: the button follows the server's pay predicate, which the mapper
  // mirrors by naming the payee; any receiver role but himself.
  // Owner 2026-12-20: also a junior of another manager, or of none.
  it.each([
    'payableSalary',
    'manualSalary',
    'otherManagerJuniorSalary',
    'unassignedJuniorSalary',
  ] as const)('MANAGER sees pay salary on the row the server lets him pay (%s)', (name) => {
    renderRow(MANAGER_DTO[name], 'MANAGER')
    expect(screen.getByTestId(payId(MANAGER_DTO[name]))).toBeInTheDocument()
  })

  // Fix round 6 (SO-3): an archived receiver is no salary of his to pay.
  it.each([
    'archivedProjectSalary',
    'ownSalary',
    'archivedReceiverSalary',
    'otherManagerSeniorSalary',
    'otherManagerPaidSalary',
  ] as const)('MANAGER does not see pay salary on a row the server refuses (%s)', (name) => {
    renderRow(MANAGER_DTO[name], 'MANAGER')
    expect(screen.queryByTestId(payId(MANAGER_DTO[name]))).not.toBeInTheDocument()
  })

  it.each(['SENIOR', 'HR', 'JUNIOR', 'DROP'])('%s does not see pay salary', (role) => {
    renderRow(MANAGER_DTO.payableSalary, role)
    expect(screen.queryByTestId(payId(MANAGER_DTO.payableSalary))).not.toBeInTheDocument()
  })

  it.each([
    ['a PAID salary', { status: 'PAID' }],
    ['a deleted salary', DELETED],
    ['a named PENDING row that is not a SALARY', { type: 'ADMIN_TRANSFER' }],
  ] as const)('MANAGER does not see pay salary on %s', (_label, over) => {
    const tx = { ...MANAGER_DTO.payableSalary, ...(over as Partial<TransactionDto>) }
    renderRow(tx, 'MANAGER')
    expect(screen.queryByTestId(payId(tx))).not.toBeInTheDocument()
  })

  it('MANAGER does not get «add salary part» (ADMIN only)', () => {
    renderRow(MANAGER_DTO.payableSalary, 'MANAGER')
    expect(
      screen.queryByTestId(`tx-row-add-salary-part-${MANAGER_DTO.payableSalary.id}`),
    ).not.toBeInTheDocument()
  })
})

describe('TransactionRow — MANAGER settles a company IOU (PR 7b)', () => {
  const ID = `tx-row-settle-senior-payout-${TX_ID}`
  const iou = (o: Partial<TransactionDto> = {}) =>
    makeTx({ type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT', ...o })

  it.each([
    ['ADMIN', 'SENIOR_PENDING_PAYOUT'],
    ['MANAGER', 'SENIOR_PENDING_PAYOUT'],
    ['MANAGER', 'DROP_PENDING_PAYOUT'],
  ] as const)('%s sees settle on a PENDING_PAYMENT %s row', (role, type) => {
    renderRow(iou({ type }), role)
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  // #1721: a cached answer or an older API carries no flag: the action stays and the server decides.
  it.each([
    ['a null flag', { canSettlePendingPayout: null }],
    ['a true flag', { canSettlePendingPayout: true }],
  ])('MANAGER sees settle with %s', (_label, over) => {
    renderRow(iou(over), 'MANAGER')
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  it.each(['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'] as const)(
    'MANAGER does not see settle on a %s the server would refuse him (an archived project)',
    (type) => {
      renderRow(iou({ type, canSettlePendingPayout: false }), 'MANAGER')
      expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
    },
  )

  it('the rows the API really sends: offered on the live project, not on the archived one', () => {
    const { settleableIou, archivedIou } = MANAGER_DTO
    renderRow(settleableIou, 'MANAGER')
    renderRow(archivedIou, 'MANAGER')
    const id = (tx: { id: string }) => `tx-row-settle-senior-payout-${tx.id}`
    expect(screen.getByTestId(id(settleableIou))).toBeInTheDocument()
    expect(screen.queryByTestId(id(archivedIou))).not.toBeInTheDocument()
  })

  it('ADMIN sees settle whatever the flag says', () => {
    renderRow(iou({ canSettlePendingPayout: false }), 'ADMIN')
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  it.each(['SENIOR', 'HR', 'DROP'])('%s does not see settle', (role) => {
    renderRow(iou(), role)
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it.each([
    ['a PAID IOU', { status: 'PAID' }],
    ['a deleted IOU', DELETED],
  ] as const)('MANAGER does not see settle on %s', (_label, over) => {
    renderRow(iou(over as Partial<TransactionDto>), 'MANAGER')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })
})

// Owner decision 2026-12-15: a MANAGER confirms a payout too. His masked row (no snapshot, no
// period, no payout request) cannot tell the write scope, so the API answers it on the row (#1721).
describe('TransactionRow — MANAGER confirms a PENDING_PAYMENT payout (owner 2026-12-15)', () => {
  const ID = `confirm-payout-button-${TX_ID}`
  const payout = (o: Partial<TransactionDto> = {}) =>
    makeTx({ type: 'PAYOUT', status: 'PENDING_PAYMENT', ...o })

  // A cached answer or an older API carries no flag: the action stays and the server decides.
  it.each([
    ['without the flag', {}],
    ['with a null flag', { canConfirmPayout: null }],
    ['with a true flag', { canConfirmPayout: true }],
  ])('MANAGER sees confirm payout on his masked PENDING_PAYMENT PAYOUT row %s', (_label, over) => {
    renderRow(payout(over), 'MANAGER')
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  it('MANAGER does not see it where the server would refuse him (an archived project)', () => {
    renderRow(payout({ canConfirmPayout: false }), 'MANAGER')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it('the rows the API really sends: offered on the live payout, not on the archived one', () => {
    const { confirmablePayout, archivedPayout } = MANAGER_DTO
    renderRow(confirmablePayout, 'MANAGER')
    renderRow(archivedPayout, 'MANAGER')
    expect(screen.getByTestId(`confirm-payout-button-${confirmablePayout.id}`)).toBeInTheDocument()
    expect(
      screen.queryByTestId(`confirm-payout-button-${archivedPayout.id}`),
    ).not.toBeInTheDocument()
  })

  it('ADMIN sees it whatever the flag says', () => {
    renderRow(payout({ canConfirmPayout: false }), 'ADMIN')
    expect(screen.getByTestId(ID)).toBeInTheDocument()
  })

  it('the click hands the row to the confirm handler', () => {
    const onConfirmPayout = vi.fn()
    const tx = payout()
    render(
      <table>
        <tbody>
          <TransactionRow
            tx={tx}
            role="MANAGER"
            rates={undefined}
            currentUserId={VIEWER_ID}
            onConfirmPayout={onConfirmPayout}
          />
        </tbody>
      </table>,
      { wrapper: I18nTestProvider },
    )
    fireEvent.click(screen.getByTestId(ID))
    expect(onConfirmPayout).toHaveBeenCalledWith(tx)
  })

  it('no button when the handler is not wired', () => {
    render(
      <table>
        <tbody>
          <TransactionRow
            tx={payout()}
            role="MANAGER"
            rates={undefined}
            currentUserId={VIEWER_ID}
          />
        </tbody>
      </table>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })

  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'ACCOUNTANT'])(
    '%s does not see confirm payout on the same row',
    (role) => {
      renderRow(payout(), role)
      expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
    },
  )

  it.each([
    ['a PAID PAYOUT', { status: 'PAID' }],
    ['a PENDING_PAYMENT row of another type', { type: 'SENIOR_PENDING_PAYOUT' }],
    ['a deleted PAYOUT', DELETED],
    ['an ADMIN-period PAYOUT', { adminPeriod: true }],
  ] as const)('MANAGER does not see confirm payout on %s', (_label, over) => {
    renderRow(payout(over as Partial<TransactionDto>), 'MANAGER')
    expect(screen.queryByTestId(ID)).not.toBeInTheDocument()
  })
})

describe('TransactionRow — the income label names no admin for any role (owner 2026-12-10)', () => {
  it.each(['MANAGER', 'ADMIN'])('%s sees «Дохід з проєкту» on an ADMIN_INCOME row', (role) => {
    renderRow(makeTx({ type: 'ADMIN_INCOME', status: 'PAID' }), role)
    expect(screen.getByText('Дохід з проєкту')).toBeInTheDocument()
    expect(screen.queryByText('Дохід адміна')).not.toBeInTheDocument()
  })

  it('MANAGER: the clickable row names the neutral label to a screen reader', () => {
    renderRow(makeTx({ type: 'ADMIN_INCOME', status: 'PAID' }), 'MANAGER', () => {})
    expect(screen.getByTestId(`tx-row-${TX_ID}`)).toHaveAttribute(
      'aria-label',
      'Відкрити транзакцію: Дохід з проєкту',
    )
  })

  it('MANAGER keeps every other type label', () => {
    renderRow(makeTx({ type: 'SALARY' }), 'MANAGER')
    expect(screen.getByText('Зарплата')).toBeInTheDocument()
  })
})

// D-PAYEE (owner, PR 7b fix round 3): the mapper unmasks the receiver only on a SALARY row he may
// pay; the row names him then, and stays party-free otherwise.
describe('TransactionRow — MANAGER sees the payee of a salary he may pay (D-PAYEE)', () => {
  it('names the receiver when the row carries one', () => {
    renderRow(MANAGER_DTO.payableSalary, 'MANAGER')
    expect(screen.getByTestId('tx-row-manager-payee')).toHaveTextContent('Staff Name')
  })

  // Fix round 6 (SO-3): one rule for the name and the Pay button.
  it.each(['archivedReceiverSalary', 'ownSalary'] as const)(
    'renders no payee line on a masked row (%s)',
    (name) => {
      renderRow(MANAGER_DTO[name], 'MANAGER')
      expect(screen.queryByTestId('tx-row-manager-payee')).not.toBeInTheDocument()
    },
  )
})

// SO-1 + QA-MED-3/4 (fix round 4); fix round 6 (SO-2, SPEC-L-9): `mapTxForManager` copies back
// `createdBy` (as his own id) and the receipt fields only where he bound the receipt
// (`isManagerOwnReceipt`), and answers the attach control with `canAttachReceipt`
// (`isManagerReceiptBindable(…, 'attach')`). These rows come from the real mapper.
describe('TransactionRow — MANAGER receipt on his rows (SO-1, QA-MED-3/4)', () => {
  const attach = (tx: TransactionDto) => `tx-row-attach-receipt-${tx.id}`
  const indicator = (tx: TransactionDto) => `tx-row-receipt-indicator-${tx.id}`

  it('his authored handover with his own link: the replace control', () => {
    const tx = MANAGER_DTO.authoredHandoverOwnLink
    renderRow(tx, 'MANAGER')
    expect(screen.getByTestId(attach(tx))).toHaveAccessibleName('Замінити чек')
  })

  it('his authored row with no receipt yet: the attach control', () => {
    const tx = MANAGER_DTO.authoredHandoverNoReceipt
    renderRow(tx, 'MANAGER')
    expect(screen.getByTestId(attach(tx))).toHaveAccessibleName('Прикріпити чек')
  })

  it('his salary he paid (not the author): the receipt shows, no attach control', () => {
    const tx = MANAGER_DTO.paidSalaryOwnLink
    renderRow(tx, 'MANAGER')
    expect(screen.getByTestId(indicator(tx))).toBeInTheDocument()
    expect(screen.queryByTestId(attach(tx))).not.toBeInTheDocument()
  })

  it('a party-only or foreign row (mapped: no author, no receipt): neither', () => {
    const tx = MANAGER_DTO.foreignHandover
    renderRow(tx, 'MANAGER')
    expect(screen.queryByTestId(attach(tx))).not.toBeInTheDocument()
    expect(screen.queryByTestId(indicator(tx))).not.toBeInTheDocument()
  })

  // Fix round 6 (SO-2 = CR-L-1 = QA-MED-6): the hidden ADMIN file made the author rule offer an
  // attach the server refuses; the server flag is false there.
  it('his unpaid row with an ADMIN’s file: no receipt, no attach control', () => {
    const tx = MANAGER_DTO.authoredPendingAdminFile
    renderRow(tx, 'MANAGER')
    expect(screen.queryByTestId(attach(tx))).not.toBeInTheDocument()
    expect(screen.queryByTestId(indicator(tx))).not.toBeInTheDocument()
  })
})
