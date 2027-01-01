/** §3.5 sign by the viewer's side, R4-09 ink, §3.1 Kyiv-day groups (M12). */
import { describe, expect, it } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { COMPANY_ACCOUNT_LABEL } from '@crm/shared'
import { formatAmount } from '@/lib/format-amount'
import {
  amountFigure,
  amountSign,
  amountTone,
  counterpartyTitle,
  groupByDay,
  dayKind,
  rowPlace,
  shortDay,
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
    ['MANAGER_PAYOUT', '−'],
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
    // SOL-RB-M-2: his payout comes from the company, not from the admin who booked it.
    const payout = tx({
      type: 'MANAGER_PAYOUT',
      receiverId: ME,
      senderId: 'adm',
      senderName: 'Адмін',
    })
    expect(counterpartyTitle(payout, 'MANAGER', ME, CO)).toBe('CheekyCheeseIT')
    // Only that kind is renamed: an own salary without a sender still reads its project.
    const salary = tx({ type: 'SALARY', receiverId: ME, projectName: 'Альфа' })
    expect(counterpartyTitle(salary, 'SENIOR', ME, CO)).toBe('Альфа')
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

describe('list-view edges (mutation round 2)', () => {
  const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-11-15' }

  it('ADMIN reads the company side even on a row they receive', () => {
    expect(amountSign(tx({ type: 'SALARY', receiverId: ME }), 'ADMIN', ME)).toBe('−')
  })

  it('a person on neither side of an income row sees «+»', () => {
    const row = tx({ type: 'SENIOR_INCOME', senderId: 'x', receiverId: 'y' })
    expect(amountSign(row, 'SENIOR', ME)).toBe('+')
  })

  it('a person receiving a row with no sender at all gets an empty title', () => {
    expect(counterpartyTitle(tx({ receiverId: ME }), 'SENIOR', ME, 'Co')).toBe('')
  })

  it('ADMIN as the sender is not titled like a person: the payer is shown', () => {
    const row = tx({ senderId: ME, senderName: 'Bob' })
    expect(counterpartyTitle(row, 'ADMIN', ME, 'Co')).toBe('Bob')
  })

  it('a person on neither side, with no receiver name: the sender titles the row', () => {
    const row = tx({ senderId: 'x', receiverId: 'y', senderName: 'Anna' })
    expect(counterpartyTitle(row, 'SENIOR', ME, 'Co')).toBe('Anna')
  })

  it('a named receiver beats the company brand label', () => {
    const row = tx({ receiverName: 'Payee', receiverLabel: 'CheekyCheeseIT', senderName: 'Snr' })
    expect(counterpartyTitle(row, 'ADMIN', ME, 'Co')).toBe('Payee')
  })

  it('a receiver id under the brand label is a person, not the company account', () => {
    const row = tx({ receiverId: 'r', receiverLabel: 'CheekyCheeseIT', senderName: 'Snr' })
    expect(counterpartyTitle(row, 'ADMIN', ME, 'Co')).toBe('CheekyCheeseIT')
  })

  it('only a MANAGER reads a payout without a receiver as his own', () => {
    const row = tx({ type: 'MANAGER_PAYOUT', senderName: 'Anna', receiverName: 'Payee' })
    const other = { ...row, receiverId: 'someone' }
    expect(counterpartyTitle(row, 'MANAGER', ME, 'Co')).toBe('CheekyCheeseIT')
    expect(counterpartyTitle(other, 'MANAGER', ME, 'Co')).toBe('Payee')
    expect(counterpartyTitle(row, 'SENIOR', ME, 'Co')).toBe('Payee')
    expect(counterpartyTitle({ ...row, type: 'SALARY' }, 'MANAGER', ME, 'Co')).toBe('Payee')
  })

  it('a manager payout without a receiver is titled by the company, not by who booked it', () => {
    const row = tx({ type: 'MANAGER_PAYOUT', senderName: 'Anna' })
    expect(counterpartyTitle(row, 'ADMIN', ME, 'Co')).toBe('CheekyCheeseIT')
    expect(counterpartyTitle({ ...row, type: 'SALARY' }, 'ADMIN', ME, 'Co')).toBe('Anna')
  })

  it('USDT is shown as stored, never «≈»', () => {
    const fig = amountFigure(tx({ currency: 'USDT', amount: '10' }), 'ADMIN', ME, RATES)
    expect(fig.approx).toBe(false)
    expect(fig.text.startsWith('≈')).toBe(false)
  })

  it('a converted figure starts with «≈ » and the sign', () => {
    const fig = amountFigure(tx({ currency: 'UAH', amount: '400' }), 'ADMIN', ME, RATES)
    expect(fig.text).toBe(`≈ −${formatAmount(10, 'USD')}`)
  })

  it('a row with no usable date groups under the empty day', () => {
    expect(groupByDay([tx({ txDate: null, createdAt: 'bad' })])[0]!.day).toBe('')
  })
})

// SR-M-2: the API nulls every party on a MANAGER's row, so a sign would be a guess by type.
describe('amountFigure — MANAGER reads the amount unsigned, default tone (main)', () => {
  const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-11-15' }
  it.each(['ADMIN_TRANSFER', 'PAYOUT', 'SALARY', 'SENIOR_INCOME', 'MANAGER_PAYOUT'] as const)(
    '%s: no sign, default tone',
    (type) => {
      const f = amountFigure(tx({ type, amount: '250' }), 'MANAGER', ME, RATES)
      expect(f).toEqual({ text: formatAmount('250', 'USD'), tone: 'default', approx: false })
    },
  )
  it('a UAH row keeps «≈» without a sign', () => {
    const f = amountFigure(
      tx({ type: 'SALARY', amount: '4000', currency: 'UAH' }),
      'MANAGER',
      ME,
      RATES,
    )
    expect(f).toEqual({ text: `≈ ${formatAmount(100, 'USD')}`, tone: 'default', approx: true })
  })
  it('the same row is signed for every other role', () => {
    expect(amountFigure(tx({ type: 'SENIOR_INCOME' }), 'JUNIOR', ME, RATES).text).toMatch(/^\+/)
    expect(amountFigure(tx({ type: 'SENIOR_INCOME' }), 'JUNIOR', ME, RATES).tone).toBe('positive')
  })
})

describe('amountSign — an IOU an ADMIN settled from personal funds (company account removed)', () => {
  it.each(['SENIOR_INCOME', 'PAYOUT_DROP'] as const)('%s: − for either partner', (type) => {
    const settled = tx({ type, senderId: 'partner', receiverId: 'person' })
    expect(amountSign(settled, 'ADMIN', 'partner')).toBe('−')
    expect(amountSign(settled, 'ADMIN', ME)).toBe('−')
    expect(amountSign({ ...settled, senderId: null }, 'ADMIN', ME)).toBe('+')
  })
  it('the person who was paid still reads «+»', () => {
    const settled = tx({ type: 'SENIOR_INCOME', senderId: 'partner', receiverId: ME })
    expect(amountSign(settled, 'SENIOR', ME)).toBe('+')
  })
  it('another type with a sender keeps «+»', () => {
    expect(amountSign(tx({ type: 'PAYOUT', senderId: 'senior' }), 'ADMIN', ME)).toBe('+')
  })
})

describe('shortDay — the year only when it is not the current one (M12)', () => {
  it.each([
    ['2026-03-05T00:00:00.000Z', 'uk', { day: '05.03', year: '' }],
    ['2025-03-05T00:00:00.000Z', 'uk', { day: '05.03', year: '.2025' }],
    ['2026-03-05T00:00:00.000Z', 'en', { day: '05/03', year: '' }],
    ['2025-03-05T00:00:00.000Z', 'en', { day: '05/03', year: '/2025' }],
  ] as const)('%s in %s, the day first', (txDate, locale, expected) => {
    expect(shortDay({ txDate, createdAt: txDate }, '2026-12-20', locale)).toEqual(expected)
  })
  it('a row with no readable date shows none', () => {
    expect(shortDay({ txDate: null, createdAt: '' }, '2026-12-20', 'uk')).toEqual({
      day: '',
      year: '',
    })
  })
})

describe('rowPlace — what the project slot says', () => {
  const place = (over: Partial<TransactionDto>, locale: 'uk' | 'en' = 'uk') =>
    rowPlace(tx({ projectName: 'Альфа', salaryMonth: '2026-10', ...over }), locale)
  it('a salary shows its month in the language of the viewer', () => {
    expect(place({ type: 'SALARY' })).toBe('жовтень 2026 р.')
    expect(place({ type: 'SALARY' }, 'en')).toBe('October 2026')
  })
  it('a salary without a month and any other type show the project', () => {
    expect(place({ type: 'SALARY', salaryMonth: null })).toBe('Альфа')
    expect(place({ type: 'EXPENSE' })).toBe('Альфа')
    expect(place({ type: 'EXPENSE', projectName: null })).toBeNull()
  })
})
