/** §3.5 sign by the viewer's side, R4-09 ink, §3.1 Kyiv-day groups (M12). */
import { describe, expect, it } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { COMPANY_ACCOUNT_LABEL } from '@crm/shared'
import {
  amountFigure,
  amountSign,
  amountTone,
  counterpartyTitle,
  groupByDay,
  dayKind,
} from '../list-view'

const ME = 'me'

function tx(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'tx',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '10',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    senderLabel: null,
    receiverLabel: null,
    deletedAt: null,
    txDate: '2026-11-15T00:00:00.000Z',
    createdAt: '2026-11-15T10:00:00.000Z',
    ...over,
  } as TransactionDto
}

describe('amountSign — ADMIN reads from the company account', () => {
  it.each([
    ['EXPENSE', '−'],
    ['SALARY', '−'],
    ['SENIOR_PENDING_PAYOUT', '−'],
    ['SENIOR_PAID', '−'],
    ['DROP_PENDING_PAYOUT', '−'],
    ['SENIOR_INCOME', '+'],
    ['ADMIN_INCOME', '+'],
    ['DROP_INCOME', '+'],
    ['PAYOUT', '+'],
    ['ADMIN_TRANSFER', '+'],
  ] as const)('%s → %s', (type, sign) => {
    expect(amountSign(tx({ type }), 'ADMIN', ME)).toBe(sign)
  })
  it('another type paid from the company account → −', () => {
    expect(amountSign(tx({ type: 'DIVIDEND_TO_ADMIN', senderLabel: 'COMPANY' }), 'ADMIN', ME)).toBe(
      '−',
    )
  })
  it('another type paid into the company account → +', () => {
    expect(amountSign(tx({ type: 'COMPANY_DEPOSIT', receiverLabel: 'COMPANY' }), 'ADMIN', ME)).toBe(
      '+',
    )
  })
})

describe('amountSign — a person reads from their own side', () => {
  it('own SENIOR_INCOME → +', () =>
    expect(amountSign(tx({ type: 'SENIOR_INCOME', receiverId: ME }), 'SENIOR', ME)).toBe('+'))
  it('own PAYOUT to the company → −', () =>
    expect(amountSign(tx({ type: 'PAYOUT', senderId: ME }), 'SENIOR', ME)).toBe('−'))
  it('own salary → +', () =>
    expect(amountSign(tx({ type: 'SALARY', receiverId: ME }), 'HR', ME)).toBe('+'))
  it('a SENIOR reading a company expense in scope → −', () =>
    expect(amountSign(tx({ type: 'EXPENSE' }), 'SENIOR', ME)).toBe('−'))
})

describe('amountTone — R4-09', () => {
  it('+ on a live row takes the positive ink', () =>
    expect(amountTone('+', tx({ status: 'PENDING' }))).toBe('positive'))
  it('+ on a REJECTED row keeps the default ink', () =>
    expect(amountTone('+', tx({ status: 'REJECTED' }))).toBe('default'))
  it('+ on a deleted row keeps the default ink', () =>
    expect(amountTone('+', tx({ deletedAt: '2026-11-01T00:00:00.000Z' }))).toBe('default'))
  it('− is always the default ink', () => expect(amountTone('−', tx({}))).toBe('default'))
})

describe('dayKind — M12', () => {
  it('today', () => expect(dayKind('2026-12-01', '2026-12-01')).toEqual({ kind: 'today' }))
  it('yesterday across a month end', () =>
    expect(dayKind('2026-11-30', '2026-12-01')).toEqual({ kind: 'yesterday' }))
  it('yesterday across a year end', () =>
    expect(dayKind('2025-12-31', '2026-01-01')).toEqual({ kind: 'yesterday' }))
  it('same year: no year', () =>
    expect(dayKind('2026-11-15', '2026-12-01')).toEqual({ kind: 'date', withYear: false }))
  it('another year: with the year', () =>
    expect(dayKind('2025-12-28', '2026-12-01')).toEqual({ kind: 'date', withYear: true }))
})

