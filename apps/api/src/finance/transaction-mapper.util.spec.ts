import type { SessionUser } from '@crm/shared'
import { isManagerPayKeepingReceipt, isManagerReceiptBindable } from './manager-cash-write.policy'
import {
  mapTx,
  mapTxForFormerPartnerHistory,
  mapTxForManager,
  mapTxsForManagerRead,
  type TxWithRelations,
} from './transaction-mapper.util'

const ADMIN_ID = 'admin-1'
const EMP_ID = 'emp-1'
const ISO = '2026-01-02T03:04:05.000Z'
const D = new Date(ISO)

function makeTx(over: Partial<TxWithRelations> = {}): TxWithRelations {
  return {
    id: 'tx-1',
    type: 'PAYOUT',
    status: 'VALIDATED',
    amount: '100.00',
    currency: 'USD',
    originalAmount: '90.00',
    originalCurrency: 'EUR',
    exchangeRate: '1.1',
    settledAmount: '50.00',
    settledCurrency: 'USD',
    senderId: EMP_ID,
    senderLabel: 'Emp Label',
    receiverId: 'emp-2',
    receiverLabel: 'Emp2 Label',
    fundingSource: null,
    projectId: 'p-1',
    payoutRequestId: 'pr-1',
    dropCascadeOrigin: false,
    seniorSharePercent: 30,
    receiptDocumentId: 'doc-1',
    receiptExternalUrl: 'https://x.test/r',
    txHash: '0xhash',
    txFromAddress: '0xfrom',
    validatedBy: ADMIN_ID,
    validatedAt: D,
    rejectionReason: 'rr',
    notes: 'n',
    salaryMonth: '2026-01',
    txDate: D,
    recipientId: 'rec-1',
    createdBy: ADMIN_ID,
    createdAt: D,
    updatedAt: D,
    deletedAt: D,
    deletedBy: 'del-1',
    deletionReason: 'why',
    sender: { displayName: 'Emp Name', role: 'SENIOR' },
    receiver: { displayName: 'Emp2 Name', role: 'JUNIOR' },
    project: { name: 'Proj' },
    payoutRequest: null,
    seniorSharePercentSource: 'TEAM',
    ...over,
  } as unknown as TxWithRelations
}

const viewer = (role: SessionUser['role'], id = 'viewer-1') => ({ id, role }) as SessionUser

const adminSender = {
  senderId: ADMIN_ID,
  senderLabel: 'Max',
  sender: { displayName: 'Max Admin', role: 'ADMIN' },
}
const adminReceiver = {
  receiverId: ADMIN_ID,
  receiverLabel: 'Max',
  receiver: { displayName: 'Max Admin', role: 'ADMIN' },
}

describe('mapTx — privileged viewers see real identity', () => {
  it.each(['ADMIN'] as const)('%s sees internal sender and receiver', (role) => {
    const dto = mapTx(makeTx({ ...adminSender, ...adminReceiver } as never), viewer(role))
    expect(dto.senderId).toBe(ADMIN_ID)
    expect(dto.senderLabel).toBe('Max')
    expect(dto.senderName).toBe('Max Admin')
    expect(dto.receiverId).toBe(ADMIN_ID)
    expect(dto.receiverLabel).toBe('Max')
    expect(dto.receiverName).toBe('Max Admin')
    expect(dto.txFromAddress).toBe('0xfrom')
    expect(dto.validatedBy).toBe(ADMIN_ID)
    expect(dto.createdBy).toBe(ADMIN_ID)
  })
})

describe('mapTx — non-privileged viewers get masked internal parties', () => {
  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const)('%s: internal sender masked', (role) => {
    const dto = mapTx(makeTx(adminSender as never), viewer(role))
    expect(dto.senderId).toBeNull()
    expect(dto.senderLabel).toBe('CheekyCheeseIT')
    expect(dto.senderName).toBeNull()
    // receiver is a normal party: untouched
    expect(dto.receiverId).toBe('emp-2')
    expect(dto.receiverLabel).toBe('Emp2 Label')
    expect(dto.receiverName).toBe('Emp2 Name')
  })

  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const)('%s: internal receiver masked', (role) => {
    const dto = mapTx(makeTx(adminReceiver as never), viewer(role))
    expect(dto.receiverId).toBeNull()
    expect(dto.receiverLabel).toBe('CheekyCheeseIT')
    expect(dto.receiverName).toBeNull()
    // sender is a normal party: untouched
    expect(dto.senderId).toBe(EMP_ID)
    expect(dto.senderLabel).toBe('Emp Label')
    expect(dto.senderName).toBe('Emp Name')
  })

  it('masks company-account funded side via funding source', () => {
    const dto = mapTx(
      makeTx({ senderId: null, senderLabel: 'x', sender: null, fundingSource: 'COMPANY_ACCOUNT' }),
      viewer('SENIOR'),
    )
    expect(dto.senderId).toBeNull()
    expect(dto.senderLabel).toBe('CheekyCheeseIT')
    expect(dto.senderName).toBeNull()
  })

  it('strips audit identities and wallet address', () => {
    const dto = mapTx(makeTx(), viewer('SENIOR'))
    expect(dto.txFromAddress).toBeNull()
    expect(dto.validatedBy).toBeNull()
    expect(dto.createdBy).toBeNull()
  })

  it("preserves the viewer's own id on validatedBy / createdBy", () => {
    const dto = mapTx(makeTx({ validatedBy: 'me', createdBy: 'me' }), viewer('SENIOR', 'me'))
    expect(dto.validatedBy).toBe('me')
    expect(dto.createdBy).toBe('me')
  })

  it('never masks a normal non-internal party', () => {
    const dto = mapTx(makeTx(), viewer('DROP'))
    expect(dto.senderId).toBe(EMP_ID)
    expect(dto.senderLabel).toBe('Emp Label')
    expect(dto.senderName).toBe('Emp Name')
    expect(dto.receiverId).toBe('emp-2')
    expect(dto.receiverLabel).toBe('Emp2 Label')
    expect(dto.receiverName).toBe('Emp2 Name')
  })
})

