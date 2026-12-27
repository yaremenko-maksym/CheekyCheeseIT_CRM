/**
 * PR 7b fix round 5 (SO-7 = SPEC-L-6): the MANAGER-mapped DTOs the web component tests render come
 * from the real mapper. This spec maps each row through `mapTxForManager` and asserts the result
 * against the JSON fixture the web tests import, so a mapper change that the web tests would not
 * see fails here. `UPDATE_MANAGER_DTO_FIXTURE=1` rewrites the fixture from the mapper.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { transactionSchema, type SessionUser } from '@crm/shared'
import { mapTxForManager, type TxWithRelations } from './transaction-mapper.util'

function repoRoot(): string {
  let dir = __dirname
  while (!existsSync(join(dir, 'pnpm-workspace.yaml'))) {
    const parent = dirname(dir)
    if (parent === dir) throw new Error('pnpm-workspace.yaml not found above the spec')
    dir = parent
  }
  return dir
}

const FIXTURE = join(
  repoRoot(),
  'apps/web/app/routes/_authenticated/finance/components/__tests__/__fixtures__/manager-mapped-dtos.json',
)

const ME = '00000000-0000-4000-8000-0000000000bb'
const OTHER_MANAGER = '00000000-0000-4000-8000-0000000000cc'
const MANAGER = { id: ME, role: 'MANAGER' } as SessionUser
const D = new Date('2026-12-01T00:00:00.000Z')

function row(over: Record<string, unknown>): TxWithRelations {
  return {
    id: '00000000-0000-4000-8000-000000000000',
    type: 'SALARY',
    status: 'PENDING',
    amount: '500.00',
    currency: 'USD',
    originalAmount: null,
    originalCurrency: null,
    exchangeRate: null,
    settledAmount: null,
    settledCurrency: null,
    senderId: null,
    senderLabel: null,
    receiverId: 'staff-id',
    receiverLabel: 'Staff',
    fundingSource: null,
    projectId: '00000000-0000-4000-8000-0000000000aa',
    payoutRequestId: null,
    dropCascadeOrigin: false,
    seniorSharePercent: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    txFromAddress: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: '2026-12',
    txDate: D,
    recipientId: null,
    createdBy: 'admin-id',
    createdAt: D,
    updatedAt: D,
    deletedAt: null,
    deletedBy: null,
    deletionReason: null,
    managerId: ME,
    periodMonth: '2026-12',
    sender: null,
    receiver: { displayName: 'Staff Name', role: 'HR', archivedAt: null },
    project: { name: 'Project', archivedAt: null },
    payoutRequest: null,
    receiptDocument: null,
    receiptAttachActorId: null,
    ...over,
  } as unknown as TxWithRelations
}

const HANDOVER = {
  type: 'ADMIN_TRANSFER',
  status: 'PENDING_CASH_CONFIRM',
  managerId: null,
  projectId: null,
  project: null,
  createdBy: ME,
  senderId: ME,
  sender: { displayName: 'Manager Name', role: 'MANAGER' },
  receiverId: 'admin-id',
  receiver: { displayName: 'Admin Name', role: 'ADMIN' },
}

const EXPENSE = {
  type: 'EXPENSE',
  status: 'PAID',
  managerId: null,
  projectId: null,
  project: null,
  receiverId: null,
  receiverLabel: 'Office rent',
  receiver: null,
}

const IOU = { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT', salaryMonth: null }
const PAYOUT = {
  type: 'PAYOUT',
  status: 'PENDING_PAYMENT',
  salaryMonth: null,
  payoutRequestId: '00000000-0000-4000-8000-0000000000d5',
}

/** The rows the web tests render, by name. */
const ROWS = {
  // D-PAY-SCOPE: an HR receiver on his live-project salary — payable, named.
  payableSalary: row({ id: '00000000-0000-4000-8000-000000000001' }),
  // QA-MED-2: a hand-added salary with no project — payable, named.
  manualSalary: row({
    id: '00000000-0000-4000-8000-000000000002',
    projectId: null,
    project: null,
    receiver: { displayName: 'Manual Junior', role: 'JUNIOR', archivedAt: null },
  }),
  // The pay path refuses an archived project: masked.
  archivedProjectSalary: row({
    id: '00000000-0000-4000-8000-000000000003',
    project: { name: 'Project', archivedAt: D },
  }),
  // D-PAY-SCOPE: his own salary is never his to pay: masked.
  ownSalary: row({
    id: '00000000-0000-4000-8000-000000000004',
    receiverId: ME,
    receiver: { displayName: 'Manager Name', role: 'MANAGER' },
  }),
  // QA-LOW-5: his own handover to an ADMIN names both sides.
  ownHandover: row({
    id: '00000000-0000-4000-8000-000000000005',
    type: 'ADMIN_TRANSFER',
    status: 'PAID',
    managerId: null,
    projectId: null,
    project: null,
    createdBy: ME,
    senderId: ME,
    sender: { displayName: 'Manager Name', role: 'MANAGER' },
    receiverId: 'admin-id',
    receiver: { displayName: 'Admin Name', role: 'ADMIN' },
  }),
  // SO-1: an ADMIN's file on a row he authored stays hidden.
  authoredAdminFile: row({
    id: '00000000-0000-4000-8000-000000000006',
    type: 'ADMIN_INCOME',
    status: 'PAID',
    createdBy: ME,
    receiptDocumentId: '00000000-0000-4000-8000-0000000000d1',
    receiptDocument: { uploadedBy: 'admin-id' },
  }),
  // SO-1: his own file on a row he authored is shown.
  authoredOwnFile: row({
    id: '00000000-0000-4000-8000-000000000007',
    type: 'ADMIN_INCOME',
    status: 'PAID',
    createdBy: ME,
    receiptDocumentId: '00000000-0000-4000-8000-0000000000d2',
    receiptDocument: { uploadedBy: ME },
  }),
  // Fix round 6 (SPEC-L-9): the receipt cases the row and detail tests render.
  // His authored handover with his own link: receipt shown, attach (replace) offered.
  authoredHandoverOwnLink: row({
    ...HANDOVER,
    id: '00000000-0000-4000-8000-000000000008',
    receiptExternalUrl: 'https://x.test/receipt.pdf',
    receiptAttachActorId: ME,
  }),
  // His authored handover with no receipt yet: attach offered.
  authoredHandoverNoReceipt: row({ ...HANDOVER, id: '00000000-0000-4000-8000-000000000009' }),
  // His salary he paid (an ADMIN authored it): receipt shown, no attach.
  paidSalaryOwnLink: row({
    id: '00000000-0000-4000-8000-000000000010',
    status: 'PAID',
    senderId: ME,
    receiptExternalUrl: 'https://x.test/receipt.pdf',
    receiptAttachActorId: ME,
  }),
  // A handover an ADMIN booked with him as the receiver (party-only): neither.
  foreignHandover: row({
    ...HANDOVER,
    id: '00000000-0000-4000-8000-000000000011',
    status: 'PAID',
    createdBy: 'admin-id',
    senderId: 'admin-id',
    sender: { displayName: 'Admin Name', role: 'ADMIN' },
    receiverId: ME,
    receiver: { displayName: 'Manager Name', role: 'MANAGER' },
  }),
  // Fix round 6 (SO-2, QA-MED-6): his unpaid row with an ADMIN's file: the file is hidden, and so
  // is the attach control (the server refuses that replace).
  authoredPendingAdminFile: row({
    id: '00000000-0000-4000-8000-000000000012',
    type: 'ADMIN_INCOME',
    createdBy: ME,
    receiptDocumentId: '00000000-0000-4000-8000-0000000000d3',
    receiptDocument: { uploadedBy: 'admin-id' },
  }),
  // Fix round 6 (SO-3): an archived receiver: no name, no Pay button.
  archivedReceiverSalary: row({
    id: '00000000-0000-4000-8000-000000000013',
    receiver: { displayName: 'Archived Staff', role: 'HR', archivedAt: D },
  }),
  // Fix round 6 (QA-LOW-7): his own expense names him and keeps the category.
  ownExpense: row({
    ...EXPENSE,
    id: '00000000-0000-4000-8000-000000000014',
    createdBy: ME,
    senderId: ME,
    sender: { displayName: 'Manager Name', role: 'MANAGER' },
  }),
  // An expense an ADMIN booked and paid: the company is its sender, the rest is masked.
  foreignExpense: row({
    ...EXPENSE,
    id: '00000000-0000-4000-8000-000000000015',
    createdBy: 'admin-id',
    senderId: 'admin-id',
    sender: { displayName: 'Admin Name', role: 'ADMIN' },
  }),
  // Fix round 7 (owner decision 2026-12-08): his PENDING salary with an ADMIN's file: his pay keeps
  // it, so the dialog asks for no receipt; the file itself stays hidden.
  payableSalaryAdminFile: row({
    id: '00000000-0000-4000-8000-000000000016',
    receiptDocumentId: '00000000-0000-4000-8000-0000000000d4',
    receiptDocument: { uploadedBy: 'admin-id' },
  }),
  // Owner 2026-12-20: any active JUNIOR or HR. Another manager's junior: payable, named, the
  // project (not his) hidden.
  otherManagerJuniorSalary: row({
    id: '00000000-0000-4000-8000-000000000017',
    managerId: OTHER_MANAGER,
    receiver: { displayName: 'Other Junior', role: 'JUNIOR', archivedAt: null },
  }),
  // A junior with no project and no manager: payable, named.
  unassignedJuniorSalary: row({
    id: '00000000-0000-4000-8000-000000000018',
    managerId: null,
    projectId: null,
    project: null,
    receiver: { displayName: 'Unassigned Junior', role: 'JUNIOR', archivedAt: null },
  }),
  // A SENIOR without his snapshot is no employee of this rule: masked.
  otherManagerSeniorSalary: row({
    id: '00000000-0000-4000-8000-000000000019',
    managerId: OTHER_MANAGER,
    receiver: { displayName: 'Other Senior', role: 'SENIOR', archivedAt: null },
  }),
  // Paid by somebody else: nothing left to pay, so masked.
  otherManagerPaidSalary: row({
    id: '00000000-0000-4000-8000-000000000020',
    status: 'PAID',
    managerId: OTHER_MANAGER,
    senderId: 'admin-id',
    sender: { displayName: 'Admin Name', role: 'ADMIN' },
    receiver: { displayName: 'Other Junior', role: 'JUNIOR', archivedAt: null },
  }),
  // QA-LOW-5 (#1721): the reads load the answer beside the row, here it is given.
  confirmablePayout: row({
    id: '00000000-0000-4000-8000-000000000021',
    ...PAYOUT,
    canConfirmPayout: true,
  }),
  // An archived project in the batch: the confirmation answers him 403.
  archivedPayout: row({
    id: '00000000-0000-4000-8000-000000000022',
    ...PAYOUT,
    canConfirmPayout: false,
  }),
  // #1721: the same two answers for the settle of a pending payout.
  settleableIou: row({
    id: '00000000-0000-4000-8000-000000000023',
    ...IOU,
    canSettlePendingPayout: true,
  }),
  archivedIou: row({
    id: '00000000-0000-4000-8000-000000000024',
    ...IOU,
    canSettlePendingPayout: false,
  }),
}

