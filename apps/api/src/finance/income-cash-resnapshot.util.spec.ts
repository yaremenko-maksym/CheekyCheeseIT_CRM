import { describe, expect, it, vi } from 'vitest'

import type { DrizzleTx } from '../database/types'
import { pendingObligations, transactions } from '../database/schema'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import {
  hasIncomeCashRows,
  lockIncomeCashRowsForResnapshot,
  resnapshotIncomeCashRows,
} from './income-cash-resnapshot.util'

/**
 * Manager-role plan PR 7a, AC 6. `select` answers in call order: the edited row's own obligation,
 * the linked IOU ids, the IOUs' obligations (locked), the IOU rows (locked).
 */
function makeDbtx(answers: unknown[][]) {
  const calls: { table: unknown; fields: string[]; lock?: string }[] = []
  let call = 0
  const select = vi.fn((shape: Record<string, unknown>) => ({
    from: (table: unknown) => {
      const entry: { table: unknown; fields: string[]; lock?: string } = {
        table,
        fields: Object.keys(shape),
      }
      calls.push(entry)
      const rows = answers[call++] ?? []
      const result = Object.assign(Promise.resolve(rows), {
        for: (mode: string) => {
          entry.lock = mode
          return Promise.resolve(rows)
        },
        limit: () => Promise.resolve(rows),
      })
      return { where: () => result }
    },
  }))
  const sets: Record<string, unknown>[] = []
  const updateWheres: unknown[] = []
  const update = vi.fn((table: unknown) => ({
    set: (set: Record<string, unknown>) => ({
      where: (where: unknown) => {
        updateWheres.push(where)
        sets.push({ table, ...set })
        return Promise.resolve([])
      },
    }),
  }))
  return {
    dbtx: { select, update } as unknown as DrizzleTx,
    calls,
    sets,
    updateWheres,
    select,
    update,
  }
}

function codeOf(error: unknown): { status: number; code: string } {
  const e = error as { getStatus: () => number; getResponse: () => { code: string } }
  return { status: e.getStatus(), code: e.getResponse().code }
}

describe('lockIncomeCashRowsForResnapshot (AC 6)', () => {
  it('returns null and locks nothing when the edited row is itself an IOU', async () => {
    const { dbtx, calls } = makeDbtx([[{ id: 'obligation-of-the-row' }]])
    await expect(lockIncomeCashRowsForResnapshot(dbtx, 'tx')).resolves.toBeNull()
    expect(calls).toEqual([{ table: pendingObligations, fields: ['id'] }])
  })

  it('an income with no IOUs: nothing to rewrite, nothing locked', async () => {
    const { dbtx, calls } = makeDbtx([[], []])
    await expect(lockIncomeCashRowsForResnapshot(dbtx, 'tx')).resolves.toEqual([])
    expect(calls.some((c) => c.lock)).toBe(false)
  })

  it('unsettled IOUs: locks the obligations first, then the IOU rows, and returns their ids', async () => {
    const { dbtx, calls } = makeDbtx([
      [],
      [{ id: 'iou-1' }, { id: 'iou-2' }],
      [{ status: 'PENDING' }, { status: 'PENDING' }],
      [
        { status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null },
        { status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null },
      ],
    ])
    await expect(lockIncomeCashRowsForResnapshot(dbtx, 'tx')).resolves.toEqual(['iou-1', 'iou-2'])
    expect(calls).toEqual([
      { table: pendingObligations, fields: ['id'] },
      { table: transactions, fields: ['id'] },
      { table: pendingObligations, fields: ['status'], lock: 'update' },
      {
        table: transactions,
        fields: ['status', 'fundingSource', 'settledAmount'],
        lock: 'update',
      },
    ])
  })

  it('one IOU row already PAID among unpaid ones is enough to refuse', async () => {
    const { dbtx } = makeDbtx([
      [],
      [{ id: 'iou-1' }, { id: 'iou-2' }],
      [{ status: 'PENDING' }, { status: 'PENDING' }],
      [
        { status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null },
        { status: 'PAID', fundingSource: null, settledAmount: null },
      ],
    ])
    const error = await lockIncomeCashRowsForResnapshot(dbtx, 'tx').catch((e: unknown) => e)
    expect(codeOf(error).code).toBe('FINANCE_EDIT_INCOME_CASH_SETTLED')
  })

  // CR-M-2 / SO1-4: only money that really moved freezes an IOU. A retained-share IOU is booked
  // closed (PAID / 'RETAINED', obligation CANCELLED) and a cancelled obligation was never paid:
  // both are record only, so they take the new snapshot like a pending one.
  it.each([
    [
      'a pending IOU',
      [{ status: 'PENDING' }],
      [{ status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null }],
    ],
    [
      'a retained-share IOU (record only)',
      [{ status: 'CANCELLED' }],
      [{ status: 'PAID', fundingSource: 'RETAINED', settledAmount: null }],
    ],
    [
      'a cancelled obligation',
      [{ status: 'CANCELLED' }],
      [{ status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null }],
    ],
  ])('rewrites %s (no money moved)', async (_label, obligations, rows) => {
    const { dbtx } = makeDbtx([[], [{ id: 'iou-1' }], obligations, rows])
    await expect(lockIncomeCashRowsForResnapshot(dbtx, 'tx')).resolves.toEqual(['iou-1'])
  })

  it.each([
    [
      'a PAID obligation',
      [{ status: 'PAID' }],
      [{ status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null }],
    ],
    [
      'an IOU row settled from the company wallet',
      [{ status: 'PENDING' }],
      [{ status: 'PAID', fundingSource: 'COMPANY_ACCOUNT', settledAmount: '40.000000' }],
    ],
    [
      'an IOU row settled by a partner (no funding marker)',
      [{ status: 'PENDING' }],
      [{ status: 'PAID', fundingSource: null, settledAmount: null }],
    ],
    // SR-M-1 / CR-M-5 / SPEC-M-2 / SO2-1: the edit-cascade revert reopens a settled IOU (row
    // PENDING_PAYMENT, obligation PENDING) but keeps its `settled_amount`: money still moved.
    [
      'an IOU reopened by the edit cascade (settled_amount kept, statuses pending)',
      [{ status: 'PENDING' }],
      [{ status: 'PENDING_PAYMENT', fundingSource: 'COMPANY_ACCOUNT', settledAmount: '40.000000' }],
    ],
    [
      'a RETAINED row that carries a settled_amount',
      [{ status: 'CANCELLED' }],
      [{ status: 'PAID', fundingSource: 'RETAINED', settledAmount: '40.000000' }],
    ],
  ])(
    'refuses with 400 FINANCE_EDIT_INCOME_CASH_SETTLED on %s',
    async (_label, obligations, rows) => {
      const { dbtx } = makeDbtx([[], [{ id: 'iou-1' }], obligations, rows])
      const error = await lockIncomeCashRowsForResnapshot(dbtx, 'tx').catch((e: unknown) => e)
      expect(codeOf(error)).toEqual({ status: 400, code: 'FINANCE_EDIT_INCOME_CASH_SETTLED' })
    },
  )

  it('one settled IOU among unsettled ones is enough to refuse', async () => {
    const { dbtx } = makeDbtx([
      [],
      [{ id: 'iou-1' }, { id: 'iou-2' }],
      [{ status: 'PENDING' }, { status: 'PAID' }],
      [
        { status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null },
        { status: 'PENDING_PAYMENT', fundingSource: null, settledAmount: null },
      ],
    ])
    const error = await lockIncomeCashRowsForResnapshot(dbtx, 'tx').catch((e: unknown) => e)
    expect(codeOf(error).code).toBe('FINANCE_EDIT_INCOME_CASH_SETTLED')
  })
})