describe('mapTx — every other field identical for both viewer classes', () => {
  const expected = {
    id: 'tx-1',
    type: 'PAYOUT',
    status: 'VALIDATED',
    amount: '100.00',
    currency: 'USD',
    originalAmount: '90.00',
    originalCurrency: 'EUR',
    exchangeRate: '1.1',
    settledAmount: '50.00',
    settledCurrency: 'USD',
    projectId: 'p-1',
    projectName: 'Proj',
    payoutRequestId: 'pr-1',
    dropCascadeOrigin: false,
    payoutRequest: null,
    seniorSharePercent: 30,
    seniorSharePercentSource: 'TEAM',
    receiptDocumentId: 'doc-1',
    receiptExternalUrl: 'https://x.test/r',
    txHash: '0xhash',
    validatedAt: ISO,
    rejectionReason: 'rr',
    notes: 'n',
    salaryMonth: '2026-01',
    txDate: ISO,
    recipientId: 'rec-1',
    createdAt: ISO,
    updatedAt: ISO,
    deletedAt: ISO,
    deletedBy: 'del-1',
    deletionReason: 'why',
  }

  it.each(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP'] as const)(
    '%s sees the same unmasked fields',
    (role) => {
      expect(mapTx(makeTx(), viewer(role))).toMatchObject(expected)
    },
  )

  it('falls back to nulls for absent optional fields', () => {
    const dto = mapTx(
      makeTx({
        project: null,
        payoutRequest: undefined,
        validatedAt: null,
        deletedAt: null,
        deletedBy: undefined,
        deletionReason: undefined,
        sender: null,
        receiver: null,
        seniorSharePercentSource: undefined,
        recipientId: undefined,
      } as never),
      viewer('ADMIN'),
    )
    expect(dto.projectName).toBeNull()
    expect(dto.payoutRequest).toBeNull()
    expect(dto.validatedAt).toBeNull()
    expect(dto.deletedAt).toBeNull()
    expect(dto.deletedBy).toBeNull()
    expect(dto.deletionReason).toBeNull()
    expect(dto.senderName).toBeNull()
    expect(dto.receiverName).toBeNull()
    expect(dto.seniorSharePercentSource).toBeNull()
    expect(dto.recipientId).toBeNull()
  })
})

describe('mapTx — isDateLocked (UX-M-2): real value for ADMIN only', () => {
  const open = { txHash: null, fundingSource: null, settledAmount: null }

  it.each([
    ['a stored tx hash', { txHash: '0xhash' }],
    ['company-account funding', { fundingSource: 'COMPANY_ACCOUNT' }],
    ['a settlement accumulator', { settledAmount: '50.00' }],
  ])('is true for ADMIN on a row locked by %s', (_cause, lock) => {
    const tx = makeTx({ ...open, ...lock } as never)
    expect(mapTx(tx, viewer('ADMIN')).isDateLocked).toBe(true)
  })

  it('is false for ADMIN on an unlocked row', () => {
    expect(mapTx(makeTx(open as never), viewer('ADMIN')).isDateLocked).toBe(false)
  })

  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP'] as SessionUser['role'][])(
    'is false for %s even on a row locked by every cause',
    (role) => {
      const tx = makeTx({
        txHash: '0xhash',
        fundingSource: 'COMPANY_ACCOUNT',
        settledAmount: '50.00',
      } as never)
      expect(mapTx(tx, viewer(role)).isDateLocked).toBe(false)
    },
  )
})