describe('the manager-mapped DTO fixture (SO-7)', () => {
  const mapped = JSON.parse(
    JSON.stringify(
      Object.fromEntries(Object.entries(ROWS).map(([k, tx]) => [k, mapTxForManager(tx, MANAGER)])),
    ),
  ) as Record<string, unknown>

  if (process.env.UPDATE_MANAGER_DTO_FIXTURE === '1') {
    writeFileSync(FIXTURE, `${JSON.stringify(mapped, null, 2)}\n`)
  }

  it('matches what `mapTxForManager` produces today', () => {
    expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(mapped)
  })

  it('gives the web DTOs its own schema accepts', () => {
    for (const dto of Object.values(mapped))
      expect(() => transactionSchema.parse(dto)).not.toThrow()
  })

  it('carries the cases the web tests rely on', () => {
    const f = mapped as Record<string, Record<string, unknown>>
    expect(f.payableSalary?.receiverName).toBe('Staff Name')
    expect(f.manualSalary?.receiverName).toBe('Manual Junior')
    expect(f.archivedProjectSalary?.receiverName).toBeNull()
    expect(f.ownSalary?.receiverName).toBeNull()
    expect(f.ownHandover?.senderName).toBe('Manager Name')
    expect(f.ownHandover?.receiverName).toBe('Admin Name')
    expect(f.authoredAdminFile?.receiptDocumentId).toBeNull()
    expect(f.authoredOwnFile?.receiptDocumentId).toBe('00000000-0000-4000-8000-0000000000d2')
    expect(f.authoredHandoverOwnLink?.receiptExternalUrl).toBe('https://x.test/receipt.pdf')
    expect(f.authoredHandoverOwnLink?.canAttachReceipt).toBe(true)
    expect(f.authoredHandoverNoReceipt?.canAttachReceipt).toBe(true)
    expect(f.paidSalaryOwnLink?.receiptExternalUrl).toBe('https://x.test/receipt.pdf')
    expect(f.paidSalaryOwnLink?.canAttachReceipt).toBe(false)
    expect(f.foreignHandover?.senderName).toBeNull()
    expect(f.foreignHandover?.createdBy).toBeNull()
    expect(f.authoredPendingAdminFile?.receiptDocumentId).toBeNull()
    expect(f.authoredPendingAdminFile?.createdBy).toBe(ME)
    expect(f.authoredPendingAdminFile?.canAttachReceipt).toBe(false)
    expect(f.archivedReceiverSalary?.receiverName).toBeNull()
    expect(f.ownExpense?.senderName).toBe('Manager Name')
    expect(f.ownExpense?.receiverLabel).toBe('Office rent')
    expect(f.foreignExpense?.senderName).toBeNull()
    expect(f.foreignExpense?.senderId).toBeNull()
    expect(f.foreignExpense?.senderLabel).toBe('CheekyCheeseIT')
    expect(f.ownExpense?.senderLabel).toBeNull()
    expect(f.otherManagerPaidSalary?.senderLabel).toBeNull()
    expect(f.foreignExpense?.receiverLabel).toBeNull()
    expect(f.payableSalaryAdminFile?.payKeepsReceipt).toBe(true)
    expect(f.payableSalaryAdminFile?.receiptDocumentId).toBeNull()
    expect(f.payableSalary?.payKeepsReceipt).toBe(false)
    expect(f.otherManagerJuniorSalary?.receiverName).toBe('Other Junior')
    expect(f.otherManagerJuniorSalary?.projectId).toBeNull()
    expect(f.otherManagerJuniorSalary?.projectName).toBeNull()
    expect(f.unassignedJuniorSalary?.receiverName).toBe('Unassigned Junior')
    expect(f.otherManagerSeniorSalary?.receiverName).toBeNull()
    expect(f.otherManagerPaidSalary?.receiverName).toBeNull()
    expect(f.otherManagerPaidSalary?.senderName).toBeNull()
  })
})
