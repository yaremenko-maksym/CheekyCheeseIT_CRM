/**
 * The row-action gates of §1.2, as one pure function shared by the desktop row and the
 * phone / tablet detail. Each gate: the all-true case, then one case per conjunct flipped.
 */
import { describe, expect, it } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { getRowActions, type RowActionKey } from '../row-actions'

const ME = 'user-me'

function tx(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PENDING',
    amount: '100',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    payoutRequestId: null,
    deletedAt: null,
    createdBy: 'someone-else',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  } as TransactionDto
}

function on(t: TransactionDto, role: string, userId: string | null = ME): RowActionKey[] {
  const a = getRowActions(t, role, userId)
  return (Object.keys(a) as RowActionKey[]).filter((k) => a[k])
}

const DELETED = '2026-11-01T00:00:00.000Z'

describe('getRowActions — validate (ADMIN · SENIOR_INCOME · PENDING)', () => {
  const ok = tx({ type: 'SENIOR_INCOME', status: 'PENDING' })
  it('all true', () => expect(on(ok, 'ADMIN')).toContain('validate'))
  it('not ADMIN', () => expect(on(ok, 'SENIOR')).not.toContain('validate'))
  it('DROP_INCOME: listed in the queue, no action of its own', () =>
    expect(on({ ...ok, type: 'DROP_INCOME' }, 'ADMIN')).not.toContain('validate'))
  it('other type', () =>
    expect(on({ ...ok, type: 'ADMIN_INCOME' }, 'ADMIN')).not.toContain('validate'))
  it('other status', () =>
    expect(on({ ...ok, status: 'VALIDATED' }, 'ADMIN')).not.toContain('validate'))
  it('deleted', () => expect(on({ ...ok, deletedAt: DELETED }, 'ADMIN')).not.toContain('validate'))
})

describe('getRowActions — initiatePayout (SENIOR · own VALIDATED SENIOR_INCOME · no request)', () => {
  const ok = tx({ type: 'SENIOR_INCOME', status: 'VALIDATED', receiverId: ME })
  it('all true', () => expect(on(ok, 'SENIOR')).toContain('initiatePayout'))
  it('not SENIOR', () => expect(on(ok, 'ADMIN')).not.toContain('initiatePayout'))
  it('other type', () =>
    expect(on({ ...ok, type: 'PAYOUT' }, 'SENIOR')).not.toContain('initiatePayout'))
  it('other status', () =>
    expect(on({ ...ok, status: 'PENDING' }, 'SENIOR')).not.toContain('initiatePayout'))
  it('request exists', () =>
    expect(on({ ...ok, payoutRequestId: 'pr-1' }, 'SENIOR')).not.toContain('initiatePayout'))
  it('not own', () =>
    expect(on({ ...ok, receiverId: 'other' }, 'SENIOR')).not.toContain('initiatePayout'))
  it('deleted', () =>
    expect(on({ ...ok, deletedAt: DELETED }, 'SENIOR')).not.toContain('initiatePayout'))
  it('no receiver on the row and no user id', () =>
    expect(on({ ...ok, receiverId: null }, 'SENIOR', null)).not.toContain('initiatePayout'))
})

describe('getRowActions — payPayout (SENIOR · PAYOUT · PENDING_PAYMENT · request · sender = self)', () => {
  const ok = tx({
    type: 'PAYOUT',
    status: 'PENDING_PAYMENT',
    payoutRequestId: 'pr-1',
    senderId: ME,
  })
  it('all true', () => expect(on(ok, 'SENIOR')).toContain('payPayout'))
  it('not SENIOR', () => expect(on(ok, 'ADMIN')).not.toContain('payPayout'))
  it('other type', () =>
    expect(on({ ...ok, type: 'PAYOUT_ADMIN' }, 'SENIOR')).not.toContain('payPayout'))
  it('other status', () =>
    expect(on({ ...ok, status: 'PAID' }, 'SENIOR')).not.toContain('payPayout'))
  it('no request', () =>
    expect(on({ ...ok, payoutRequestId: null }, 'SENIOR')).not.toContain('payPayout'))
  it('other sender', () =>
    expect(on({ ...ok, senderId: 'other' }, 'SENIOR')).not.toContain('payPayout'))
  it('deleted', () =>
    expect(on({ ...ok, deletedAt: DELETED }, 'SENIOR')).not.toContain('payPayout'))
  it('no sender on the row and no user id', () =>
    expect(on({ ...ok, senderId: null }, 'SENIOR', null)).not.toContain('payPayout'))
})