describe('mapTx — senior% snapshot only on rows where it is the row share (PR 5b)', () => {
  it.each(['DROP_INCOME', 'ADMIN_INCOME'] as const)(
    '%s keeps its payout-only senior snapshot out of the DTO',
    (type) => {
      const dto = mapTx(makeTx({ type }), viewer('ADMIN'))
      expect(dto.seniorSharePercent).toBeNull()
      expect(dto.seniorSharePercentSource).toBeNull()
    },
  )

  it.each(['SENIOR_INCOME', 'PAYOUT'] as const)('%s still exposes it', (type) => {
    const dto = mapTx(makeTx({ type }), viewer('ADMIN'))
    expect(dto.seniorSharePercent).toBe(30)
    expect(dto.seniorSharePercentSource).toBe('TEAM')
  })
})

describe('mapTx — PR 5c expense category, scope and manager attribution: ADMIN only', () => {
  const attributed = {
    type: 'EXPENSE',
    expenseCategory: 'TAX',
    expenseScope: 'MANAGER_SETTLEMENT',
    managerId: 'mgr-9',
    managerSharePercent: 0,
  }

  it('exposes them to ADMIN', () => {
    const dto = mapTx(makeTx(attributed as never), viewer('ADMIN'))
    expect(dto.expenseCategory).toBe('TAX')
    expect(dto.expenseScope).toBe('MANAGER_SETTLEMENT')
    expect(dto.managerId).toBe('mgr-9')
    expect(dto.managerSharePercent).toBe(0)
  })

  it('reads a legacy row without the columns as null for ADMIN', () => {
    const dto = mapTx(makeTx(), viewer('ADMIN'))
    expect(dto.expenseCategory).toBeNull()
    expect(dto.expenseScope).toBeNull()
    expect(dto.managerId).toBeNull()
    expect(dto.managerSharePercent).toBeNull()
  })

  it.each(['ACCOUNTANT', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] as SessionUser['role'][])(
    'nulls all of them for %s',
    (role) => {
      const dto = mapTx(makeTx(attributed as never), viewer(role))
      expect(dto.expenseCategory).toBeNull()
      expect(dto.expenseScope).toBeNull()
      expect(dto.managerId).toBeNull()
      expect(dto.managerSharePercent).toBeNull()
    },
  )

  it('nulls all of them in the MANAGER allowlist projection', () => {
    const dto = mapTxForManager(makeTx(attributed as never), viewer('MANAGER'))
    expect(dto.expenseCategory).toBeNull()
    expect(dto.expenseScope).toBeNull()
    expect(dto.managerId).toBeNull()
    expect(dto.managerSharePercent).toBeNull()
  })
})

