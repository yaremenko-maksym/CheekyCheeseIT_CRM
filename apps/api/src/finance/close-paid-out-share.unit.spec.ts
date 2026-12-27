import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'

import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { amountSnapshotPredicates, textSnapshotPredicates } from './close-paid-out-share.util'
import { settledObligationNote } from './pending-settlement-tx.util'
import { pendingObligations, transactions } from '../database/schema'

/**
 * Owner decision 2026-12-25: a direct edit that leaves nothing to pay closes the share. Driven
 * through `adminUpdateTransaction` with a double, because the mutation gate cannot run
 * `direct-edit-close.integration.spec.ts`. The shared close write itself is pinned statement by
 * statement in `edit-cascade-apply.unit.spec.ts` (audit H).
 */

const ADMIN: SessionUser = {
  id: '11111111-0000-4000-aa00-000000000001',
  email: 'direct-close-unit-admin@test.spec',
  displayName: 'Admin A',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}
const SHARE = '22222222-0000-4000-bb00-000000000001'
const OBLIGATION = '44444444-0000-4000-8d00-000000000001'

/** A share a cascade reopened: 260 paid, 520 now owed in total. */
const reopenedShare = (over: Record<string, unknown> = {}) => ({
  id: SHARE,
  type: 'SENIOR_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  amount: '520.000000',
  currency: 'USDT',
  settledAmount: '260.000000',
  settledCurrency: 'USDT',
  seniorSharePercent: 26,
  dropSharePercent: null,
  payoutRequestId: null,
  deletedAt: null,
  originalAmount: null,
  originalCurrency: null,
  exchangeRate: null,
  receiverLabel: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  receiverId: null,
  salaryMonth: null,
  notes: null,
  ...over,
})

const openObligation = (over: Record<string, unknown> = {}) => ({
  id: OBLIGATION,
  status: 'PENDING',
  currency: 'USDT',
  ...over,
})

interface Update {
  table: 'pending_obligations' | 'transactions'
  set: Record<string, unknown>
  sql: string
  params: unknown[]
  columns: string[]
}

function compile(clause: unknown): { sql: string; params: unknown[] } {
  const { sql, params } = new PgDialect().sqlToQuery(clause as SQL)
  return { sql, params }
}

/** The database as far as a direct edit sees it: an UPDATE returns the row it wrote. */
function setup(
  row: Record<string, unknown>,
  obligation: Record<string, unknown> | null = openObligation(),
) {
  const updates: Update[] = []
  const journal: Array<Record<string, unknown>> = []
  const dbtx = {
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (clause: unknown) => ({
          returning: (columns: Record<string, unknown>) => {
            updates.push({
              table: table === pendingObligations ? 'pending_obligations' : 'transactions',
              set,
              ...compile(clause),
              columns: Object.keys(columns),
            })
            if (table === pendingObligations) return Promise.resolve(obligation ? [obligation] : [])
            return Promise.resolve(table === transactions ? [{ ...row, ...set }] : [])
          },
        }),
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        journal.push(values)
        return Promise.resolve()
      },
    }),
  }
  const voidAndReissue = vi.fn().mockResolvedValue('NOT_NEEDED')
  const notify = vi.fn()
  const svc = makeTransactionsService({
    db: {
      db: {
        query: { transactions: { findFirst: () => Promise.resolve(row) } },
        transaction: (run: (tx: typeof dbtx) => Promise<unknown>) => run(dbtx),
      },
    } as never,
    invoicesService: { voidAndReissueInvoiceForAmountEdit: voidAndReissue } as never,
    notificationsService: {
      create: notify,
      createInTx: notify,
      createManyInTx: notify,
      emitInTx: notify,
    } as never,
  })
  vi.spyOn(svc, 'findOne').mockResolvedValue({ id: SHARE } as never)
  const edit = (data: Parameters<typeof svc.adminUpdateTransaction>[1], user = ADMIN) =>
    svc.adminUpdateTransaction(SHARE, data, user)
  const closes = () => journal.filter((entry) => entry['action'] === 'CASCADE_CLOSE')
  return { edit, updates, journal, closes, voidAndReissue, notify }
}

beforeEach(() => vi.restoreAllMocks())