describe('getRowActions — confirmPayout (ADMIN · PAYOUT · PENDING_PAYMENT)', () => {
  const ok = tx({ type: 'PAYOUT', status: 'PENDING_PAYMENT' })
  it('all true', () => expect(on(ok, 'ADMIN')).toContain('confirmPayout'))
  it.each(['SENIOR', 'HR', 'JUNIOR', 'DROP'])('not %s', (role) =>
    expect(on(ok, role)).not.toContain('confirmPayout'),
  )
  it('other type', () =>
    expect(on({ ...ok, type: 'SALARY' }, 'ADMIN')).not.toContain('confirmPayout'))
  it('other status', () =>
    expect(on({ ...ok, status: 'PAID' }, 'ADMIN')).not.toContain('confirmPayout'))
  it('deleted', () =>
    expect(on({ ...ok, deletedAt: DELETED }, 'ADMIN')).not.toContain('confirmPayout'))
})

describe('getRowActions — editRejected (SENIOR · SENIOR_INCOME · REJECTED · receiver = self)', () => {
  const ok = tx({ type: 'SENIOR_INCOME', status: 'REJECTED', receiverId: ME, senderId: 'other' })
  it('all true', () => expect(on(ok, 'SENIOR')).toContain('editRejected'))
  it('the sender, not the receiver', () =>
    expect(on({ ...ok, receiverId: 'other', senderId: ME }, 'SENIOR')).not.toContain(
      'editRejected',
    ))
  it('no receiver on the row', () =>
    expect(on({ ...ok, receiverId: null }, 'SENIOR', null)).not.toContain('editRejected'))
  // `finance/index.tsx` passes `user?.id ?? ''` when the user is absent.
  it('empty user id', () => expect(on(ok, 'SENIOR', '')).not.toContain('editRejected'))
  it('undefined user id', () =>
    expect(getRowActions(ok, 'SENIOR', undefined).editRejected).toBe(false))
  it('not SENIOR', () => expect(on(ok, 'ADMIN')).not.toContain('editRejected'))
  it('other type', () =>
    expect(on({ ...ok, type: 'SALARY' }, 'SENIOR')).not.toContain('editRejected'))
  it('other status', () =>
    expect(on({ ...ok, status: 'PENDING' }, 'SENIOR')).not.toContain('editRejected'))
  it('deleted', () =>
    expect(on({ ...ok, deletedAt: DELETED }, 'SENIOR')).not.toContain('editRejected'))
})

describe('getRowActions — paySalary / addSalaryPart (ADMIN · SALARY)', () => {
  const ok = tx({ type: 'SALARY', status: 'PENDING' })
  it('PENDING salary: both', () => {
    expect(on(ok, 'ADMIN')).toContain('paySalary')
    expect(on(ok, 'ADMIN')).toContain('addSalaryPart')
  })
  it('PAID salary: part only', () => {
    expect(on({ ...ok, status: 'PAID' }, 'ADMIN')).not.toContain('paySalary')
    expect(on({ ...ok, status: 'PAID' }, 'ADMIN')).toContain('addSalaryPart')
  })
  it('not ADMIN: neither', () => {
    expect(on(ok, 'SENIOR')).not.toContain('paySalary')
    expect(on(ok, 'SENIOR')).not.toContain('addSalaryPart')
  })
  it('other type: neither', () => {
    expect(on({ ...ok, type: 'EXPENSE' }, 'ADMIN')).not.toContain('paySalary')
    expect(on({ ...ok, type: 'EXPENSE' }, 'ADMIN')).not.toContain('addSalaryPart')
  })
  it('deleted: neither', () => {
    expect(on({ ...ok, deletedAt: DELETED }, 'ADMIN')).not.toContain('paySalary')
    expect(on({ ...ok, deletedAt: DELETED }, 'ADMIN')).not.toContain('addSalaryPart')
  })
})

describe('getRowActions — settle (ADMIN · SENIOR_/DROP_PENDING_PAYOUT · PENDING_PAYMENT)', () => {
  const ok = tx({ type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })
  it('senior IOU', () => expect(on(ok, 'ADMIN')).toContain('settle'))
  it('drop IOU', () =>
    expect(on({ ...ok, type: 'DROP_PENDING_PAYOUT' }, 'ADMIN')).toContain('settle'))
  it('not ADMIN', () => expect(on(ok, 'SENIOR')).not.toContain('settle'))
  it('other type', () => expect(on({ ...ok, type: 'PAYOUT' }, 'ADMIN')).not.toContain('settle'))
  it('other status', () => expect(on({ ...ok, status: 'PAID' }, 'ADMIN')).not.toContain('settle'))
  it('deleted', () => expect(on({ ...ok, deletedAt: DELETED }, 'ADMIN')).not.toContain('settle'))
})