// Owner D-PAYEE / D-PAY-SCOPE (PR 7b; fix round 5): on his salary row — his snapshot, after the
// cutoff, any receiver but himself, no project or a live one, any status (`isManagerSalaryRow`, the
// pay path's own gate) — he sees the receiver's display name. Every other counterparty stays masked.
describe('mapTxForManager — the payee of his own payable salary row (D-PAY-SCOPE)', () => {
  const MANAGER = viewer('MANAGER', 'manager-1')
  const payable = {
    type: 'SALARY',
    managerId: 'manager-1',
    periodMonth: '2026-12',
    receiver: { displayName: 'Junior Name', role: 'JUNIOR', archivedAt: null },
    project: { name: 'Proj', archivedAt: null },
  }

  it('shows the receiver name and nothing else of the counterparties', () => {
    const dto = mapTxForManager(makeTx(payable as never), MANAGER)
    expect(dto.receiverName).toBe('Junior Name')
    expect(dto.receiverId).toBeNull()
    expect(dto.receiverLabel).toBeNull()
    expect(dto.senderName).toBeNull()
    expect(dto.senderId).toBeNull()
  })

  it.each(['HR', 'ACCOUNTANT', 'SENIOR'])('shows the name of a %s receiver', (role) => {
    const row = { ...payable, receiver: { displayName: 'Staff Name', role, archivedAt: null } }
    expect(mapTxForManager(makeTx(row as never), MANAGER).receiverName).toBe('Staff Name')
  })

  it.each([
    ['a legacy month', { periodMonth: '2026-11' }],
    [
      'his own salary',
      { receiverId: 'manager-1', receiver: { displayName: 'Me', role: 'MANAGER' } },
    ],
    ['no receiver', { receiverId: null, receiver: null }],
    // Fix round 6 (SO-3): an archived receiver has no Pay button, so no name either.
    [
      'an archived receiver',
      { receiver: { displayName: 'Junior Name', role: 'JUNIOR', archivedAt: new Date() } },
    ],
    [
      'a receiver read without its archive flag',
      { receiver: { displayName: 'Junior Name', role: 'JUNIOR' } },
    ],
    ['an archived project', { project: { name: 'Proj', archivedAt: new Date() } }],
    ['a project read without its archive flag', { project: { name: 'Proj' } }],
    ['no project', { project: null }],
    ['a non-salary row', { type: 'PAYOUT' }],
  ])('keeps the receiver masked for %s', (_label, over) => {
    const dto = mapTxForManager(makeTx({ ...payable, ...over } as never), MANAGER)
    expect(dto.receiverName).toBeNull()
  })

  it('never shows the name to a non-MANAGER viewer through this projection', () => {
    const dto = mapTxForManager(makeTx(payable as never), viewer('SENIOR', 'manager-1'))
    expect(dto.receiverName).toBeNull()
  })

  // QA-MED-2: a hand-added salary row has no project, and the pay path accepts it for him.
  it('shows the name on a manual salary row with no project', () => {
    const manual = { ...payable, projectId: null, project: null }
    expect(mapTxForManager(makeTx(manual as never), MANAGER).receiverName).toBe('Junior Name')
  })

  // SO-4 (Master A1): the paid history of his own juniors keeps the name.
  it('shows the name on his PAID salary row', () => {
    const paid = { ...payable, status: 'PAID' }
    expect(mapTxForManager(makeTx(paid as never), MANAGER).receiverName).toBe('Junior Name')
  })

  // Owner 2026-12-20: the PENDING salary of any JUNIOR or HR is his to pay, whatever its snapshot.
  const person = (role: string) => ({ displayName: 'Employee Name', role, archivedAt: null })

  it.each([
    ['a junior with no snapshot', { managerId: null, receiver: person('JUNIOR') }],
    ['a junior of another manager', { managerId: 'manager-2', receiver: person('JUNIOR') }],
    ['an HR', { managerId: null, receiver: person('HR') }],
  ])('shows the name on the PENDING salary of %s', (_label, over) => {
    const row = { ...payable, status: 'PENDING', ...over }
    expect(mapTxForManager(makeTx(row as never), MANAGER).receiverName).toBe('Employee Name')
  })

  it('keeps the name on a salary without his snapshot that he paid himself', () => {
    const row = { ...payable, managerId: 'manager-2', status: 'PAID', paidByHim: true }
    expect(mapTxForManager(makeTx(row as never), MANAGER).receiverName).toBe('Junior Name')
  })

  it.each([
    ['a PAID salary he did not pay', { status: 'PAID' }],
    ['a SENIOR’s PENDING salary', { status: 'PENDING', receiver: person('SENIOR') }],
    ['a DROP’s PENDING salary', { status: 'PENDING', receiver: person('DROP') }],
  ])('keeps the name masked without his snapshot on %s', (_label, over) => {
    const row = { ...payable, managerId: 'manager-2', ...over }
    const dto = mapTxForManager(makeTx(row as never), MANAGER)
    expect(dto.receiverName).toBeNull()
    expect(dto.notes).toBeNull()
    expect(dto.receiptDocumentId).toBeNull()
  })

  // Another manager's project is not named on the salary he may pay; his legacy history keeps it.
  it.each([
    ['another manager’s project', { managerId: 'manager-2', owner: 'manager-2' }, null],
    ['a project with no manager', { managerId: null, owner: null }, null],
    ['a project read without its manager', { managerId: null, owner: undefined }, null],
    ['a project he manages', { managerId: null, owner: 'manager-1' }, 'Proj'],
    ['a row with his snapshot', { managerId: 'manager-1', owner: 'manager-2' }, 'Proj'],
    [
      'a legacy row',
      { managerId: 'manager-2', owner: 'manager-2', periodMonth: '2026-11' },
      'Proj',
    ],
    ['a payout', { managerId: 'manager-2', owner: 'manager-2', type: 'PAYOUT' }, 'Proj'],
  ])('project of %s', (_label, { owner, ...over }, shown) => {
    const row = {
      ...payable,
      status: 'PENDING',
      ...over,
      project: { name: 'Proj', archivedAt: null, managerId: owner },
    }
    const dto = mapTxForManager(makeTx(row as never), MANAGER)
    expect(dto.projectName).toBe(shown)
    expect(dto.projectId).toBe(shown === null ? null : 'p-1')
  })
})

