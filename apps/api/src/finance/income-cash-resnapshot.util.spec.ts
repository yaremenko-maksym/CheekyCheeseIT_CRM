import { describe, expect, it, vi } from 'vitest'

import type { DrizzleTx } from '../database/types'
import { pendingObligations, transactions } from '../database/schema'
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
  const calls: { table: unknown; lock?: string }[] = []
  let call = 0
  const select = vi.fn(() => ({
    from: (table: unknown) => {
      const entry: { table: unknown; lock?: string } = { table }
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
  const update = vi.fn((table: unknown) => ({
    set: (set: Record<string, unknown>) => ({
      where: () => {
        sets.push({ table, ...set })
        return Promise.resolve([])
      },
    }),
  }))
  return { dbtx: { select, update } as unknown as DrizzleTx, calls, sets, select, update }
}

function codeOf(error: unknown): { status: number; code: string } {
  const e = error as { getStatus: () => number; getResponse: () => { code: string } }
  return { status: e.getStatus(), code: e.getResponse().code }
}

describe('lockIncomeCashRowsForResnapshot (AC 6)', () => {
  it('returns null and locks nothing when the edited row is itself an IOU', async () => {
    const { dbtx, calls } = makeDbtx([[{ id: 'obligation-of-the-row' }]])
    await expect(lockIncomeCashRowsForResnapshot(dbtx, 'tx')).resolves.toBeNull()
    expect(calls).toEqual([{ table: pendingObligations }])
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
      [{ status: 'PENDING_PAYMENT' }, { status: 'PENDING_PAYMENT' }],
    ])
    await expect(lockIncomeCashRowsForResnapshot(dbtx, 'tx')).resolves.toEqual(['iou-1', 'iou-2'])
    expect(calls).toEqual([
      { table: pendingObligations },
      { table: transactions },
      { table: pendingObligations, lock: 'update' },
      { table: transactions, lock: 'update' },
    ])
  })

  it.each([
    ['a PAID obligation', [{ status: 'PAID' }], [{ status: 'PENDING_PAYMENT' }]],
    ['a CANCELLED obligation', [{ status: 'CANCELLED' }], [{ status: 'PENDING_PAYMENT' }]],
    ['an IOU row already PAID', [{ status: 'PENDING' }], [{ status: 'PAID' }]],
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
      [{ status: 'PENDING_PAYMENT' }, { status: 'PENDING_PAYMENT' }],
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
    const { dbtx, sets } = makeDbtx([])
    await resnapshotIncomeCashRows(dbtx, ['iou-1'], {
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
