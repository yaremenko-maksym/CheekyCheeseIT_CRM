/**
 * Manager-role plan PR 7b (AC 8) at the PendingSettlementService seam: a MANAGER passes the
 * settle role gate (other non-ADMIN roles do not), and his IOU flip also matches his snapshot so
 * a racing re-snapshot loses him the row. The snapshot scope itself is
 * `manager-cash-write.policy.unit.spec.ts`; the real-DB proof is
 * `manager-cash-settle.rbac.integration.spec.ts`. This file is what the mutation gate sees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForbiddenException, Logger } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { pendingObligations, transactions } from '../database/schema'
import { PendingSettlementService } from './pending-settlement.service'

const scope = vi.hoisted(() => ({ iou: vi.fn(async () => undefined), noDecision: false }))
vi.mock('./manager-cash-write.policy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./manager-cash-write.policy')>()
  return {
    ...actual,
    assertManagerIouScope: scope.iou,
    managerPayKeepsReceipt: (...args: Parameters<typeof actual.managerPayKeepsReceipt>) =>
      scope.noDecision ? Promise.resolve(undefined) : actual.managerPayKeepsReceipt(...args),
  }
})
// Fix round 8 (SO7 SO-1): a MANAGER's response rows are read back through his finance-list
// projection; the real read is `transaction-read.util` (its own spec + the settle integration spec).
const readBack = vi.hoisted(() =>
  vi.fn(async (_db: unknown, id: string, viewer?: { role: string }) => ({
    id,
    maskedFor: viewer?.role,
  })),
)
vi.mock('./transaction-read.util', () => ({ loadTransactionForViewer: readBack }))

const NOW = new Date('2026-12-10T10:00:00.000Z')
const OB_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SRC_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const base = { displayName: 'U', email: 'u@x.com', avatarUrl: null, seniorSharePercent: 26 }
const ADMIN: SessionUser = { ...base, id: 'admin-1', role: 'ADMIN', locale: 'uk' }
const MANAGER: SessionUser = { ...base, id: 'manager-1', role: 'MANAGER', locale: 'uk' }
const SENIOR: SessionUser = { ...base, id: 'senior-1', role: 'SENIOR', locale: 'uk' }
const FORBIDDEN = { response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN' }, status: 403 }
const personal = (payer: SessionUser) => ({
  fundingSource: 'ADMIN_PERSONAL' as const,
  payerAdminId: payer.id,
  receiptExternalUrl:
    'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
})

// Fix round 7 (SO-2): the MANAGER's one read of the IOU source row (`loadManagerRowFacts`).
const NO_RECEIPT = {
  type: 'SENIOR_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  deletedAt: null,
  createdBy: ADMIN.id,
  senderId: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  receiptUploadedBy: null,
  receiptAttachActorId: null,
}

/**
 * `party`: the answers of the D-ASSERT party reads (`select({ allowed })`), in call order; the last
 * one repeats. `flipMisses`: the source flip matches zero rows (the claim-failure explainer runs).
 */
