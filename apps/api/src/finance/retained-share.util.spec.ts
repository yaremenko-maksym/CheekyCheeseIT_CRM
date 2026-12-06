import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MONEY_SCALE } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import {
  assertNotRetainedShareIou,
  isSeniorPaidIou,
  isRetainedShareIou,
  payerKeepsShare,
  payerKeptBudgetMinor,
  RETAINED_SHARE_FUNDING_SOURCE,
  SENIOR_PAID_LIFT_CUTOFF,
  splitPayerIou,
} from './retained-share.util'

const CODE = 'FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE'

describe('payerKeepsShare', () => {
  it('true only when the payer is the creditor', () => {
    expect(payerKeepsShare('u1', 'u1')).toBe(true)
    expect(payerKeepsShare('u1', 'u2')).toBe(false)
  })

  it('false when the payer is unknown, even against an unknown creditor', () => {
    expect(payerKeepsShare(null, null)).toBe(false)
    expect(payerKeepsShare(undefined, undefined)).toBe(false)
    expect(payerKeepsShare(null, 'u1')).toBe(false)
  })
})

describe('isRetainedShareIou', () => {
  const iou = (type: string, fundingSource: string | null = null) => ({ type, fundingSource })

  it('a row booked settled-by-retention is retained whatever the payer', () => {
    expect(RETAINED_SHARE_FUNDING_SOURCE).toBe('RETAINED')
    expect(isRetainedShareIou(iou('DROP_PENDING_PAYOUT', 'RETAINED'), 'drop', null, true)).toBe(
      true,
    )
  })

  it.each(['DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT'])(
    'an old open %s to the payer is retained; to anyone else it is not',
    (type) => {
      expect(isRetainedShareIou(iou(type), 'drop', 'drop', false)).toBe(true)
      expect(isRetainedShareIou(iou(type), 'drop', 'senior', false)).toBe(false)
      expect(isRetainedShareIou(iou(type), 'drop', null, false)).toBe(false)
    },
  )

  it.each(['DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT'])(
    'an open %s to the payer next to a retained sibling is the payable remainder',
    (type) => {
      expect(isRetainedShareIou(iou(type), 'drop', 'drop', true)).toBe(false)
    },
  )

  it('a row of any other type is never retained by the payer rule', () => {
    expect(isRetainedShareIou(iou('PAYOUT_DROP'), 'drop', 'drop', false)).toBe(false)
    expect(isRetainedShareIou(iou('SENIOR_INCOME', 'COMPANY_ACCOUNT'), 'drop', 'drop', false)).toBe(
      false,
    )
  })
})

describe('splitPayerIou', () => {
  it('no kept amount (snapshot path): the whole IOU is retained', () => {
    expect(splitPayerIou(400, null)).toEqual({ retained: 400, open: 0 })
    expect(splitPayerIou(400, undefined)).toEqual({ retained: 400, open: 0 })
  })

  it('kept less than the IOU (legacy share raised 26 -> 40 on $1000): 260 retained, 140 open', () => {
    expect(splitPayerIou(400, 260)).toEqual({ retained: 260, open: 140 })
  })

  it('kept equal to the IOU: one retained part, nothing open', () => {
    expect(splitPayerIou(260, 260)).toEqual({ retained: 260, open: 0 })
  })

  it('kept more than the IOU (share lowered): retains only the IOU amount', () => {
    expect(splitPayerIou(260, 400)).toEqual({ retained: 260, open: 0 })
  })

  it('kept nothing (or a negative figure): retains 0 and leaves the whole IOU open', () => {
    expect(splitPayerIou(400, 0)).toEqual({ retained: 0, open: 400 })
    expect(splitPayerIou(400, -5)).toEqual({ retained: 0, open: 400 })
  })

  it('works in minor units: no float drift on the remainder', () => {
    expect(splitPayerIou(0.3, 0.1)).toEqual({ retained: 0.1, open: 0.2 })
    expect(splitPayerIou(333.343334, 333.333333)).toEqual({ retained: 333.333333, open: 0.010001 })
  })

  it('SO-1: kept short of the IOU by less than one cent (rounding dust): the whole IOU is retained', () => {
    expect(splitPayerIou(333.333334, 333.333333)).toEqual({ retained: 333.333334, open: 0 })
    expect(splitPayerIou(260.009999, 260)).toEqual({ retained: 260.009999, open: 0 })
  })

  it('SO-1: kept short by exactly one cent or more: the remainder stays open', () => {
    expect(splitPayerIou(260.01, 260)).toEqual({ retained: 260, open: 0.01 })
  })

  it('SO-1: an IOU below one cent with nothing kept is retained whole, never left open as dust', () => {
    expect(splitPayerIou(0.009999, 0)).toEqual({ retained: 0.009999, open: 0 })
  })
})

