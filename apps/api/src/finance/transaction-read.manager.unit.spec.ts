/**
 * Manager-role plan PR 7a (AC 5): a MANAGER opens one transaction only when it is inside his money
 * scope (`managerReadScope`: his money scope plus the salaries he may pay or paid), and then gets the
 * stripped view (owner Q3, PR #1551 item 11). Everything else is 403; a deleted row stays 404
 * (visibility runs first). The rows the scope admits are pinned by `manager-money-scope.util.spec.ts`
 * and, on a real DB, by `manager-money-read.rbac.integration.spec.ts`.
 */
import { ForbiddenException } from '@nestjs/common'
import { and, eq } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type * as schema from '../database/schema'
import { projects, transactions, users } from '../database/schema'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { managerReadScope } from './manager-money-scope.util'
import { loadTransactionForViewer } from './transaction-read.util'

const manager = { id: 'mgr-1', role: 'MANAGER' } as unknown as SessionUser

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'tx-1',
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    amount: '10',
    projectId: 'p-1',
    senderId: 'sen-1',
    receiverId: 'other-1',
    senderLabel: 'Client',
    receiverLabel: null,
    fundingSource: null,
    notes: 'private',
    txHash: '0xabc',
    deletedAt: null,
    txDate: new Date('2026-08-01T00:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    payoutRequestId: 'pr-1',
    payoutRequest: { seniorId: 'sen-1', incomeAmount: '10', payableAmount: '7' },
    sender: { displayName: 'Sen', role: 'SENIOR' },
    receiver: { displayName: 'Other', role: 'SENIOR' },
    project: { name: 'P' },
    ...over,
  }
}

/**
 * `inScope`: what the scope query finds (the row itself, or nothing). `adminUntil`: what the
 * former-partner lookup (`isFormerPartner`, a select from `users`) finds for him. `archivedBatchRows`:
 * the rows of an archived project the payout scope read (the only join) finds. `liveProjectRows`: the
 * live projects the settle scope read (the only one from `projects`) finds.
 */
function stubDb(
  txRow: unknown,
  inScope = true,
  adminUntil: string | null = null,
  archivedBatchRows: unknown[] = [],
  liveProjectRows: unknown[] = [],
) {
  const findFirst = vi.fn().mockResolvedValueOnce(txRow)
  const wheres: unknown[] = []
  const shapes: Record<string, unknown>[] = []
  const batchRead = vi.fn(async () => archivedBatchRows)
  const projectRead = vi.fn(async () => liveProjectRows)
  const select = vi.fn((shape: Record<string, unknown>) => ({
    from: (table: unknown) => ({
      innerJoin: () => ({ where: batchRead }),
      where: (where: unknown) => {
        if (table === users) return { limit: async () => [{ adminUntil }] }
        if (table === projects) return projectRead()
        shapes.push(shape)
        wheres.push(where)
        return { limit: async () => (inScope ? [{ id: 'tx-1' }] : []) }
      },
    }),
  }))
  const db = { query: { transactions: { findFirst } }, select } as unknown as NodePgDatabase<
    typeof schema
  >
  return { db, findFirst, select, wheres, shapes, batchRead, projectRead }
}