function build(
  payer: SessionUser,
  flipped: Record<string, unknown> = {},
  facts: Record<string, unknown> | null = NO_RECEIPT,
  opts: { party?: boolean[]; flipMisses?: boolean; txInsertFails?: boolean } = {},
) {
  const updates: Array<{ table: unknown; set: Record<string, unknown>; where: unknown }> = []
  const inserts: Array<Record<string, unknown>> = []
  // The PAY entries written inside the settle transaction (every MANAGER settle's, SO2-2).
  const txInserts: Array<Record<string, unknown>> = []
  const factsChain = {
    from: () => factsChain,
    leftJoin: () => factsChain,
    // `.limit()` for the facts read; awaited bare for the claim explainer's source re-read.
    where: () => {
      const rows = facts ? [facts] : []
      return Object.assign(Promise.resolve(rows), { limit: async () => rows })
    },
  }
  const partyAnswers = [...(opts.party ?? [true])]
  const partyReads: Array<{ allowed: unknown }> = []
  const partyChain = {
    from: () => partyChain,
    where: () => ({
      limit: async () => [
        { allowed: partyAnswers.length > 1 ? partyAnswers.shift() : partyAnswers[0] },
      ],
    }),
  }
  const payerLocks: string[] = []
  const select = vi.fn((cols?: Record<string, unknown>) => {
    if (cols && 'allowed' in cols) {
      partyReads.push(cols as { allowed: unknown })
      return partyChain
    }
    // `lockStoredReceipt`: the receipt the flip finds on the row.
    if (cols && 'receiptExternalUrl' in cols && !('status' in cols)) {
      return { from: () => ({ where: () => ({ for: async () => [facts] }) }) }
    }
    // `lockActiveAdminPayer`: the payer an ADMIN names, under lock.
    if (cols && 'role' in cols) {
      payerLocks.push(payer.id)
      return { from: () => ({ where: () => ({ for: async () => [{ ...payer }] }) }) }
    }
    return factsChain
  })
  const dbtx = {
    select,
    insert: () => ({
      values: async (v: Record<string, unknown>) => {
        if (opts.txInsertFails) throw new Error('audit insert failed')
        txInserts.push(v)
      },
    }),
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => {
          updates.push({ table, set, where })
          const rows =
            table === pendingObligations
              ? [{ id: OB_ID, amount: '560' }]
              : opts.flipMisses
                ? []
                : [{ id: SRC_ID, type: set['type'], amount: '560', currency: 'USDT', ...flipped }]
          return {
            returning: async () => rows,
            then: (res: (v: unknown) => unknown) => Promise.resolve([]).then(res),
          }
        },
      }),
    }),
  }
  const obligationsFindFirst = vi.fn(async () => ({
    id: OB_ID,
    creditorUserId: 'senior-2',
    debtorType: 'COMPANY' as const,
    debtorUserId: null,
    sourceTransactionId: SRC_ID,
    closingTransactionId: null,
    amount: '560',
    currency: 'USDT' as const,
    status: 'PENDING' as const,
    createdAt: new Date('2026-12-02T12:00:00Z'),
    updatedAt: new Date('2026-12-02T12:00:00Z'),
  }))
  const source = {
    id: SRC_ID,
    type: 'SENIOR_PENDING_PAYOUT',
    projectId: null,
    amount: '560',
    currency: 'USDT',
    senderId: null,
    senderLabel: 'COMPANY',
    receiverId: 'senior-2',
    status: 'PENDING_PAYMENT',
    payoutRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    seniorSharePercent: 26,
    dropSharePercent: null,
    dropCascadeOrigin: false,
    settledAmount: null,
    settledCurrency: null,
    fundingSource: null,
    managerId: MANAGER.id,
    periodMonth: '2026-12',
    txDate: null,
    createdAt: new Date('2026-12-02T12:00:00Z'),
  }
  const db = {
    db: {
      query: {
        pendingObligations: { findFirst: obligationsFindFirst },
        transactions: { findFirst: vi.fn(async () => source), findMany: vi.fn(async () => []) },
        projects: { findFirst: vi.fn(async () => null) },
        payoutRequests: { findFirst: vi.fn(async () => ({ seniorId: 'other-payer' })) },
        users: { findFirst: vi.fn(async () => ({ ...payer })) },
      },
      insert: () => ({ values: async (v: Record<string, unknown>) => void inserts.push(v) }),
      select,
      transaction: async (cb: (tx: unknown) => Promise<void>) => cb(dbtx),
    },
  }
  const invoices = { autoCreateForSeniorPayout: vi.fn(async () => undefined) }
  const svc = new PendingSettlementService(db as never, invoices as never, {} as never)
  const flipWhere = () => {
    const flip = updates.find((u) => u.table === transactions)!
    return new PgDialect().sqlToQuery(flip.where as never)
  }
  const flipSet = () => updates.find((u) => u.table === transactions)!.set
  const flips = () => updates.filter((u) => u.table === transactions)
  return {
    svc,
    db: db.db,
    obligationsFindFirst,
    flipWhere,
    flipSet,
    flips,
    inserts,
    txInserts,
    select,
    partyReads,
    payerLocks,
    usersFindFirst: db.db.query.users.findFirst,
  }
}