describe('a direct edit that leaves nothing to pay closes the share', () => {
  it('syncs the obligation, writes the row, then closes both, in the settle lock order', async () => {
    const { edit, updates, voidAndReissue } = setup(reopenedShare())
    await edit({ amount: 260 })

    expect(updates.map(({ table, set }) => [table, set['status'], set['amount']])).toEqual([
      ['pending_obligations', undefined, '260'],
      ['transactions', undefined, '260'],
      ['pending_obligations', 'PAID', '260'],
      ['transactions', 'PAID', '260'],
    ])
    const [sync, write, , closed] = updates
    expect(sync).toMatchObject({
      sql: '("pending_obligations"."source_transaction_id" = $1 and "pending_obligations"."status" = $2)',
      params: [SHARE, 'PENDING'],
      columns: ['id', 'status', 'currency'],
    })
    expect(sync!.set['updatedAt']).toBeInstanceOf(Date)
    expect(write!.columns).toEqual([
      'id',
      'type',
      'amount',
      'currency',
      'settledAmount',
      'settledCurrency',
      'seniorSharePercent',
      'dropSharePercent',
      'notes',
    ])
    expect(closed!.set).toMatchObject({ type: 'SENIOR_INCOME', settledSharePercent: 26 })
    // The closed row's own invoice is re-issued, as after a cascade close.
    expect(voidAndReissue).toHaveBeenCalledTimes(1)
    expect(voidAndReissue.mock.calls[0]![0]).toBe(SHARE)
  })

  it('journals the close as caused by the edited row itself, after the amount change', async () => {
    const { edit, journal } = setup(reopenedShare())
    await edit({ amount: 100 })

    expect(journal.map(({ action }) => action)).toEqual([
      'AMOUNT_OR_RECEIVER_CHANGE',
      'CASCADE_CLOSE',
    ])
    expect(journal[1]).toEqual({
      actorId: ADMIN.id,
      targetId: SHARE,
      action: 'CASCADE_CLOSE',
      metadata: {
        obligationId: OBLIGATION,
        causedBy: SHARE,
        directEdit: true,
        settledAmount: 260,
        sharePercent: 26,
        before: {
          amount: 520,
          type: 'SENIOR_PENDING_PAYOUT',
          status: 'PENDING_PAYMENT',
          originalAmount: null,
          originalCurrency: null,
          exchangeRate: null,
        },
        after: { amount: 260, type: 'SENIOR_INCOME', status: 'PAID' },
      },
    })
  })

  it('names the real person behind an impersonated session', async () => {
    const { edit, closes } = setup(reopenedShare())
    await edit({ amount: 260 }, { ...ADMIN, impersonatorId: 'real-admin' } as SessionUser)
    expect(closes()[0]!['actorId']).toBe('real-admin')
  })

  it('a drop share closes with its own percent, and the payment facts it had are on record', async () => {
    const { edit, updates, closes } = setup(
      reopenedShare({
        type: 'DROP_PENDING_PAYOUT',
        seniorSharePercent: null,
        dropSharePercent: 5,
        originalAmount: '520.000000',
        originalCurrency: 'USDT',
        exchangeRate: '1.00000000',
      }),
    )
    await edit({ amount: 260 })
    expect(updates[3]!.set).toMatchObject({ type: 'PAYOUT_DROP', settledSharePercent: 5 })
    expect(closes()[0]!['metadata']).toMatchObject({
      sharePercent: 5,
      before: { originalAmount: 520, originalCurrency: 'USDT', exchangeRate: '1.00000000' },
    })
  })
})

describe('the note of a share a direct edit closes', () => {
  const REOPEN_NOTE = 'written by the reopen'
  const closedNote = async (
    before: string | null,
    data: Parameters<ReturnType<typeof setup>['edit']>[0],
  ) => {
    const { edit, updates, closes } = setup(reopenedShare({ notes: before }))
    await edit({ amount: 260, ...data })
    expect(closes()).toHaveLength(1)
    return updates[3]!.set['notes']
  }

  it('is the one typed in the same edit', async () => {
    expect(await closedNote(REOPEN_NOTE, { notes: 'typed' })).toBe('typed')
    expect(await closedNote(null, { notes: 'typed' })).toBe('typed')
  })

  // A request may carry the stored note back unchanged, as the edit form did with every save
  // before it sent only the changed fields. An unchanged note is not a typed one.
  it.each<[string, string | null, Parameters<ReturnType<typeof setup>['edit']>[0]]>([
    ['no note was sent', REOPEN_NOTE, {}],
    ['the stored note came back unchanged', REOPEN_NOTE, { notes: REOPEN_NOTE }],
    ['the note was cleared', REOPEN_NOTE, { notes: null }],
    ['the note was emptied', REOPEN_NOTE, { notes: ' ' }],
  ])('is the settle note when %s', async (_label, before, data) => {
    expect(await closedNote(before, data)).toBe(settledObligationNote(false, OBLIGATION))
  })
})