// Fix round 5 (SO-1, Master A1): a MANAGER gets the receipt pair only where he bound the receipt
// himself (`isManagerOwnReceipt`), and `createdBy` only where it is his own id.
describe('mapTxForManager — receipt fields and author (fix round 5)', () => {
  const ME = 'manager-1'
  const MANAGER = viewer('MANAGER', ME)
  const live = { deletedAt: null, project: { name: 'Proj', archivedAt: null } }
  const authored = { ...live, type: 'ADMIN_TRANSFER', createdBy: ME, senderId: ME }
  const salary = {
    ...live,
    type: 'SALARY',
    managerId: ME,
    periodMonth: '2026-12',
    createdBy: 'admin-1',
    receiver: { displayName: 'Junior Name', role: 'JUNIOR' },
  }
  const myFile = { receiptDocument: { uploadedBy: ME }, receiptAttachActorId: ME }
  const linkOnly = { receiptDocumentId: null, receiptDocument: null }

  it.each([
    ['a row he authored, his file', { ...authored, ...myFile }],
    ['his salary row he paid, his file', { ...salary, status: 'PAID', senderId: ME, ...myFile }],
  ])('carries the receipt on %s', (_label, row) => {
    const dto = mapTxForManager(makeTx(row as never), MANAGER)
    expect(dto.receiptDocumentId).toBe('doc-1')
    expect(dto.receiptExternalUrl).toBe('https://x.test/r')
  })

  it.each([
    [
      'a row he authored, no journaled writer',
      { ...authored, ...linkOnly, receiptAttachActorId: null },
    ],
    ['a row he authored, his own attach', { ...authored, ...linkOnly, receiptAttachActorId: ME }],
    [
      'his salary he paid',
      { ...salary, status: 'PAID', senderId: ME, ...linkOnly, receiptAttachActorId: ME },
    ],
  ])('carries the link on %s', (_label, row) => {
    const dto = mapTxForManager(makeTx(row as never), MANAGER)
    expect(dto.receiptExternalUrl).toBe('https://x.test/r')
  })

  it.each([
    [
      'an ADMIN’s file on a row he authored',
      { ...authored, receiptDocument: { uploadedBy: 'admin-1' } },
    ],
    ['a file whose uploader was not loaded', { ...authored, receiptDocument: undefined }],
    [
      'a link an ADMIN replaced on his row',
      { ...authored, ...linkOnly, receiptAttachActorId: 'admin-1' },
    ],
    ['a link whose writer was removed', { ...authored, ...linkOnly, receiptAttachActorId: '' }],
    ['a company link on his salary', { ...salary, status: 'PAID', senderId: null, ...linkOnly }],
    [
      'an ADMIN-paid link on his salary',
      { ...salary, status: 'PAID', senderId: 'admin-1', ...linkOnly },
    ],
  ])('blanks the receipt on %s', (_label, row) => {
    const dto = mapTxForManager(makeTx(row as never), MANAGER)
    expect(dto.receiptDocumentId).toBeNull()
    expect(dto.receiptExternalUrl).toBeNull()
  })

  it('carries his own id as the author only where he is the author', () => {
    expect(mapTxForManager(makeTx(authored as never), MANAGER).createdBy).toBe(ME)
    const paid = { ...salary, status: 'PAID', senderId: ME }
    expect(mapTxForManager(makeTx(paid as never), MANAGER).createdBy).toBeNull()
  })

  it.each([
    [
      'a party row an ADMIN booked to him',
      { ...authored, createdBy: 'admin-1', senderId: 'admin-1' },
    ],
    ['a deleted row he authored', { ...authored, deletedAt: new Date() }],
    ['his salary paid by an ADMIN', { ...salary, status: 'PAID', senderId: 'admin-1' }],
    ['his salary paid by the company', { ...salary, status: 'PAID', senderId: null }],
    ['another manager’s salary he paid', { ...salary, managerId: 'manager-2', senderId: ME }],
  ])('blanks the receipt and the author on %s', (_label, row) => {
    const dto = mapTxForManager(makeTx({ status: 'PAID', ...row } as never), MANAGER)
    expect(dto.receiptDocumentId).toBeNull()
    expect(dto.receiptExternalUrl).toBeNull()
    expect(dto.createdBy).toBeNull()
  })

  it('gives a non-MANAGER viewer neither, even on a row he authored', () => {
    const dto = mapTxForManager(makeTx({ ...authored, ...myFile } as never), viewer('SENIOR', ME))
    expect(dto.receiptDocumentId).toBeNull()
    expect(dto.createdBy).toBeNull()
  })
})

// Fix round 5 (QA-LOW-5, Master A1): his own handover names himself and the ADMIN he picked.
describe('mapTxForManager — his own handover (QA-LOW-5)', () => {
  const ME = 'manager-1'
  const handover = {
    type: 'ADMIN_TRANSFER',
    createdBy: ME,
    senderId: ME,
    sender: { displayName: 'Me Manager', role: 'MANAGER' },
    ...adminReceiver,
  }

  it('shows the sender and the ADMIN receiver names, ids and labels masked', () => {
    const dto = mapTxForManager(makeTx(handover as never), viewer('MANAGER', ME))
    expect(dto.senderName).toBe('Me Manager')
    expect(dto.receiverName).toBe('Max Admin')
    expect(dto.senderId).toBeNull()
    expect(dto.receiverId).toBeNull()
    expect(dto.senderLabel).toBeNull()
    expect(dto.receiverLabel).toBeNull()
  })

  it.each([
    ['a handover another user sent', { senderId: 'manager-2' }],
    ['a non-transfer row he sent', { type: 'PAYOUT' }],
  ])('keeps both names masked on %s', (_label, over) => {
    const dto = mapTxForManager(makeTx({ ...handover, ...over } as never), viewer('MANAGER', ME))
    expect(dto.senderName).toBeNull()
    expect(dto.receiverName).toBeNull()
  })

  it('names nobody when a party user is gone (null relations), without throwing', () => {
    const tx = makeTx({ ...handover, sender: null, receiver: null } as never)
    const dto = mapTxForManager(tx, viewer('MANAGER', ME))
    expect(dto.senderName).toBeNull()
    expect(dto.receiverName).toBeNull()
  })

  it('shows nothing to a non-MANAGER viewer through this projection', () => {
    const dto = mapTxForManager(makeTx(handover as never), viewer('SENIOR', ME))
    expect(dto.senderName).toBeNull()
    expect(dto.receiverName).toBeNull()
  })
})