beforeEach(() => {
  scope.iou.mockClear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('settle role gate (PR 7b)', () => {
  it('refuses a SENIOR on both settle routes before any read', async () => {
    const h = build(SENIOR)
    await expect(h.svc.settleByAdmin(OB_ID, SENIOR, personal(SENIOR))).rejects.toMatchObject(
      FORBIDDEN,
    )
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, SENIOR, personal(SENIOR)),
    ).rejects.toMatchObject(FORBIDDEN)
    expect(scope.iou).not.toHaveBeenCalled()
    expect(h.obligationsFindFirst).not.toHaveBeenCalled()
  })

  it('lets a MANAGER through to the snapshot scope check on both routes', async () => {
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(scope.iou).toHaveBeenNthCalledWith(1, expect.anything(), MANAGER, SRC_ID)
    expect(scope.iou).toHaveBeenNthCalledWith(2, expect.anything(), MANAGER, SRC_ID)
  })
})

describe('settle: a file receipt bound to another transaction (PR #1637)', () => {
  const violation = (constraint: string) =>
    Object.assign(new Error('duplicate key'), { code: '23505', constraint })

  it('answers 409 ALREADY_BOUND when the receipt index refuses the flip', async () => {
    const h = build(ADMIN)
    h.db.transaction = async () => {
      throw violation('uq_transactions_receipt_document_id')
    }
    await expect(h.svc.settleByAdmin(OB_ID, ADMIN, personal(ADMIN))).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND' },
    })
  })

  it('rethrows any other unique violation as it is', async () => {
    const h = build(ADMIN)
    const other = violation('uq_something_else')
    h.db.transaction = async () => {
      throw other
    }
    await expect(h.svc.settleByAdmin(OB_ID, ADMIN, personal(ADMIN))).rejects.toBe(other)
  })
})

describe('settle response rows (fix round 8, SO7 SO-1)', () => {
  beforeEach(() => readBack.mockClear())

  it('a MANAGER gets each created row as his finance list shows it', async () => {
    const h = build(MANAGER)
    const res = await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(readBack).toHaveBeenCalledTimes(1)
    expect(readBack).toHaveBeenCalledWith(h.db, SRC_ID, MANAGER)
    // His payer is re-checked by the party read, not by the lock an ADMIN's payer gets.
    expect(h.payerLocks).toEqual([])
    expect(res.created).toEqual([{ id: SRC_ID, maskedFor: 'MANAGER' }])
  })

  it('an ADMIN gets the full row, never the read-back', async () => {
    const h = build(ADMIN, {
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
    const res = await h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(readBack).not.toHaveBeenCalled()
    expect(res.created).toHaveLength(1)
    expect(res.created[0]).toMatchObject({
      id: SRC_ID,
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
  })

  it('refuses a receipt link with a malformed hash before any write', async () => {
    const h = build(ADMIN)
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, {
        ...personal(ADMIN),
        receiptExternalUrl: 'https://etherscan.io/tx/0xabc',
      }),
    ).rejects.toMatchObject({ status: 400, response: { code: 'FINANCE_TX_HASH_INVALID' } })
    expect(h.flips()).toHaveLength(0)
  })

  // Fix round 9 (SO8 SO-2 / SR-L-1): the settle is committed; a refused read-back is logged, not thrown.
  it('a MANAGER whose read-back is refused gets no rows, and the service logs it at warn', async () => {
    const h = build(MANAGER)
    readBack.mockRejectedValueOnce(new ForbiddenException())
    const res = await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(res.created).toEqual([])
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining(OB_ID))
  })
})

describe('settle IOU flip predicate (PR 7b)', () => {
  it('a MANAGER flips the IOU only while its snapshot is still his', async () => {
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    const where = h.flipWhere()
    expect(where.params).toContain(MANAGER.id)
    expect(where.sql).toContain('"transactions"."manager_id" = ')
  })

  it('an ADMIN flip carries no manager predicate', async () => {
    const h = build(ADMIN)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.flipWhere().sql).not.toContain('manager_id')
  })

  it('a MANAGER flip also re-checks the post-cutoff period (CR-H-2)', async () => {
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    const where = h.flipWhere()
    expect(where.sql).toContain('"transactions"."period_month" > ')
    expect(where.params).toContain('2026-11')
  })

  it('an ADMIN flip carries no period predicate', async () => {
    const h = build(ADMIN)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.flipWhere().sql).not.toContain('period_month')
  })
})