describe('a direct edit leaves the share open', () => {
  it.each<
    [
      string,
      Record<string, unknown>,
      Record<string, unknown>,
      Parameters<ReturnType<typeof setup>['edit']>[0],
    ]
  >([
    ['one minor unit is left to pay', {}, openObligation(), { amount: 260.000001 }],
    ['nothing was ever paid', { settledAmount: null }, openObligation(), { amount: 260 }],
  ])('when %s', async (_label, row, obligation, data) => {
    const { edit, updates, closes, voidAndReissue } = setup(reopenedShare(row), obligation)
    await edit(data)
    // The two copies of the amount still move together.
    expect(updates.map(({ table, set }) => [table, set['amount']])).toEqual([
      ['pending_obligations', String(data.amount)],
      ['transactions', String(data.amount)],
    ])
    expect(closes()).toEqual([])
    expect(voidAndReissue).not.toHaveBeenCalled()
  })

  it('when no open obligation stands behind the row', async () => {
    const { edit, updates, closes } = setup(reopenedShare(), null)
    await edit({ amount: 260 })
    expect(updates).toHaveLength(2)
    expect(closes()).toEqual([])
  })

  it.each<[string, Parameters<ReturnType<typeof setup>['edit']>[0]]>([
    ['only the note changes', { notes: 'a note' }],
    ['the same amount is sent again', { amount: 260 }],
  ])('when %s, even with nothing left to pay', async (_label, data) => {
    const { edit, updates, closes } = setup(reopenedShare({ amount: '260.000000' }))
    await edit(data)
    expect(updates.map(({ table }) => table)).toEqual(['transactions'])
    expect(closes()).toEqual([])
  })
})

type Edit = Parameters<ReturnType<typeof setup>['edit']>[0]

describe('a direct edit of a share whose currencies differ', () => {
  const pair = (settledCurrency: string, currency: string) => ({
    code: 'FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE',
    params: { settledCurrency, currency },
  })

  it.each<[string, Record<string, unknown>, Edit, Record<string, unknown>]>([
    ['the amount moves', { settledCurrency: 'USD' }, { amount: 300 }, pair('USD', 'USDT')],
    [
      'the paid currency is unknown',
      { settledCurrency: null },
      { amount: 260 },
      pair('UNKNOWN', 'USDT'),
    ],
    ['only the currency moves', {}, { currency: 'USD' }, pair('USDT', 'USD')],
    ['both move', {}, { amount: 260, currency: 'USD' }, pair('USDT', 'USD')],
  ])(
    'paid in another currency is refused before any write: %s',
    async (_l, row, data, response) => {
      const { edit, updates, journal, notify } = setup(reopenedShare(row))
      await expect(edit(data)).rejects.toMatchObject({ status: 400, response })
      expect(updates).toEqual([])
      expect(journal).toEqual([])
      expect(notify).not.toHaveBeenCalled()
    },
  )

  it.each<[string, Record<string, unknown>, Record<string, unknown>, Edit, string]>([
    ['the amount moves', {}, { currency: 'USD' }, { amount: 260 }, 'obligation=USD, row=USDT'],
    [
      'the currency moves',
      { settledAmount: null },
      {},
      { currency: 'USD' },
      'obligation=USDT, row=USD',
    ],
  ])(
    'an obligation in another currency is refused before the row is written: %s',
    async (_l, row, obligation, data, currencies) => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const { edit, updates, journal, notify } = setup(
        reopenedShare(row),
        openObligation(obligation),
      )
      await expect(edit(data)).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH' },
      })
      expect(updates.map(({ table }) => table)).toEqual(['pending_obligations'])
      expect(journal).toEqual([])
      expect(notify).not.toHaveBeenCalled()
      expect(warn.mock.calls).toEqual([
        [`Direct edit of ${SHARE}: obligation currency mismatch (${currencies})`],
      ])
    },
  )

  it('locks the obligation without touching its amount when only the currency goes back', async () => {
    const { edit, updates, closes } = setup(
      reopenedShare({ currency: 'USD', amount: '260.000000' }),
    )
    await edit({ currency: 'USDT', amount: 260 })
    expect(updates.map(({ table, set }) => [table, Object.keys(set)])).toEqual([
      ['pending_obligations', ['updatedAt']],
      ['transactions', ['currency', 'updatedAt']],
    ])
    expect(closes()).toEqual([])
  })

  it('writes only the note when the stored amount and currency come back with it', async () => {
    const { edit, updates, journal } = setup(
      reopenedShare({ settledCurrency: 'USD', amount: '100.000000' }),
    )
    await edit({ amount: 100, currency: 'USDT', notes: 'a note' })
    expect(updates.map(({ table, set }) => [table, Object.keys(set)])).toEqual([
      ['transactions', ['notes', 'updatedAt']],
    ])
    expect(journal).toEqual([])
  })

  it('leaves a row with no open obligation free to change its currency', async () => {
    const { edit, updates } = setup(reopenedShare({ settledAmount: null }), null)
    await edit({ currency: 'USD' })
    expect(updates[1]!.set).toMatchObject({ currency: 'USD' })
  })
})