describe('groupByDay', () => {
  it('runs of the same business day, in list order', () => {
    const a = tx({ id: 'a', txDate: '2026-11-15T00:00:00.000Z' })
    const b = tx({ id: 'b', txDate: '2026-11-15T00:00:00.000Z' })
    const c = tx({ id: 'c', txDate: '2026-11-14T00:00:00.000Z' })
    expect(groupByDay([a, b, c])).toEqual([
      { day: '2026-11-15', rows: [a, b] },
      { day: '2026-11-14', rows: [c] },
    ])
  })
  it('no txDate: the Kyiv day of createdAt', () => {
    const late = tx({ id: 'l', txDate: null, createdAt: '2026-11-14T23:30:00.000Z' })
    expect(groupByDay([late])[0]?.day).toBe('2026-11-15')
  })
  it('empty list → no groups', () => expect(groupByDay([])).toEqual([]))
})

describe('counterpartyTitle (§3.5, the «Опис» cell and sort=description)', () => {
  const CO = 'Рахунок компанії'
  it('ADMIN sees the receiver, name before label, the company code localized', () => {
    expect(
      counterpartyTitle(tx({ receiverName: 'Ірина', receiverLabel: 'Інше' }), 'ADMIN', ME, CO),
    ).toBe('Ірина')
    expect(
      counterpartyTitle(
        tx({ senderLabel: 'Клієнт', receiverLabel: COMPANY_ACCOUNT_LABEL }),
        'ADMIN',
        ME,
        CO,
      ),
    ).toBe('Клієнт')
    expect(counterpartyTitle(tx({ senderName: 'Олег' }), 'ADMIN', ME, CO)).toBe('Олег')
    expect(counterpartyTitle(tx({}), 'ADMIN', ME, CO)).toBe('')
  })

  it('ADMIN: money arriving at the company account is titled by the payer (SOL-M-3)', () => {
    const payout = tx({
      type: 'PAYOUT',
      senderId: 'senior-1',
      senderName: 'Олег',
      receiverLabel: 'CheekyCheeseIT',
    })
    expect(counterpartyTitle(payout, 'ADMIN', ME, CO)).toBe('Олег')
    // The company paying out keeps the receiver.
    const salary = tx({
      type: 'SALARY',
      senderLabel: COMPANY_ACCOUNT_LABEL,
      receiverName: 'Ірина',
      receiverId: 'hr-1',
    })
    expect(counterpartyTitle(salary, 'ADMIN', ME, CO)).toBe('Ірина')
  })

  it('a person sees the other side of their own row', () => {
    const toMe = tx({ receiverId: ME, receiverName: 'Я', senderName: 'Олег' })
    const fromMe = tx({ senderId: ME, senderName: 'Я', receiverLabel: null })
    expect(counterpartyTitle(toMe, 'SENIOR', ME, CO)).toBe('Олег')
    expect(counterpartyTitle(fromMe, 'SENIOR', ME, CO)).toBe(CO)
    // ADMIN never takes the person branch, even on their own id.
    expect(counterpartyTitle(toMe, 'ADMIN', ME, CO)).toBe('Я')
  })
})

describe('amountFigure (§3.5, one figure for the list and the table)', () => {
  const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-11-10' }
  it('USD keeps the stored amount with the viewer sign and tone', () => {
    const f = amountFigure(tx({ type: 'SENIOR_INCOME', amount: '4800' }), 'ADMIN', ME, RATES)
    expect(f.tone).toBe('positive')
    expect(f.approx).toBe(false)
    expect(f.text.startsWith('+')).toBe(true)
    expect(f.text).toContain('4')
  })
  it('a UAH row with rates shows «≈» and the USD value', () => {
    const f = amountFigure(
      tx({ type: 'EXPENSE', amount: '4000', currency: 'UAH' }),
      'ADMIN',
      ME,
      RATES,
    )
    expect(f.approx).toBe(true)
    expect(f.text.startsWith('≈ −')).toBe(true)
    expect(f.text).toContain('100')
  })
  it('without rates a UAH row keeps its own currency, no «≈»', () => {
    const f = amountFigure(tx({ amount: '4000', currency: 'UAH' }), 'ADMIN', ME, undefined)
    expect(f.approx).toBe(false)
    expect(f.text).toContain('4')
  })
  it('a zero or unparseable rate keeps the stored currency, never Infinity / NaN (SOL-M-1)', () => {
    for (const usdUah of ['0', 'abc']) {
      const f = amountFigure(tx({ amount: '4000', currency: 'UAH' }), 'ADMIN', ME, {
        ...RATES,
        usdUah,
      })
      expect(f.approx).toBe(false)
      expect(f.text).not.toMatch(/Infinity|NaN|≈/)
    }
  })
})