describe('settle date without txDate (PR 7b, CR-M-1)', () => {
  it('a MANAGER settle without txDate stores today, not the source booking date', async () => {
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(h.flipSet()['txDate']).toEqual(new Date('2026-12-10T00:00:00.000Z'))
  })

  it('an ADMIN settle without txDate leaves the stored date untouched', async () => {
    const h = build(ADMIN)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.flipSet()).not.toHaveProperty('txDate')
  })
})

describe('settle PAY entry (fix round 6, SO-4)', () => {
  // SO2-2 (fix round 2): his paid-row visibility reads this entry, so it commits with the flip.
  it('a MANAGER settle writes its PAY entry inside the settle transaction, never post-commit', async () => {
    const h = build(MANAGER, { receiptDocumentId: 'doc-1', receiptExternalUrl: null })
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(h.txInserts.filter((v) => v['action'] === 'PAY')).toHaveLength(1)
    expect(h.txInserts[0]).toMatchObject({ action: 'PAY', targetId: SRC_ID, actorId: MANAGER.id })
    expect(h.inserts.filter((v) => v['action'] === 'PAY')).toHaveLength(0)
  })

  it('a failed PAY entry fails the MANAGER settle, so the transaction rolls the flip back', async () => {
    const h = build(MANAGER, {}, NO_RECEIPT, { txInsertFails: true })
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER)),
    ).rejects.toThrow('audit insert failed')
    // The error leaves the transaction callback (Drizzle rolls back) and nothing retries it later.
    expect(h.inserts).toHaveLength(0)
  })

  it.each([
    ['a file', { receiptDocumentId: 'doc-1', receiptExternalUrl: null }],
    [
      'a link',
      {
        receiptDocumentId: null,
        receiptExternalUrl:
          'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
      },
    ],
  ])('records the receipt the flip wrote (%s)', async (_label, receipt) => {
    const h = build(MANAGER, receipt)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    const pay = h.txInserts.find((v) => v['action'] === 'PAY')
    expect(pay?.['metadata']).toMatchObject({
      newDocId: receipt.receiptDocumentId,
      newExtUrl: receipt.receiptExternalUrl,
    })
  })

  it('names the receipt of his own that the flip replaced', async () => {
    const his = { ...NO_RECEIPT, receiptDocumentId: 'doc-his', receiptUploadedBy: MANAGER.id }
    const h = build(MANAGER, { receiptDocumentId: null, receiptExternalUrl: 'https://paid' }, his)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(h.txInserts[0]?.['metadata']).toMatchObject({ oldDocId: 'doc-his', oldExtUrl: null })
  })
})