describe('the amount and currency snapshot an edit of either is bound to', () => {
  const READ = [
    { sql: '"transactions"."amount" = $1', params: ['520.000000'] },
    { sql: '"transactions"."currency" = $1', params: ['USDT'] },
  ]

  it.each<[string, boolean, boolean, typeof READ]>([
    ['the amount changes', true, false, READ],
    ['the currency changes', false, true, READ],
    ['neither changes', false, false, []],
  ])('when %s', (_label, amountChanged, currencyChanged, expected) => {
    const tx = { amount: '520.000000', currency: 'USDT' as const }
    const predicates = amountSnapshotPredicates(tx, { amountChanged, currencyChanged })
    expect(predicates.map(compile)).toEqual(expected)
  })

  const NOTES = { sql: '"transactions"."notes" IS NOT DISTINCT FROM $1', params: ['read'] }
  const LABEL = { sql: '"transactions"."receiver_label" IS NOT DISTINCT FROM $1', params: [null] }

  it.each<[string, boolean, boolean, unknown[]]>([
    ['the notes change', true, false, [NOTES]],
    ['the label changes', false, true, [LABEL]],
    ['both change', true, true, [NOTES, LABEL]],
    ['neither changes', false, false, []],
  ])(
    'binds each text on its own when %s',
    (_label, notesChanged, receiverLabelChanged, expected) => {
      const tx = { notes: 'read', receiverLabel: null }
      const predicates = textSnapshotPredicates(tx, { notesChanged, receiverLabelChanged })
      expect(predicates.map(compile)).toEqual(expected)
    },
  )

  const bound = ({ sql, params }: Update) => [
    sql.includes('"transactions"."amount" = $') && params.includes('520.000000'),
    sql.includes('"transactions"."currency" = $') && params.includes('USD'),
  ]

  // The row is read in USD, so a predicate on the currency being written would not match.
  it.each<[string, Edit, boolean]>([
    ['an amount', { amount: 300 }, true],
    ['a currency', { currency: 'USDT' }, true],
    ['a note with the figures it read', { amount: 520, currency: 'USD', notes: 'n' }, false],
  ])('the UPDATE of a row without an obligation, writing %s', async (_label, data, expected) => {
    const read = { currency: 'USD', settledAmount: null, settledCurrency: null }
    const { edit, updates } = setup(reopenedShare(read), null)
    await edit(data)
    expect(bound(updates.at(-1)!)).toEqual([expected, expected])
  })

  it('the UPDATE of an edit that closes the share', async () => {
    const { edit, updates } = setup(reopenedShare())
    await edit({ amount: 260 })
    expect(updates[1]!.sql).toContain('"transactions"."amount" = $')
    expect(updates[1]!.params).toContain('520.000000')
  })
})