describe('getRowActions — adminEdit / delete (ADMIN · not PAYOUT(_ADMIN) · PENDING_PAYMENT or no request)', () => {
  const ok = tx({ type: 'EXPENSE', status: 'PAID' })
  it('no request: both', () => {
    expect(on(ok, 'ADMIN')).toContain('adminEdit')
    expect(on(ok, 'ADMIN')).toContain('delete')
  })
  it('request but PENDING_PAYMENT: both', () => {
    const t = { ...ok, payoutRequestId: 'pr-1', status: 'PENDING_PAYMENT' as const }
    expect(on(t, 'ADMIN')).toContain('adminEdit')
    expect(on(t, 'ADMIN')).toContain('delete')
  })
  it('request and not PENDING_PAYMENT: neither', () => {
    const t = { ...ok, payoutRequestId: 'pr-1' }
    expect(on(t, 'ADMIN')).not.toContain('adminEdit')
    expect(on(t, 'ADMIN')).not.toContain('delete')
  })
  it('PAYOUT: neither', () => {
    expect(on({ ...ok, type: 'PAYOUT' }, 'ADMIN')).not.toContain('adminEdit')
    expect(on({ ...ok, type: 'PAYOUT' }, 'ADMIN')).not.toContain('delete')
  })
  it('PAYOUT_ADMIN: neither', () => {
    expect(on({ ...ok, type: 'PAYOUT_ADMIN' }, 'ADMIN')).not.toContain('adminEdit')
    expect(on({ ...ok, type: 'PAYOUT_ADMIN' }, 'ADMIN')).not.toContain('delete')
  })
  it('not ADMIN: neither', () => {
    expect(on(ok, 'SENIOR')).not.toContain('adminEdit')
    expect(on(ok, 'SENIOR')).not.toContain('delete')
  })
  it('deleted: neither', () => {
    expect(on({ ...ok, deletedAt: DELETED }, 'ADMIN')).not.toContain('adminEdit')
    expect(on({ ...ok, deletedAt: DELETED }, 'ADMIN')).not.toContain('delete')
  })
})

describe('getRowActions — restore (ADMIN · deleted row)', () => {
  const ok = tx({ deletedAt: DELETED })
  it('deleted row is restore only', () => expect(on(ok, 'ADMIN')).toEqual(['restore']))
  it('not ADMIN', () => expect(on(ok, 'SENIOR')).toEqual([]))
  it('live row', () => expect(on({ ...ok, deletedAt: null }, 'ADMIN')).not.toContain('restore'))
})

// Former partner history §2: an ADMIN-era row is read-only for everyone, restore included.
describe('getRowActions — admin period', () => {
  it.each(['ADMIN', 'MANAGER', 'SENIOR'])('%s gets no action, live or deleted', (role) => {
    const rows = [
      tx({ type: 'SENIOR_INCOME', status: 'PENDING', receiverId: ME }),
      tx({ type: 'SENIOR_INCOME', status: 'VALIDATED', receiverId: ME }),
      tx({ type: 'SENIOR_INCOME', status: 'REJECTED', receiverId: ME }),
      tx({ type: 'PAYOUT', status: 'PENDING_PAYMENT', payoutRequestId: 'pr-1', senderId: ME }),
      tx({ type: 'SALARY', status: 'PENDING', receiverName: 'Олег' }),
      tx({ type: 'DROP_PENDING_PAYOUT', status: 'PENDING_PAYMENT' }),
      tx({ type: 'EXPENSE', status: 'PAID', canAttachReceipt: true, createdBy: ME }),
    ]
    for (const row of rows) {
      expect(on({ ...row, adminPeriod: true }, role)).toEqual([])
      expect(on({ ...row, adminPeriod: true, deletedAt: DELETED }, role)).toEqual([])
    }
  })
})