describe('loadTransactionForViewer — MANAGER', () => {
  it.each(['SENIOR_INCOME', 'DROP_INCOME', 'SALARY', 'PAYOUT'])(
    'a %s row inside his money scope: stripped view, no payout enrichment query',
    async (type) => {
      const { db, findFirst } = stubDb(row({ type }))
      const dto = await loadTransactionForViewer(db, 'tx-1', manager)
      expect(dto).toMatchObject({ id: 'tx-1', type, amount: '10', projectId: 'p-1' })
      expect(dto.notes).toBeNull()
      expect(dto.txHash).toBeNull()
      expect(dto.senderName).toBeNull()
      expect(dto.payoutRequest).toBeNull()
      expect(findFirst).toHaveBeenCalledTimes(1)
    },
  )

  // #1721: the detail view answers with the settle's own scope check.
  it.each([
    ['his senior IOU on a live project', 'SENIOR_PENDING_PAYOUT', {}, [{ id: 'p-1' }], true],
    ['his drop IOU on a live project', 'DROP_PENDING_PAYOUT', {}, [{ id: 'p-1' }], true],
    ['his IOU on an archived project', 'SENIOR_PENDING_PAYOUT', {}, [], false],
    ['his settled IOU', 'SENIOR_PENDING_PAYOUT', { status: 'PAID' }, [{ id: 'p-1' }], false],
  ])('%s → canSettlePendingPayout', async (_name, type, over, live, expected) => {
    const iou = row({
      type,
      status: 'PENDING_PAYMENT',
      managerId: 'mgr-1',
      periodMonth: '2026-12',
      ...over,
    })
    const { db, projectRead } = stubDb(iou, true, null, [], live)
    const dto = await loadTransactionForViewer(db, 'tx-1', manager)
    expect(dto).toMatchObject({ canSettlePendingPayout: expected, canConfirmPayout: false })
    expect(projectRead).toHaveBeenCalledTimes('status' in over ? 0 : 1)
  })

  // QA-LOW-5 (#1721): the detail view answers with the confirmation's own scope check.
  it.each([
    ['his payout of a live batch', {}, [], true],
    [
      'his payout with an archived project in the batch',
      {},
      [{ id: 'i', payoutRequestId: 'pr-1' }],
      false,
    ],
    ['his confirmed payout', { status: 'PAID' }, [], false],
  ])('%s → canConfirmPayout %s', async (_name, over, archived, expected) => {
    const payout = row({
      type: 'PAYOUT',
      status: 'PENDING_PAYMENT',
      managerId: 'mgr-1',
      periodMonth: '2026-12',
      ...over,
    })
    const { db, batchRead } = stubDb(payout, true, null, archived)
    const dto = await loadTransactionForViewer(db, 'tx-1', manager)
    expect(dto).toMatchObject({ canConfirmPayout: expected })
    expect(batchRead).toHaveBeenCalledTimes('status' in over ? 0 : 1)
  })

  // Owner 2026-12-20: the read loads the project's manager, so a junior's salary he may pay names his
  // own project and never another manager's.
  it.each([
    ['mgr-1', 'p-1'],
    ['mgr-2', null],
  ])('a salary without his snapshot on a project of %s → projectId %s', async (owner, shown) => {
    const { db, findFirst } = stubDb(
      row({
        type: 'SALARY',
        status: 'PENDING',
        managerId: 'mgr-2',
        periodMonth: '2026-12',
        project: { name: 'P', archivedAt: null, managerId: owner },
      }),
    )
    expect((await loadTransactionForViewer(db, 'tx-1', manager)).projectId).toBe(shown)
    expect(findFirst.mock.calls[0]![0]).toMatchObject({
      with: { project: { columns: { name: true, archivedAt: true, managerId: true } } },
    })
  })

  it('asks exactly "this row, inside his money scope"', async () => {
    const { db, wheres, shapes } = stubDb(row())
    await loadTransactionForViewer(db, 'tx-1', manager)
    expect(wheres).toHaveLength(1)
    expect(Object.keys(shapes[0]!)).toEqual(['id'])
    expect(compileWhere(wheres[0])).toEqual(
      compileWhere(and(eq(transactions.id, 'tx-1'), managerReadScope('mgr-1', false))),
    )
  })

  it('the detail view carries exactly the allowlisted fields (any other key is null)', async () => {
    const { db } = stubDb(
      row({
        currency: 'USD',
        originalAmount: '9',
        originalCurrency: 'EUR',
        exchangeRate: '1.1',
        salaryMonth: '2026-10',
        txDate: new Date('2026-10-15T00:00:00.000Z'),
        validatedAt: new Date('2026-10-16T00:00:00.000Z'),
        validatedBy: 'adm-1',
        createdBy: 'adm-1',
        dropCascadeOrigin: true,
        receiptDocumentId: 'doc-1',
        seniorSharePercent: 30,
      }),
    )
    const dto = await loadTransactionForViewer(db, 'tx-1', manager)
    const shown = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== null))
    expect(shown).toEqual({
      id: 'tx-1',
      type: 'SENIOR_INCOME',
      status: 'VALIDATED',
      amount: '10',
      currency: 'USD',
      originalAmount: '9',
      originalCurrency: 'EUR',
      exchangeRate: '1.1',
      projectId: 'p-1',
      projectName: 'P',
      salaryMonth: '2026-10',
      txDate: '2026-10-15T00:00:00.000Z',
      validatedAt: '2026-10-16T00:00:00.000Z',
      isDateLocked: false,
      canAttachReceipt: false,
      payKeepsReceipt: false,
      canConfirmPayout: false,
      canSettlePendingPayout: false,
      adminPeriod: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    })
  })

  it.each(['SENIOR_INCOME', 'SALARY', 'PAYOUT', 'PAYOUT_ADMIN', 'EXPENSE', 'DIVIDEND_TO_ADMIN'])(
    'a %s row outside his money scope is 403',
    async (type) => {
      const { db } = stubDb(row({ type }), false)
      await expect(loadTransactionForViewer(db, 'tx-1', manager)).rejects.toBeInstanceOf(
        ForbiddenException,
      )
    },
  )

  it('a deleted row stays 404, before the scope is asked', async () => {
    const { db, select } = stubDb(row({ deletedAt: new Date() }))
    await expect(loadTransactionForViewer(db, 'tx-1', manager)).rejects.toMatchObject({
      status: 404,
    })
    expect(select).not.toHaveBeenCalled()
  })
})

