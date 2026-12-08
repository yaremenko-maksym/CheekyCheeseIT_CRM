/**
 * Manager-role plan PR 7b (AC 8) at the PendingSettlementService seam: a MANAGER passes the
 * settle role gate (other non-ADMIN roles do not), and his IOU flip also matches his snapshot so
 * a racing re-snapshot loses him the row. The snapshot scope itself is
 * `manager-cash-write.policy.unit.spec.ts`; the real-DB proof is
 * `manager-cash-settle.rbac.integration.spec.ts`. This file is what the mutation gate sees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { pendingObligations, transactions } from '../database/schema'
import { PendingSettlementService } from './pending-settlement.service'

const scope = vi.hoisted(() => ({ iou: vi.fn(async () => undefined) }))
vi.mock('./manager-cash-write.policy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manager-cash-write.policy')>()),
  assertManagerIouScope: scope.iou,
}))

const NOW = new Date('2026-12-10T10:00:00.000Z')
const OB_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SRC_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const base = { displayName: 'U', email: 'u@x.com', avatarUrl: null, seniorSharePercent: 26 }
const ADMIN: SessionUser = { ...base, id: 'admin-1', role: 'ADMIN' }
const MANAGER: SessionUser = { ...base, id: 'manager-1', role: 'MANAGER' }
const SENIOR: SessionUser = { ...base, id: 'senior-1', role: 'SENIOR' }
const FORBIDDEN = { response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN' }, status: 403 }
const personal = (payer: SessionUser) => ({
  fundingSource: 'ADMIN_PERSONAL' as const,
  payerAdminId: payer.id,
  receiptExternalUrl: 'https://etherscan.io/tx/0xabc123',
})

function build(payer: SessionUser, flipped: Record<string, unknown> = {}) {
  const updates: Array<{ table: unknown; set: Record<string, unknown>; where: unknown }> = []
  const inserts: Array<Record<string, unknown>> = []
  const dbtx = {
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => {
          updates.push({ table, set, where })
          const rows =
            table === pendingObligations
              ? [{ id: OB_ID, amount: '560' }]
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
  return { svc, obligationsFindFirst, flipWhere, flipSet, inserts }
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
    await expect(h.svc.settleByCompany(OB_ID, SENIOR, personal(SENIOR))).rejects.toMatchObject(
      FORBIDDEN,
    )
    await expect(
      h.svc.settleByCompanySourceTransaction(SRC_ID, SENIOR, personal(SENIOR)),
    ).rejects.toMatchObject(FORBIDDEN)
    expect(scope.iou).not.toHaveBeenCalled()
    expect(h.obligationsFindFirst).not.toHaveBeenCalled()
  })

  it('lets a MANAGER through to the snapshot scope check on both routes', async () => {
    const h = build(MANAGER)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(scope.iou).toHaveBeenNthCalledWith(1, expect.anything(), MANAGER, SRC_ID)
    expect(scope.iou).toHaveBeenNthCalledWith(2, expect.anything(), MANAGER, SRC_ID)
  })
})

describe('settle IOU flip predicate (PR 7b)', () => {
  it('a MANAGER flips the IOU only while its snapshot is still his', async () => {
    const h = build(MANAGER)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    const where = h.flipWhere()
    expect(where.params).toContain(MANAGER.id)
    expect(where.sql).toContain('"transactions"."manager_id" = ')
  })

  it('an ADMIN flip carries no manager predicate', async () => {
    const h = build(ADMIN)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.flipWhere().sql).not.toContain('manager_id')
  })

  it('a MANAGER flip also re-checks the post-cutoff period (CR-H-2)', async () => {
    const h = build(MANAGER)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    const where = h.flipWhere()
    expect(where.sql).toContain('"transactions"."period_month" > ')
    expect(where.params).toContain('2026-11')
  })

  it('an ADMIN flip carries no period predicate', async () => {
    const h = build(ADMIN)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.flipWhere().sql).not.toContain('period_month')
  })
})

describe('settle date without txDate (PR 7b, CR-M-1)', () => {
  it('a MANAGER settle without txDate stores today, not the source booking date', async () => {
    const h = build(MANAGER)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    expect(h.flipSet()['txDate']).toEqual(new Date('2026-12-10T00:00:00.000Z'))
  })

  it('an ADMIN settle without txDate leaves the stored date untouched', async () => {
    const h = build(ADMIN)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, ADMIN, personal(ADMIN))
    expect(h.flipSet()).not.toHaveProperty('txDate')
  })
})

describe('settle PAY entry (fix round 6, SO-4)', () => {
  it.each([
    ['a file', { receiptDocumentId: 'doc-1', receiptExternalUrl: null }],
    ['a link', { receiptDocumentId: null, receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' }],
  ])('records the receipt the flip wrote (%s)', async (_label, receipt) => {
    const h = build(MANAGER, receipt)
    await h.svc.settleByCompanySourceTransaction(SRC_ID, MANAGER, personal(MANAGER))
    const pay = h.inserts.find((v) => v['action'] === 'PAY')
    expect(pay?.['metadata']).toMatchObject({
      newDocId: receipt.receiptDocumentId,
      newExtUrl: receipt.receiptExternalUrl,
    })
  })
})