// Owner decision 2026-12-08, applied by Master A1 to the IOU settle (fix round 7, SO-2).
describe('settle of an IOU carrying a receipt he did not bind (fix round 7, SO-2)', () => {
  const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }
  const ADMIN_LINK =
    'https://etherscan.io/tx/0x8c6976e5b5410415bde908bd4dee15dfb167a9c873fc4bb8a81f6f2ab448a918'
  const adminLinked = {
    ...NO_RECEIPT,
    receiptExternalUrl: ADMIN_LINK,
    receiptAttachActorId: ADMIN.id,
  }
  const noReceipt = { fundingSource: 'ADMIN_PERSONAL' as const, payerAdminId: MANAGER.id }

  it('a MANAGER settle without a receipt keeps it, re-asserts it and journals no receipt in the tx', async () => {
    const h = build(MANAGER, { receiptExternalUrl: ADMIN_LINK }, adminLinked)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, noReceipt)
    expect(h.flipSet()).not.toHaveProperty('receiptDocumentId')
    expect(h.flipSet()).not.toHaveProperty('receiptExternalUrl')
    expect(h.flipWhere().params).toContain(ADMIN_LINK)
    expect(h.txInserts).toHaveLength(1)
    expect(h.txInserts[0]).toMatchObject({ action: 'PAY', targetId: SRC_ID, actorId: MANAGER.id })
    expect(h.txInserts[0]?.['metadata']).toMatchObject({
      obligationId: OB_ID,
      fundingSource: 'ADMIN_PERSONAL',
      oldDocId: null,
      oldExtUrl: null,
      newDocId: null,
      newExtUrl: null,
    })
    expect(h.inserts.filter((v) => v['action'] === 'PAY')).toHaveLength(0)
  })

  // Fix round 10 (CPY-L-1): his dialog showed no receipt, so the row's receipt changed: the 409.
  it('a MANAGER settle that sends a receipt over it is the 409, before any write', async () => {
    const h = build(MANAGER, {}, adminLinked)
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER)),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_MANAGER_RECEIPT_CHANGED' }, status: 409 })
    expect(h.flips()).toHaveLength(0)
  })

  it('the same on an IOU settled meanwhile answers its not-pending 400, before any write', async () => {
    const h = build(MANAGER, {}, { ...adminLinked, status: 'PAID' })
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER)),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING' },
      status: 400,
    })
    expect(h.flips()).toHaveLength(0)
  })

  it('a MANAGER settle of an IOU outside his read scope is the scope 403', async () => {
    const h = build(MANAGER, {}, null)
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER)),
    ).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.flips()).toHaveLength(0)
  })

  it('a MANAGER settle of an IOU with no receipt still needs one (400) and claims it receipt-free', async () => {
    const none = build(MANAGER)
    await expect(
      none.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, noReceipt),
    ).rejects.toMatchObject({ status: 400 })
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(h.flipWhere().sql).toContain('"transactions"."receipt_external_url" is null')
    expect(h.flipSet()).toMatchObject({
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
    // SO2-2: the PAY entry commits with the flip, never post-commit.
    expect(h.txInserts).toHaveLength(1)
    expect(h.inserts.filter((v) => v['action'] === 'PAY')).toHaveLength(0)
  })

  it('a MANAGER flip without a receipt decision carries no receipt guard', async () => {
    scope.noDecision = true
    try {
      const h = build(MANAGER)
      await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
      expect(h.flipWhere().sql).toContain('"transactions"."manager_id" = ')
      expect(h.flipWhere().sql).not.toContain('receipt_external_url')
    } finally {
      scope.noDecision = false
    }
  })

  it('an ADMIN settle reads no facts and compares no receipt (ADMIN unchanged)', async () => {
    const h = build(ADMIN, {}, adminLinked)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.select).toHaveBeenCalledTimes(2) // the payer's lock and the receipt it replaces
    expect(h.payerLocks).toHaveLength(1)
    expect(h.flipWhere().sql).not.toContain('receipt_external_url')
    expect(h.flipSet()).toMatchObject({
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
  })
})