// Fix round 6 (SO-2 = CR-L-1 = QA-MED-6): the per-viewer attach flag is the attach path's own
// predicate over the row the DTO came from.
describe('mapTxForManager — canAttachReceipt (fix round 6)', () => {
  const ME = 'manager-1'
  const MANAGER = viewer('MANAGER', ME)
  const mine = {
    type: 'ADMIN_INCOME',
    status: 'PENDING',
    createdBy: ME,
    deletedAt: null,
    project: { name: 'Proj', archivedAt: null },
  }
  const none = { receiptDocumentId: null, receiptExternalUrl: null, receiptDocument: null }
  const link = { receiptDocumentId: null, receiptDocument: null, receiptAttachActorId: ME }

  it.each([
    ['his row with no receipt', { ...mine, ...none }, true],
    ['his unpaid row with his own link', { ...mine, ...link }, true],
    ['his unpaid row with his own file', { ...mine, receiptDocument: { uploadedBy: ME } }, true],
    [
      'his unpaid row with an ADMIN’s file',
      { ...mine, receiptDocument: { uploadedBy: 'admin-1' } },
      false,
    ],
    ['his PAID row with his own link', { ...mine, ...link, status: 'PAID' }, false],
    ['a row by another author', { ...mine, ...none, createdBy: 'admin-1' }, false],
    ['his deleted row', { ...mine, ...none, deletedAt: new Date() }, false],
  ])('is %s → %s, as `isManagerReceiptBindable(…, attach)` answers', (_l, over, expected) => {
    const tx = makeTx(over as never)
    const dto = mapTxForManager(tx, MANAGER)
    expect(dto.canAttachReceipt).toBe(expected)
    const facts = {
      ...tx,
      projectArchivedAt: tx.project?.archivedAt,
      receiverArchivedAt: tx.receiver?.archivedAt,
      receiptUploadedBy: tx.receiptDocument?.uploadedBy ?? null,
      receiptAttachActorId: tx.receiptAttachActorId,
    }
    expect(dto.canAttachReceipt).toBe(isManagerReceiptBindable(facts, ME, 'attach'))
  })

  it('is false for any other viewer handed this projection', () => {
    const dto = mapTxForManager(makeTx({ ...mine, ...none } as never), viewer('SENIOR', ME))
    expect(dto.canAttachReceipt).toBe(false)
  })

  it('is absent from the full DTO of every other role', () => {
    expect(mapTx(makeTx({ ...mine, ...none } as never), viewer('ADMIN'))).not.toHaveProperty(
      'canAttachReceipt',
    )
  })
})

// Fix round 6 (QA-LOW-7): an expense he authored and paid names him and keeps its category.
describe('mapTxForManager — his own expense (fix round 6)', () => {
  const ME = 'manager-1'
  const MANAGER = viewer('MANAGER', ME)
  const expense = {
    type: 'EXPENSE',
    createdBy: ME,
    senderId: ME,
    deletedAt: null,
    sender: { displayName: 'Manager Name', role: 'MANAGER' },
    receiverId: null,
    receiverLabel: 'Office rent',
    receiver: null,
  }

  it('shows him as the creator and the category', () => {
    const dto = mapTxForManager(makeTx(expense as never), MANAGER)
    expect(dto.senderId).toBe(ME)
    expect(dto.senderName).toBe('Manager Name')
    expect(dto.receiverLabel).toBe('Office rent')
    expect(dto.receiverName).toBeNull()
  })

  it.each([
    ['an expense by another author', { createdBy: 'admin-1', senderId: 'admin-1' }],
    ['an expense he authored for another payer', { senderId: 'admin-1' }],
    ['an expense another author booked on him', { createdBy: 'admin-1' }],
    ['his deleted expense', { deletedAt: new Date() }],
    ['a non-expense row he authored and sent', { type: 'ADMIN_TRANSFER_OUT' }],
  ])('keeps %s masked', (_l, over) => {
    const dto = mapTxForManager(makeTx({ ...expense, ...over } as never), MANAGER)
    expect(dto.senderId).toBeNull()
    expect(dto.receiverLabel).toBeNull()
  })

  it('names the company on an expense without a sender', () => {
    const row = { ...expense, senderId: null, sender: null, fundingSource: 'COMPANY_ACCOUNT' }
    expect(mapTxForManager(makeTx(row as never), MANAGER).senderLabel).toBe('CheekyCheeseIT')
  })

  it('never names him to another viewer through this projection', () => {
    const dto = mapTxForManager(makeTx(expense as never), viewer('SENIOR', ME))
    expect(dto.senderName).toBeNull()
    expect(dto.receiverLabel).toBeNull()
  })
})