describe('getRowActions — attachReceipt (canAttachReceipt, never on a deleted row)', () => {
  it('ADMIN on any row', () => expect(on(tx({}), 'ADMIN')).toContain('attachReceipt'))
  it('author without a receipt', () =>
    expect(on(tx({ createdBy: ME }), 'SENIOR')).toContain('attachReceipt'))
  it('neither ADMIN nor author', () => expect(on(tx({}), 'SENIOR')).not.toContain('attachReceipt'))
  it('deleted', () =>
    expect(on(tx({ deletedAt: DELETED }), 'ADMIN')).not.toContain('attachReceipt'))
})

describe('getRowActions — attribution (ADMIN, an unpaid salary, live)', () => {
  const ok = { type: 'SALARY', status: 'PENDING', salaryMonth: '2027-01' } as const
  it.each<[string, Partial<TransactionDto>, string, boolean]>([
    ['all true', {}, 'ADMIN', true],
    ['another role', {}, 'SENIOR', false],
    ['deleted', { deletedAt: DELETED }, 'ADMIN', false],
    ['another row', { type: 'PAYOUT' }, 'ADMIN', false],
  ])('%s', (_name, over, role, isOffered) => {
    expect(on(tx({ ...ok, ...over }), role).includes('attribution')).toBe(isOffered)
  })
})

// Manager-role plan PR 7b: a MANAGER pays the salaries the server lets a manager pay (the DTO
// names their receiver) and settles a company IOU. Every other row offers no action: the parties
// and the author arrive nulled (`mapTxForManager`).
describe('getRowActions — MANAGER pays a named salary, confirms a payout, settles an IOU, nothing else', () => {
  const TYPES = [
    'SENIOR_INCOME',
    'PAYOUT',
    'SALARY',
    'SENIOR_PENDING_PAYOUT',
    'DROP_PENDING_PAYOUT',
    'EXPENSE',
    'ADMIN_INCOME',
    'MANAGER_PAYOUT',
  ] as const
  const STATUSES = ['PENDING', 'VALIDATED', 'REJECTED', 'PENDING_PAYMENT', 'PAID'] as const
  const rows = TYPES.flatMap((type) =>
    STATUSES.flatMap((status) =>
      [null, DELETED].map((deletedAt) =>
        tx({
          type,
          status,
          deletedAt,
          createdBy: null,
          receiverName: null,
          payoutRequestId: 'pr-1',
        }),
      ),
    ),
  )
  it('stripped rows, live and deleted', () => {
    expect(rows).toHaveLength(80)
    for (const row of rows) {
      const iou = row.type === 'SENIOR_PENDING_PAYOUT' || row.type === 'DROP_PENDING_PAYOUT'
      const settles = iou && row.status === 'PENDING_PAYMENT' && !row.deletedAt
      // #1640: a MANAGER confirms a pending payout too.
      const confirms = row.type === 'PAYOUT' && row.status === 'PENDING_PAYMENT' && !row.deletedAt
      expect(on(row, 'MANAGER')).toEqual(settles ? ['settle'] : confirms ? ['confirmPayout'] : [])
    }
  })
  it('a salary with a named receiver: pay only while PENDING and live, never «add part»', () => {
    const salary = tx({ type: 'SALARY', status: 'PENDING', receiverName: 'Олег' })
    expect(on(salary, 'MANAGER')).toEqual(['paySalary'])
    expect(on({ ...salary, status: 'PAID' }, 'MANAGER')).toEqual([])
    expect(on({ ...salary, deletedAt: DELETED }, 'MANAGER')).toEqual([])
    expect(on({ ...salary, type: 'EXPENSE' }, 'MANAGER')).toEqual([])
  })
  it('ADMIN pays a salary without a receiver name; SENIOR and HR pay and settle nothing', () => {
    const salary = tx({ type: 'SALARY', status: 'PENDING', receiverName: null })
    const iou = tx({ type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })
    expect(on(salary, 'ADMIN')).toContain('paySalary')
    for (const role of ['SENIOR', 'HR']) {
      expect(on({ ...salary, receiverName: 'Олег' }, role)).toEqual([])
      expect(on(iou, role)).toEqual([])
    }
  })
  it('attach follows the server flag of the row', () => {
    expect(on(tx({ canAttachReceipt: true }), 'MANAGER')).toEqual(['attachReceipt'])
    expect(on(tx({ canAttachReceipt: false, createdBy: ME }), 'MANAGER')).toEqual([])
  })
  it('a row naming him as a party offers no money action', () => {
    const own = tx({ type: 'SENIOR_INCOME', status: 'VALIDATED', receiverId: ME, senderId: ME })
    expect(on(own, 'MANAGER')).toEqual([])
  })
})
