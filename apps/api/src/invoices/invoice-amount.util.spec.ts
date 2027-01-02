import '../test/__test-helpers__/stub-heavy-packages'
import { describe, expect, it } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { documentAmountOf, loadPayoutAggregates } from './invoice-amount.util'

const payout = { type: 'PAYOUT' as const, amount: '740.000000', currency: 'USDT' as const }
const salary = { type: 'SALARY' as const, amount: '20.000000', currency: 'UAH' as const }
const aggregate = { amount: '1000.000000', currency: 'USD' as const }

describe('documentAmountOf', () => {
  it('the signed amount wins over the incomes and the row', () => {
    const signed = { amountSnapshot: '900.000000', currencySnapshot: 'EUR' }
    const expected = { amount: '900.000000', currency: 'EUR' }
    expect(documentAmountOf(payout, signed, aggregate)).toEqual(expected)
    expect(documentAmountOf(salary, signed, undefined)).toEqual(expected)
  })

  it('a signed amount without a signed currency takes the currency of the row', () => {
    const signed = { amountSnapshot: '900.000000', currencySnapshot: null }
    expect(documentAmountOf(salary, signed, undefined)).toEqual({
      amount: '900.000000',
      currency: 'UAH',
    })
  })

  it.each([undefined, { amountSnapshot: null, currencySnapshot: null }])(
    'without a signed amount (%j) a payout takes the incomes, any other row its own amount',
    (signature) => {
      expect(documentAmountOf(payout, signature, aggregate)).toEqual(aggregate)
      expect(documentAmountOf(salary, signature, undefined)).toEqual({
        amount: '20.000000',
        currency: 'UAH',
      })
    },
  )

  it('a payout with neither has no amount, never its payable', () => {
    expect(documentAmountOf(payout, undefined, undefined)).toBeNull()
  })
})

describe('loadPayoutAggregates', () => {
  function fakeDb(rows: unknown[]) {
    const wheres: SQL[] = []
    const db = {
      select: () => ({
        from: () => ({
          where: (condition: SQL) => {
            wheres.push(condition)
            return { orderBy: () => Promise.resolve(rows) }
          },
        }),
      }),
    } as unknown as DatabaseService['db']
    return { db, wheres }
  }

  const unsigned = { amountSnapshot: null }
  const income = (payoutRequestId: string, amount: string, currency: string) => ({
    payoutRequestId,
    amount,
    currency,
  })

  it('reads the incomes of every payout at once and sums them per payout', async () => {
    const { db, wheres } = fakeDb([
      income('r1', '1000.1', 'USD'),
      income('r2', '7', 'EUR'),
      income('r1', '500.2', 'USD'),
    ])
    const aggregates = await loadPayoutAggregates(db, [
      { type: 'PAYOUT', payoutRequestId: 'r1', ...unsigned },
      { type: 'PAYOUT', payoutRequestId: 'r2', ...unsigned },
    ])
    expect([...aggregates]).toEqual([
      ['r1', { amount: '1500.300000', currency: 'USD', currencies: ['USD'] }],
      ['r2', { amount: '7.000000', currency: 'EUR', currencies: ['EUR'] }],
    ])
    expect(wheres).toHaveLength(1)
    expect(new PgDialect().sqlToQuery(wheres[0]!).params.slice(0, 2)).toEqual(['r1', 'r2'])
  })

  it('mixed currencies: the blind sum, the currency of the first income, every currency named', async () => {
    const { db } = fakeDb([income('r1', '1000', 'USD'), income('r1', '500', 'EUR')])
    const aggregates = await loadPayoutAggregates(db, [
      { type: 'PAYOUT', payoutRequestId: 'r1', ...unsigned },
    ])
    expect(aggregates.get('r1')).toEqual({
      amount: '1500.000000',
      currency: 'USD',
      currencies: ['EUR', 'USD'],
    })
  })

  it('asks nothing when no row needs the incomes', async () => {
    const { db, wheres } = fakeDb([])
    const aggregates = await loadPayoutAggregates(db, [
      { type: 'PAYOUT', payoutRequestId: 'signed', amountSnapshot: '1' },
      { type: 'PAYOUT', payoutRequestId: null, ...unsigned },
      { type: 'SENIOR_INCOME', payoutRequestId: 'linked', ...unsigned },
    ])
    expect(aggregates.size).toBe(0)
    expect(wheres).toHaveLength(0)
  })
})