describe('resnapshotIncomeCashRows (AC 6)', () => {
  it('writes nothing for no rows', async () => {
    const { dbtx, update } = makeDbtx([])
    await resnapshotIncomeCashRows(dbtx, [], {
      managerId: 'm',
      managerSharePercent: 1,
      managerSharePercentSource: 'PROJECT',
    })
    expect(update).not.toHaveBeenCalled()
  })

  it('writes the three snapshot columns onto the transactions rows', async () => {
    const { dbtx, sets, updateWheres } = makeDbtx([])
    await resnapshotIncomeCashRows(dbtx, ['iou-1', 'iou-2'], {
      managerId: 'm',
      managerSharePercent: 25,
      managerSharePercentSource: 'USER_DEFAULT',
    })
    expect(sets).toHaveLength(1)
    expect(sets[0]).toMatchObject({
      table: transactions,
      managerId: 'm',
      managerSharePercent: 25,
      managerSharePercentSource: 'USER_DEFAULT',
    })
    expect(sets[0]!.updatedAt).toBeInstanceOf(Date)
    expect(sets[0]).not.toHaveProperty('periodMonth')
    // only the locked IOU rows
    expect(compileWhere(updateWheres[0]).params).toEqual(['iou-1', 'iou-2'])
  })

  // SO1-1: an IOU's period is its income's (`periodMonthAtInsert` at booking), so a period move
  // of the income moves its IOUs too, or the manager never sees them.
  it('moves the period with the income when the edit moved it', async () => {
    const { dbtx, sets } = makeDbtx([])
    await resnapshotIncomeCashRows(
      dbtx,
      ['iou-1'],
      { managerId: 'm', managerSharePercent: 25, managerSharePercentSource: 'USER_DEFAULT' },
      '2026-12',
    )
    expect(sets[0]).toMatchObject({ managerId: 'm', periodMonth: '2026-12' })
  })
})

describe('hasIncomeCashRows', () => {
  it.each(['SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME'])('%s can carry IOUs', (type) => {
    expect(hasIncomeCashRows(type)).toBe(true)
  })

  it.each(['SALARY', 'EXPENSE', 'SENIOR_PENDING_PAYOUT', 'PAYOUT'])('%s never does', (type) => {
    expect(hasIncomeCashRows(type)).toBe(false)
  })
})