// D-SETTLE / D-PAYER / D-CLAIM / D-AUDIT (task-manager-finance-parity): a MANAGER may name himself
// or an active ADMIN as the payer; the predicate itself is `manager-cash-write.policy.unit.spec.ts`.
describe('settle payer: himself or an active ADMIN (D-SETTLE)', () => {
  const NOT_ALLOWED = { response: { code: 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED' }, status: 403 }
  const render = (q: unknown) => new PgDialect().sqlToQuery(q as never)

  it('a MANAGER paying through an active ADMIN writes the ADMIN as sender and journals himself', async () => {
    const h = build(ADMIN)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(ADMIN))
    expect(h.partyReads).toHaveLength(1)
    expect(render(h.partyReads[0]!.allowed).params).toEqual([ADMIN.id, MANAGER.id])
    expect(h.flipSet()).toMatchObject({ senderId: ADMIN.id })
    const pay = h.txInserts.find((v) => v['action'] === 'PAY')
    expect(pay).toMatchObject({ actorId: MANAGER.id })
    expect(pay?.['metadata']).toMatchObject({ payingManagerId: MANAGER.id })
  })

  it('his flip re-asserts the payer is still allowed (D-CLAIM)', async () => {
    const h = build(ADMIN)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(ADMIN))
    const where = h.flipWhere()
    expect(where.sql).toContain('cp.admin_until is null')
    expect(where.sql).toContain('cp.archived_at is null')
    expect(where.params).toEqual(expect.arrayContaining([ADMIN.id, MANAGER.id]))
  })

  it('under impersonation the journal keeps the operator and names the manager', async () => {
    const h = build(ADMIN)
    const impersonated: SessionUser = { ...MANAGER, impersonatorId: 'operator-1' }
    await h.svc.settleByAdminSourceTransaction(SRC_ID, impersonated, personal(ADMIN))
    const pay = h.txInserts.find((v) => v['action'] === 'PAY')
    expect(pay).toMatchObject({ actorId: 'operator-1' })
    expect(pay?.['metadata']).toMatchObject({ payingManagerId: MANAGER.id })
  })

  it('a MANAGER paying himself still works, as sender and in the journal', async () => {
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(render(h.partyReads[0]!.allowed).params).toEqual([MANAGER.id, MANAGER.id])
    expect(h.flipSet()).toMatchObject({ senderId: MANAGER.id })
    const pay = h.txInserts.find((v) => v['action'] === 'PAY')
    expect(pay?.['metadata']).toMatchObject({ payingManagerId: MANAGER.id })
  })

  it.each<[string, SessionUser]>([
    ['an archived ADMIN', { ...ADMIN, id: 'admin-archived' }],
    ['a former partner', { ...SENIOR, id: 'former-1' }],
    ['another non-ADMIN user', SENIOR],
    ['an unknown id', { ...ADMIN, id: '7f1c0d1e-1111-4222-8333-944455556666' }],
  ])('a MANAGER naming %s as payer is the 403 NOT_ALLOWED, before any write', async (_l, who) => {
    const h = build(who, {}, NO_RECEIPT, { party: [false] })
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(who)),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(render(h.partyReads[0]!.allowed).params).toEqual([who.id, MANAGER.id])
    expect(h.usersFindFirst).not.toHaveBeenCalled()
    expect(h.flips()).toHaveLength(0)
    expect(h.inserts).toHaveLength(0)
  })

  it('a MANAGER that names no payer is checked as himself', async () => {
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, {
      fundingSource: 'ADMIN_PERSONAL',
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
    expect(render(h.partyReads[0]!.allowed).params).toEqual([MANAGER.id, MANAGER.id])
    expect(h.flipSet()).toMatchObject({ senderId: MANAGER.id })
  })

  it('S2: a MANAGER funding body without fundingSource settles as ADMIN_PERSONAL', async () => {
    const h = build(MANAGER)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, {
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
    expect(h.flipSet()).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', senderId: MANAGER.id })
  })

  it('S2: a MANAGER sending COMPANY_ACCOUNT is still refused 403 with no flip', async () => {
    const h = build(MANAGER)
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, {
        fundingSource: 'COMPANY_ACCOUNT',
        receiptExternalUrl:
          'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
      }),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_MANAGER_CASH_ADMIN_ONLY' }, status: 403 })
    expect(h.flips()).toHaveLength(0)
  })

  it('a MANAGER whose allowed payer row is gone is the payer 400', async () => {
    const h = build(ADMIN)
    h.usersFindFirst.mockResolvedValueOnce(undefined as never)
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(ADMIN)),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN' },
      status: 400,
    })
    expect(h.flips()).toHaveLength(0)
  })

  it('a payer revoked between the check and the flip is the 403 NOT_ALLOWED (claim explainer)', async () => {
    const h = build(ADMIN, {}, NO_RECEIPT, { party: [true, false], flipMisses: true })
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(ADMIN)),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.partyReads).toHaveLength(2)
    expect(render(h.partyReads[1]!.allowed).params).toEqual([ADMIN.id, MANAGER.id])
  })

  it('a flip lost for another reason keeps its own answer when the payer is still allowed', async () => {
    const h = build(ADMIN, {}, NO_RECEIPT, { flipMisses: true })
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(ADMIN)),
    ).rejects.toMatchObject({ status: 400 })
    expect(h.partyReads).toHaveLength(2)
  })

  it('an ADMIN actor is unchanged: no party read, no party predicate, no payingManagerId', async () => {
    const h = build(ADMIN)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.partyReads).toHaveLength(0)
    expect(h.payerLocks).toEqual([ADMIN.id])
    expect(h.flipWhere().sql).not.toContain('cp.')
    // His PAY entry is written in the settle transaction too, never after it.
    expect(h.inserts).toHaveLength(0)
    const pay = h.txInserts.find((v) => v['action'] === 'PAY')
    expect(pay).toBeDefined()
    expect(pay?.['metadata']).not.toHaveProperty('payingManagerId')
  })

  it('a failed PAY entry of an ADMIN fails the settle', async () => {
    const h = build(ADMIN, {}, NO_RECEIPT, { txInsertFails: true })
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN)),
    ).rejects.toThrow('audit insert failed')
  })

  it('an ADMIN actor naming a non-ADMIN payer is still the payer 400', async () => {
    const h = build(SENIOR)
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(SENIOR)),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN' },
      status: 400,
    })
    expect(h.partyReads).toHaveLength(0)
    expect(h.flips()).toHaveLength(0)
  })

  it('F5: the archived-payer refusal is ADMIN-actor only; a MANAGER stays on his party check', async () => {
    // The party check (mocked allowed here) is the MANAGER's authority, so a payer row carrying
    // `archivedAt` does not trip FINANCE_PAYER_ADMIN_ARCHIVED on this path.
    const archived = { ...ADMIN, archivedAt: new Date('2026-12-01T00:00:00Z') } as SessionUser
    const h = build(archived)
    await h.svc.settleByAdminSourceTransaction(SRC_ID, MANAGER, personal(ADMIN))
    expect(h.flipSet()).toMatchObject({ senderId: ADMIN.id })
  })

  it('F5: an ADMIN actor naming an archived ADMIN payer is refused 400 with no flip', async () => {
    const archived = { ...ADMIN, archivedAt: new Date('2026-12-01T00:00:00Z') } as SessionUser
    const h = build(archived)
    await expect(
      h.svc.settleByAdminSourceTransaction(SRC_ID, ADMIN, personal(ADMIN)),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYER_ADMIN_ARCHIVED' }, status: 400 })
    expect(h.flips()).toHaveLength(0)
  })

  it('the obligation-id route reaches the same party check', async () => {
    const h = build(SENIOR, {}, NO_RECEIPT, { party: [false] })
    await expect(h.svc.settleByAdmin(OB_ID, MANAGER, personal(SENIOR))).rejects.toMatchObject(
      NOT_ALLOWED,
    )
    expect(h.obligationsFindFirst).not.toHaveBeenCalled()
  })
})