// Former partner history (design 2026-12-12 §5.1): a MANAGER with `admin_until` reads every row up to
// the cutoff through the history allowlist, read-only (`adminPeriod: true`, no action affordance).
describe('loadTransactionForViewer — former partner (MANAGER with admin_until)', () => {
  const adminEra = (over: Record<string, unknown> = {}) =>
    row({
      type: 'ADMIN_TRANSFER',
      periodMonth: '2026-11',
      senderId: 'adm-1',
      receiverId: 'mgr-1',
      sender: { displayName: 'Admin', role: 'ADMIN' },
      receiver: { displayName: 'Partner', role: 'ADMIN' },
      receiptDocumentId: 'doc-1',
      createdBy: 'adm-1',
      ...over,
    })

  it('asks for the row inside his read scope, the cutoff rows included', async () => {
    const { db, wheres } = stubDb(adminEra(), true, '2026-11-30')
    await loadTransactionForViewer(db, 'tx-1', manager)
    expect(wheres).toHaveLength(1)
    expect(compileWhere(wheres[0])).toEqual(
      compileWhere(and(eq(transactions.id, 'tx-1'), managerReadScope('mgr-1', true))),
    )
  })

  it('a row up to the cutoff: parties, notes, hash and receipt as an ADMIN saw them, read-only', async () => {
    const { db } = stubDb(adminEra(), true, '2026-11-30')
    const dto = await loadTransactionForViewer(db, 'tx-1', manager)
    expect(dto).toMatchObject({
      adminPeriod: true,
      senderId: 'adm-1',
      senderName: 'Admin',
      receiverId: 'mgr-1',
      receiverName: 'Partner',
      notes: 'private',
      txHash: '0xabc',
      receiptDocumentId: 'doc-1',
      // audit data stays null (fix round 1, F1)
      createdBy: null,
      // no action affordance, though an ADMIN would see the hash-locked date
      isDateLocked: false,
      canAttachReceipt: false,
      payKeepsReceipt: false,
    })
  })

  // Fix round 1 (F1): the history projection is an allowlist. A fully populated row, a late one
  // (period 2026-11, dated in December), reaches him with every key outside the named list null.
  it.each([
    ['a pre-cutoff row', '2026-11-10T00:00:00Z'],
    ['a late row (period 2026-11, dated from 2026-12-01)', '2026-12-05T00:00:00Z'],
  ])('%s: every field outside the history allowlist is null', async (_name, txDate) => {
    const { db, findFirst } = stubDb(
      adminEra({
        txDate: new Date(txDate),
        currency: 'USDT',
        originalAmount: '9',
        originalCurrency: 'USD',
        exchangeRate: '1.1',
        salaryMonth: '2026-11',
        validatedAt: new Date('2026-11-20T00:00:00Z'),
        txFromAddress: '0xfrom',
        validatedBy: 'adm-1',
        expenseCategory: 'OFFICE',
        expenseScope: 'PROJECT',
        salaryOverrideConflict: true,
        dropCascadeOrigin: 'CASCADE',
        receiptExternalUrl: 'https://r',
        // the sender is an ADMIN, so a MANAGER `mapTx` would mask this label; he gets it as stored
        senderLabel: 'Client',
        receiverLabel: 'Partner wallet',
        settledAmount: '5',
        settledCurrency: 'USDT',
        seniorSharePercent: 30,
        recipientId: 'r-1',
        rejectionReason: 'x',
        deletedBy: 'adm-1',
        deletionReason: 'y',
      }),
      true,
      '2026-11-30',
    )
    const dto = (await loadTransactionForViewer(db, 'tx-1', manager)) as Record<string, unknown>
    const allowed: Record<string, unknown> = {
      id: 'tx-1',
      type: 'ADMIN_TRANSFER',
      status: 'VALIDATED',
      amount: '10',
      currency: 'USDT',
      originalAmount: '9',
      originalCurrency: 'USD',
      exchangeRate: '1.1',
      projectId: 'p-1',
      projectName: 'P',
      senderId: 'adm-1',
      senderLabel: 'Client',
      senderName: 'Admin',
      receiverId: 'mgr-1',
      receiverLabel: 'Partner wallet',
      receiverName: 'Partner',
      notes: 'private',
      txHash: '0xabc',
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: 'https://r',
      salaryMonth: '2026-11',
      txDate: new Date(txDate).toISOString(),
      validatedAt: '2026-11-20T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      isDateLocked: false,
      canAttachReceipt: false,
      payKeepsReceipt: false,
      canConfirmPayout: false,
      canSettlePendingPayout: false,
      adminPeriod: true,
    }
    for (const [key, value] of Object.entries(dto)) {
      expect([key, value]).toEqual([key, key in allowed ? allowed[key] : null])
    }
    for (const key of [
      'txFromAddress',
      'validatedBy',
      'createdBy',
      'expenseCategory',
      'expenseScope',
      'salaryOverrideConflict',
      'managerId',
      'managerSharePercent',
      'dropCascadeOrigin',
      'payoutRequestId',
      'settledAmount',
      'seniorSharePercent',
    ]) {
      expect(dto).toHaveProperty(key, null)
    }
    // the party labels and the external receipt link are named, so they arrive non-null
    for (const key of ['senderLabel', 'receiverLabel', 'receiptExternalUrl']) {
      expect(dto[key], key).not.toBeNull()
    }
    // the payout request is not part of the projection, so it is never enriched
    expect(dto.payoutRequest).toBeNull()
    expect(findFirst).toHaveBeenCalledTimes(1)
  })

  it('a row after the cutoff keeps the stripped MANAGER view', async () => {
    const { db, findFirst } = stubDb(adminEra({ periodMonth: '2026-12' }), true, '2026-11-30')
    const dto = await loadTransactionForViewer(db, 'tx-1', manager)
    expect(dto).toMatchObject({ adminPeriod: false, notes: null, txHash: null, senderId: null })
    expect(findFirst).toHaveBeenCalledTimes(1)
  })

  it('a manager without admin_until keeps the stripped view and his money scope', async () => {
    const { db, wheres } = stubDb(adminEra(), true, null)
    const dto = await loadTransactionForViewer(db, 'tx-1', manager)
    expect(dto).toMatchObject({ adminPeriod: false, notes: null, receiverName: null })
    expect(compileWhere(wheres[0])).toEqual(
      compileWhere(and(eq(transactions.id, 'tx-1'), managerReadScope('mgr-1', false))),
    )
  })

  it('a row outside his read scope is still 403', async () => {
    const { db } = stubDb(adminEra(), false, '2026-11-30')
    await expect(loadTransactionForViewer(db, 'tx-1', manager)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })
})