describe('splitPayerIou — exact (the batch tolerance was already applied)', () => {
  it('splits at the kept amount even when the shortfall is under one cent', () => {
    expect(splitPayerIou(100, 99.995, true)).toEqual({ retained: 99.995, open: 0.005 })
    expect(splitPayerIou(0.009999, 0, true)).toEqual({ retained: 0, open: 0.009999 })
  })

  it('still clamps: never more than the IOU, never negative', () => {
    expect(splitPayerIou(260, 400, true)).toEqual({ retained: 260, open: 0 })
    expect(splitPayerIou(260, 260, true)).toEqual({ retained: 260, open: 0 })
    expect(splitPayerIou(400, -5, true)).toEqual({ retained: 0, open: 400 })
  })

  it('no kept amount: the whole IOU is retained', () => {
    expect(splitPayerIou(400, null, true)).toEqual({ retained: 400, open: 0 })
  })
})

describe('payerKeptBudgetMinor (SO-1 round 3: the dust tolerance once per batch)', () => {
  const cent = MONEY_SCALE / 100
  it('a shortfall under one cent is dust: null (retain every group whole)', () => {
    expect(payerKeptBudgetMinor(100_004_000, 99_995_000)).toBeNull()
    expect(payerKeptBudgetMinor(cent - 1, 0)).toBeNull()
    expect(payerKeptBudgetMinor(100, 100)).toBeNull()
  })

  it('kept more than the IOU total: null (retain every group whole)', () => {
    expect(payerKeptBudgetMinor(100, 500)).toBeNull()
  })

  it('a shortfall of exactly one cent or more: the kept budget to spend exactly', () => {
    expect(payerKeptBudgetMinor(100_005_000, 99_995_000)).toBe(99_995_000)
    expect(payerKeptBudgetMinor(cent, 0)).toBe(0)
  })

  it('a negative kept figure is clamped to a zero budget', () => {
    expect(payerKeptBudgetMinor(400_000_000, -5)).toBe(0)
  })
})