// Fix round 7 (owner decision 2026-12-08; SO-1, SO-2): his pay or settle keeps a receipt he did not
// bind. The flag is the policy predicate over the row the DTO came from; the receipt stays masked.
describe('mapTxForManager — payKeepsReceipt (fix round 7)', () => {
  const ME = 'manager-1'
  const MANAGER = viewer('MANAGER', ME)
  const salary = {
    type: 'SALARY',
    status: 'PENDING',
    managerId: ME,
    periodMonth: '2026-12',
    createdBy: 'admin-1',
    senderId: null,
    deletedAt: null,
    receiverId: 'jr-1',
    receiver: { displayName: 'Junior', role: 'JUNIOR', archivedAt: null },
    projectId: 'p-1',
    project: { name: 'Proj', archivedAt: null },
    receiptDocumentId: null,
    receiptExternalUrl: null,
    receiptDocument: null,
    receiptAttachActorId: null,
  }
  const adminFile = { receiptDocumentId: 'd-1', receiptDocument: { uploadedBy: 'admin-1' } }
  const iou = { ...salary, type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' }

  it.each([
    ['his PENDING salary with an ADMIN’s file', { ...salary, ...adminFile }, true],
    ['his pending IOU with an ADMIN’s file', { ...iou, ...adminFile }, true],
    ['his PENDING salary with no receipt', salary, false],
    [
      'his PENDING salary with his own file',
      { ...salary, ...adminFile, receiptDocument: { uploadedBy: ME } },
      false,
    ],
    // Owner 2026-12-20: he may pay it, so the receipt an ADMIN left there stays too.
    ['another manager’s junior', { ...salary, ...adminFile, managerId: 'manager-2' }, true],
    [
      'another manager’s SENIOR',
      {
        ...salary,
        ...adminFile,
        managerId: 'manager-2',
        receiver: { ...salary.receiver, role: 'SENIOR' },
      },
      false,
    ],
  ])('is %s → %s, as `isManagerPayKeepingReceipt` answers', (_l, over, expected) => {
    const tx = makeTx(over as never)
    const dto = mapTxForManager(tx, MANAGER)
    expect(dto.payKeepsReceipt).toBe(expected)
    const facts = {
      ...tx,
      projectArchivedAt: tx.project?.archivedAt,
      receiverArchivedAt: tx.receiver?.archivedAt,
      receiverRole: tx.receiver?.role,
      receiptUploadedBy: tx.receiptDocument?.uploadedBy ?? null,
      receiptAttachActorId: tx.receiptAttachActorId,
    }
    expect(dto.payKeepsReceipt).toBe(isManagerPayKeepingReceipt(facts, ME))
  })

  it('names no receipt field: the foreign receipt itself stays masked (D-RECEIPT)', () => {
    const dto = mapTxForManager(makeTx({ ...salary, ...adminFile } as never), MANAGER)
    expect(dto.payKeepsReceipt).toBe(true)
    expect(dto.receiptDocumentId).toBeNull()
    expect(dto.receiptExternalUrl).toBeNull()
  })

  it('is false for any other viewer handed this projection', () => {
    const dto = mapTxForManager(makeTx({ ...salary, ...adminFile } as never), viewer('SENIOR', ME))
    expect(dto.payKeepsReceipt).toBe(false)
  })

  it('is absent from the full DTO of every other role', () => {
    expect(mapTx(makeTx({ ...salary, ...adminFile } as never), viewer('ADMIN'))).not.toHaveProperty(
      'payKeepsReceipt',
    )
  })
})

// #1721: the settle of a senior's or a drop's pending payout, the same way as `canConfirmPayout` below.
describe('canSettlePendingPayout (#1721)', () => {
  const ME = 'manager-1'
  const MANAGER = viewer('MANAGER', ME)
  const iou = (id: string, over: object = {}) =>
    makeTx({
      id,
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      managerId: ME,
      periodMonth: '2026-12',
      projectId: 'p-live',
      ...over,
    } as never)
  const connWith = (live: string[]) => {
    const select = vi.fn(() => ({
      from: () => ({ where: async () => live.map((id) => ({ id })) }),
    }))
    return { conn: { select } as never, select }
  }

  it.each([
    ['loaded true', true, true],
    ['loaded false', false, false],
    ['never loaded', undefined, false],
  ])('%s → %s for a MANAGER', (_l, loaded, expected) => {
    const dto = mapTxForManager(iou('a', { canSettlePendingPayout: loaded }), MANAGER)
    expect(dto.canSettlePendingPayout).toBe(expected)
  })

  it('is false for another viewer of the projection', () => {
    const dto = mapTxForManager(iou('a', { canSettlePendingPayout: true }), viewer('SENIOR', ME))
    expect(dto.canSettlePendingPayout).toBe(false)
  })

  it('is absent from the full DTO of every other role', () => {
    const dto = mapTx(iou('a', { canSettlePendingPayout: true }), viewer('ADMIN'))
    expect(dto).not.toHaveProperty('canSettlePendingPayout')
  })

  it('answers every row of a read from one query, apart from the confirmation', async () => {
    const { conn, select } = connWith(['p-live'])
    const rows = [
      iou('a'),
      iou('b', { projectId: 'p-archived' }),
      iou('c', { type: 'DROP_PENDING_PAYOUT' }),
      iou('d', { status: 'PAID' }),
    ]
    const dtos = await mapTxsForManagerRead(conn, rows, MANAGER, false)
    expect(dtos.map((dto) => [dto.id, dto.canSettlePendingPayout, dto.canConfirmPayout])).toEqual([
      ['a', true, false],
      ['b', false, false],
      ['c', true, false],
      ['d', false, false],
    ])
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('a former partner: his history row offers nothing, his own IOU keeps the answer', async () => {
    const { conn } = connWith(['p-live'])
    const rows = [iou('old', { periodMonth: '2026-11', managerId: null }), iou('new')]
    const dtos = await mapTxsForManagerRead(conn, rows, MANAGER, true)
    expect(dtos.map((dto) => dto.canSettlePendingPayout)).toEqual([false, true])
  })
})

// QA-LOW-5 (#1721): "confirm payment" is offered only where the confirmation would accept it. The
// reads load the answer (`mapTxsForManagerRead`); the mapper only passes it on.
describe('canConfirmPayout (#1721)', () => {
  const ME = 'manager-1'
  const MANAGER = viewer('MANAGER', ME)
  const payout = (id: string, over: object = {}) =>
    makeTx({
      id,
      type: 'PAYOUT',
      status: 'PENDING_PAYMENT',
      managerId: ME,
      periodMonth: '2026-12',
      payoutRequestId: `req-${id}`,
      ...over,
    } as never)
  const connWith = (archived: unknown[]) => {
    const chain = { from: () => chain, innerJoin: () => chain, where: async () => archived }
    const select = vi.fn(() => chain)
    return { conn: { select } as never, select }
  }

  it.each([
    ['loaded true', true, true],
    ['loaded false', false, false],
    ['never loaded', undefined, false],
  ])('%s → %s for a MANAGER', (_l, loaded, expected) => {
    const dto = mapTxForManager(payout('a', { canConfirmPayout: loaded }), MANAGER)
    expect(dto.canConfirmPayout).toBe(expected)
  })

  it('is false for another viewer of the projection', () => {
    const dto = mapTxForManager(payout('a', { canConfirmPayout: true }), viewer('SENIOR', ME))
    expect(dto.canConfirmPayout).toBe(false)
  })

  it('is absent from the full DTO of every other role', () => {
    const dto = mapTx(payout('a', { canConfirmPayout: true }), viewer('ADMIN'))
    expect(dto).not.toHaveProperty('canConfirmPayout')
  })

  it('answers every row of a read from one query', async () => {
    const { conn, select } = connWith([{ id: 'income-1', payoutRequestId: 'req-b' }])
    const rows = [
      payout('a'),
      payout('b'),
      payout('c', { managerId: 'manager-2' }),
      payout('d', { status: 'PAID' }),
    ]
    const dtos = await mapTxsForManagerRead(conn, rows, MANAGER, false)
    expect(dtos.map((dto) => [dto.id, dto.canConfirmPayout])).toEqual([
      ['a', true],
      ['b', false],
      ['c', false],
      ['d', false],
    ])
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('a former partner: his history row offers nothing, his own payout keeps the answer', async () => {
    const { conn } = connWith([])
    const rows = [payout('old', { periodMonth: '2026-11', managerId: null }), payout('new')]
    const dtos = await mapTxsForManagerRead(conn, rows, MANAGER, true)
    expect(dtos.map((dto) => dto.canConfirmPayout)).toEqual([false, true])
    // The history row is the unmasked projection, the new one the masked one.
    expect(dtos.map((dto) => dto.senderName)).toEqual(['Emp Name', null])
  })
})

// Former partner history (design 2026-12-12 §5.1): both parties are named from the row itself.
describe('mapTxForFormerPartnerHistory — party names', () => {
  const legacy = { periodMonth: '2026-11' }

  it('names both parties, unmasked', () => {
    const dto = mapTxForFormerPartnerHistory(makeTx(legacy as never), viewer('MANAGER'))
    expect(dto.senderName).toBe('Emp Name')
    expect(dto.receiverName).toBe('Emp2 Name')
  })

  it('names nobody when a party user is gone (null relations), without throwing', () => {
    const tx = makeTx({ ...legacy, sender: null, receiver: null } as never)
    const dto = mapTxForFormerPartnerHistory(tx, viewer('MANAGER'))
    expect(dto.senderName).toBeNull()
    expect(dto.receiverName).toBeNull()
  })
})