describe('assertNotRetainedShareIou', () => {
  const dialect = new PgDialect()
  const params = (where: SQL) => dialect.sqlToQuery(where).params

  function db(opts: {
    tx: Record<string, unknown> | undefined
    obligation?: Record<string, unknown> | undefined
    payouts?: Record<string, { seniorId: string; createdAt?: unknown }>
    sibling?: boolean
    linkedIncomeTypes?: string[]
  }) {
    const payoutFind = vi.fn(async ({ where }: { where: SQL }) => {
      const [id] = params(where)
      const payout = opts.payouts?.[String(id)]
      return payout && { id, ...payout }
    })
    const obligationFind = vi.fn(async () => opts.obligation)
    const txFind = vi.fn(async ({ columns }: { columns: Record<string, boolean> }) =>
      'type' in columns ? opts.tx : opts.sibling ? { id: 'retained-part' } : undefined,
    )
    const linkedFind = vi.fn(async () =>
      (opts.linkedIncomeTypes ?? ['SENIOR_INCOME']).map((type) => ({ type })),
    )
    return {
      handle: {
        query: {
          transactions: { findFirst: txFind, findMany: linkedFind },
          pendingObligations: { findFirst: obligationFind },
          payoutRequests: { findFirst: payoutFind },
        },
      } as unknown as DatabaseService['db'],
      txFind,
      obligationFind,
      payoutFind,
      linkedFind,
    }
  }
  const openDropIou = {
    type: 'DROP_PENDING_PAYOUT',
    recipientId: 'drop',
    receiverId: 'drop',
    fundingSource: null,
    payoutRequestId: 'pr-tx',
  }
  const dropPaid = { 'pr-tx': { seniorId: 'drop' }, 'pr-ob': { seniorId: 'drop' } }
  const refusal = expect.objectContaining({
    status: 400,
    response: expect.objectContaining({ code: CODE, statusCode: 400 }),
  })

  it('refuses a row booked settled-by-retention', async () => {
    const { handle } = db({
      tx: { ...openDropIou, fundingSource: 'RETAINED', payoutRequestId: null },
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
  })

  it('refuses an old open IOU whose creditor paid the payout (no retained sibling)', async () => {
    const { handle, txFind } = db({
      tx: openDropIou,
      obligation: { creditorUserId: 'drop', payoutRequestId: 'pr-tx' },
      payouts: dropPaid,
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
    const siblingWhere = (txFind.mock.calls[1]?.[0] as { where: SQL }).where
    expect(params(siblingWhere)).toEqual([
      'pr-tx',
      'DROP_PENDING_PAYOUT',
      'drop',
      'RETAINED',
      'iou',
      'iou',
    ])
  })

  it('SO-2 + soft delete: the sibling must be live and booked in the same transaction as the IOU', async () => {
    const { handle, txFind } = db({ tx: openDropIou, payouts: dropPaid })
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
    const siblingSql = dialect
      .sqlToQuery((txFind.mock.calls[1]?.[0] as { where: SQL }).where)
      .sql.replace(/\s+/g, ' ')
    expect(siblingSql).toContain('"deleted_at" is null')
    expect(siblingSql).toMatch(
      /"created_at" = \(select created_at from "transactions" where id = \$\d+\)/,
    )
  })

  it('passes the open remainder of a split payer IOU (a retained sibling exists)', async () => {
    const { handle } = db({ tx: openDropIou, payouts: dropPaid, sibling: true })
    await expect(assertNotRetainedShareIou(handle, 'iou')).resolves.toBeUndefined()
  })

  it('reads only the columns the predicate needs (no money fields, no PII)', async () => {
    const { handle, txFind, obligationFind, payoutFind } = db({
      tx: openDropIou,
      payouts: dropPaid,
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
    expect(txFind).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        columns: {
          type: true,
          recipientId: true,
          receiverId: true,
          fundingSource: true,
          payoutRequestId: true,
        },
      }),
    )
    expect(txFind).toHaveBeenNthCalledWith(2, expect.objectContaining({ columns: { id: true } }))
    expect(obligationFind).toHaveBeenCalledWith(
      expect.objectContaining({ columns: { creditorUserId: true, payoutRequestId: true } }),
    )
    expect(params((obligationFind.mock.calls[0] as unknown as [{ where: SQL }])[0].where)).toEqual([
      'iou',
    ])
    expect(payoutFind).toHaveBeenCalledWith(
      expect.objectContaining({ columns: { id: true, seniorId: true, createdAt: true } }),
    )
  })

  it("payer: the IOU's own payout link first", async () => {
    const { handle } = db({
      tx: openDropIou,
      obligation: { creditorUserId: 'drop', payoutRequestId: 'pr-ob' },
      payouts: { 'pr-tx': { seniorId: 'drop' }, 'pr-ob': { seniorId: 'senior' } },
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
  })

  it("payer: the obligation's link when the IOU's own link was reset", async () => {
    const { handle } = db({
      tx: { ...openDropIou, payoutRequestId: null },
      obligation: { creditorUserId: 'drop', payoutRequestId: 'pr-ob' },
      payouts: dropPaid,
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
  })

  it("creditor: the obligation's creditor first, then the row's recipient, then its receiver", async () => {
    const noIds = { ...openDropIou, recipientId: null, receiverId: null }
    await expect(
      assertNotRetainedShareIou(
        db({
          tx: noIds,
          obligation: { creditorUserId: 'drop', payoutRequestId: null },
          payouts: dropPaid,
        }).handle,
        'iou',
      ),
    ).rejects.toEqual(refusal)
    await expect(
      assertNotRetainedShareIou(
        db({
          tx: openDropIou,
          obligation: { creditorUserId: 'senior', payoutRequestId: null },
          payouts: dropPaid,
        }).handle,
        'iou',
      ),
    ).resolves.toBeUndefined()
    await expect(
      assertNotRetainedShareIou(
        db({ tx: { ...openDropIou, receiverId: 'senior' }, payouts: dropPaid }).handle,
        'iou',
      ),
    ).rejects.toEqual(refusal)
    await expect(
      assertNotRetainedShareIou(
        db({ tx: { ...noIds, receiverId: 'drop' }, payouts: dropPaid }).handle,
        'iou',
      ),
    ).rejects.toEqual(refusal)
  })

  it('passes an IOU owed to someone other than the payer, without a sibling read', async () => {
    const { handle, txFind } = db({
      tx: openDropIou,
      payouts: { 'pr-tx': { seniorId: 'senior' } },
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).resolves.toBeUndefined()
    expect(txFind).toHaveBeenCalledTimes(1)
  })

  it('fail-open: passes when no payout link is left (payer unknown) without reading a payout', async () => {
    const { handle, payoutFind, txFind } = db({
      tx: { ...openDropIou, payoutRequestId: null },
      obligation: { creditorUserId: 'drop', payoutRequestId: null },
      payouts: dropPaid,
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).resolves.toBeUndefined()
    expect(payoutFind).not.toHaveBeenCalled()
    expect(txFind).toHaveBeenCalledTimes(1)
  })

  it('passes when neither the obligation nor the row names a creditor', async () => {
    const { handle, txFind } = db({
      tx: { ...openDropIou, recipientId: null, receiverId: null },
      payouts: dropPaid,
    })
    await expect(assertNotRetainedShareIou(handle, 'iou')).resolves.toBeUndefined()
    expect(txFind).toHaveBeenCalledTimes(1)
  })

  it('passes an obligation without a source transaction without reading anything', async () => {
    const { handle, txFind, payoutFind } = db({ tx: openDropIou, payouts: dropPaid })
    await expect(assertNotRetainedShareIou(handle, null)).resolves.toBeUndefined()
    expect(txFind).not.toHaveBeenCalled()
    expect(payoutFind).not.toHaveBeenCalled()
  })

  it('passes an unknown source transaction (the caller answers 404)', async () => {
    const { handle, payoutFind, obligationFind } = db({ tx: undefined, payouts: dropPaid })
    await expect(assertNotRetainedShareIou(handle, 'missing')).resolves.toBeUndefined()
    expect(obligationFind).not.toHaveBeenCalled()
    expect(payoutFind).not.toHaveBeenCalled()
  })

  // Owner decision 2026-12-05: the HIGH-1 lift needs POSITIVE proof (fail-closed).
  describe('isSeniorPaidIou', () => {
    const afterCutoff = new Date('2026-12-01T00:00:00Z')
    const seniorPaid = {
      'pr-tx': { seniorId: 'senior', createdAt: afterCutoff },
      'pr-ob': { seniorId: 'senior', createdAt: afterCutoff },
    }
    const dropObligation = { creditorUserId: 'drop', payoutRequestId: 'pr-tx' }

    it('true when a senior paid the payout of a drop IOU, reading the batch of that payout', async () => {
      const { handle, linkedFind } = db({
        tx: openDropIou,
        obligation: dropObligation,
        payouts: seniorPaid,
        linkedIncomeTypes: ['SENIOR_INCOME', 'DROP_PENDING_PAYOUT'],
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(true)
      const { where, columns } = linkedFind.mock.calls[0]![0] as { where: SQL; columns: unknown }
      expect(params(where)).toEqual(['pr-tx'])
      expect(columns).toEqual({ type: true })
    })

    it.each([
      ['a DROP batch whose creditor is another drop (the project drop changed)', ['DROP_INCOME']],
      ['a batch mixing drop and senior incomes', ['SENIOR_INCOME', 'DROP_INCOME']],
      ['a payout with no senior income linked', ['DROP_PENDING_PAYOUT']],
      ['a payout with nothing linked', []],
    ])('false for %s', async (_label, linkedIncomeTypes) => {
      const { handle } = db({
        tx: openDropIou,
        obligation: dropObligation,
        payouts: seniorPaid,
        linkedIncomeTypes,
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
    })

    it('true via the obligation copy of the payout link (the settle reset nulls the row link)', async () => {
      const { handle } = db({
        tx: { ...openDropIou, payoutRequestId: null },
        obligation: { creditorUserId: 'drop', payoutRequestId: 'pr-ob' },
        payouts: { 'pr-ob': { seniorId: 'senior', createdAt: afterCutoff } },
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(true)
    })

    // SR-M-1 (owner decision 2026-12-06): the lift is fail-closed by the payout's creation date.
    it('the cutoff is 2026-11-01T00:00:00Z', () => {
      expect(SENIOR_PAID_LIFT_CUTOFF.toISOString()).toBe('2026-11-01T00:00:00.000Z')
    })

    it('true for a payout created exactly at the cutoff', async () => {
      const { handle } = db({
        tx: openDropIou,
        obligation: dropObligation,
        payouts: { 'pr-tx': { seniorId: 'senior', createdAt: new Date(SENIOR_PAID_LIFT_CUTOFF) } },
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(true)
    })

    it.each([
      ['created 1 ms before the cutoff', new Date(SENIOR_PAID_LIFT_CUTOFF.getTime() - 1)],
      ['created long before the cutoff (legacy batch)', new Date('2026-07-27T00:00:00Z')],
      ['with a null creation date', null],
      ['with no creation date read', undefined],
      ['with an invalid creation date', new Date('not a date')],
      ['with a creation date that is not a Date', '2026-12-01T00:00:00Z'],
    ])(
      'false, without reading the batch, for a senior-paid payout %s',
      async (_label, createdAt) => {
        const { handle, linkedFind } = db({
          tx: openDropIou,
          obligation: dropObligation,
          payouts: { 'pr-tx': { seniorId: 'senior', createdAt } },
        })
        await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
        expect(linkedFind).not.toHaveBeenCalled()
      },
    )

    it('false when the drop paid its own payout, without reading the batch', async () => {
      const { handle, linkedFind } = db({
        tx: openDropIou,
        obligation: dropObligation,
        payouts: dropPaid,
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
      expect(linkedFind).not.toHaveBeenCalled()
    })

    it('false when the obligation creditor is the payer, whatever the row recipient', async () => {
      const { handle } = db({
        tx: openDropIou,
        obligation: { creditorUserId: 'senior', payoutRequestId: 'pr-tx' },
        payouts: seniorPaid,
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
    })

    it('false when no payout link is left (payer unknown), without reading a payout', async () => {
      const { handle, payoutFind } = db({
        tx: { ...openDropIou, payoutRequestId: null },
        obligation: { creditorUserId: 'drop', payoutRequestId: null },
        payouts: seniorPaid,
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
      expect(payoutFind).not.toHaveBeenCalled()
    })

    it('false when the linked payout request no longer exists', async () => {
      const { handle } = db({ tx: openDropIou, obligation: dropObligation, payouts: {} })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
    })

    it('false when the payout request records no payer', async () => {
      const { handle } = db({
        tx: openDropIou,
        obligation: dropObligation,
        payouts: { 'pr-tx': { seniorId: null as unknown as string } },
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
    })

    it('false when no creditor is named anywhere', async () => {
      const { handle } = db({
        tx: { ...openDropIou, recipientId: null, receiverId: null },
        payouts: seniorPaid,
      })
      await expect(isSeniorPaidIou(handle, 'iou')).resolves.toBe(false)
    })

    it('false for an unknown source transaction or none, reading no payout', async () => {
      const { handle, payoutFind, txFind } = db({ tx: undefined, payouts: seniorPaid })
      await expect(isSeniorPaidIou(handle, 'missing')).resolves.toBe(false)
      await expect(isSeniorPaidIou(handle, null)).resolves.toBe(false)
      expect(txFind).toHaveBeenCalledTimes(1)
      expect(payoutFind).not.toHaveBeenCalled()
    })
  })
})
