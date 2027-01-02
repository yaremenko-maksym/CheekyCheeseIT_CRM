import { describe, expect, it } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import {
  applyFinanceSearch,
  hasActiveFilters,
  clearForEmptyState,
  isValidateQueueRow,
  parseFinanceSearch,
  patchSearch,
  resetFilters,
  type FinanceSearch,
  roleEffectiveSearch,
} from '../finance-search'
import type { ExchangeRates } from '../constants'

// Fixtures: invented names only (spec M17).
let seq = 0
function tx(over: Partial<TransactionDto>): TransactionDto {
  seq += 1
  return {
    id: `tx-${seq}`,
    type: 'EXPENSE',
    status: 'PAID',
    amount: '100',
    currency: 'USD',
    txDate: '2026-11-10T00:00:00.000Z',
    createdAt: '2026-11-10T09:00:00.000Z',
    senderName: null,
    receiverName: null,
    senderLabel: null,
    receiverLabel: null,
    projectName: null,
    ...over,
  } as TransactionDto
}

const RATES: ExchangeRates = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-11-10' }

describe('parseFinanceSearch (§6.1)', () => {
  it('keeps every valid parameter', () => {
    expect(
      parseFinanceSearch({
        q: 'хостинг',
        type: 'EXPENSE',
        status: 'PENDING',
        month: '2026-11',
        deleted: '1',
        sort: 'amount',
        dir: 'asc',
        queue: 'validate',
        page: '2',
      }),
    ).toEqual({
      q: 'хостинг',
      type: 'EXPENSE',
      status: 'PENDING',
      month: '2026-11',
      deleted: '1',
      sort: 'amount',
      dir: 'asc',
      queue: 'validate',
      page: 2,
    })
  })

  it('accepts numeric deleted / page as the router parses them', () => {
    expect(parseFinanceSearch({ deleted: 1, page: 3 })).toEqual({ deleted: '1', page: 3 })
  })

  it('drops each invalid value and never throws', () => {
    expect(
      parseFinanceSearch({
        q: '   ',
        type: 'NOPE',
        status: 'pending',
        month: '2026-13',
        deleted: 'yes',
        sort: 'size',
        dir: 'up',
        queue: 'all',
        page: '0',
      }),
    ).toEqual({})
    expect(parseFinanceSearch({ month: '2026-1' })).toEqual({})
    expect(parseFinanceSearch({ month: '2026-00' })).toEqual({})
    expect(parseFinanceSearch({ page: '1.5' })).toEqual({})
    expect(parseFinanceSearch({ page: -2 })).toEqual({})
  })

  it('keeps the legacy ?status deep link', () => {
    expect(parseFinanceSearch({ status: 'PENDING' })).toEqual({ status: 'PENDING' })
  })

  it('omits defaults so the URL stays short', () => {
    expect(parseFinanceSearch({ sort: 'date', dir: 'desc', page: '1' })).toEqual({})
  })
})

describe('patchSearch', () => {
  it('resets page on a filter, search or sort change', () => {
    expect(patchSearch({ page: 3, status: 'PAID' }, { type: 'SALARY' })).toEqual({
      status: 'PAID',
      type: 'SALARY',
    })
    expect(patchSearch({ page: 3 }, { q: 'x' })).toEqual({ q: 'x' })
    expect(patchSearch({ page: 3 }, { sort: 'amount' })).toEqual({ sort: 'amount' })
  })

  it('keeps the other parameters when only page changes', () => {
    expect(patchSearch({ status: 'PAID' }, { page: 2 })).toEqual({ status: 'PAID', page: 2 })
  })

  it('removes a parameter patched to undefined and drops defaults', () => {
    expect(patchSearch({ month: '2026-11', type: 'SALARY' }, { month: undefined })).toEqual({
      type: 'SALARY',
    })
    expect(patchSearch({ sort: 'amount', dir: 'asc' }, { sort: 'date', dir: 'desc' })).toEqual({})
  })
})

describe('resetFilters (one «Скинути» rule, P6)', () => {
  it('keeps q and clears everything else', () => {
    const s: FinanceSearch = {
      q: 'хостинг',
      type: 'EXPENSE',
      status: 'PENDING',
      month: '2026-11',
      deleted: '1',
      sort: 'amount',
      dir: 'asc',
      queue: 'validate',
      page: 3,
    }
    expect(resetFilters(s)).toEqual({ q: 'хостинг' })
  })

  it('returns an empty search when there is no q', () => {
    expect(resetFilters({ type: 'EXPENSE' })).toEqual({})
  })
})

describe('clearForEmptyState (A-11)', () => {
  it('clears q too when filters narrow the list', () => {
    expect(clearForEmptyState({ q: 'x', status: 'PAID' })).toEqual({})
  })
  it('clears only q when q alone narrows the list', () => {
    expect(clearForEmptyState({ q: 'x', sort: 'amount' })).toEqual({ sort: 'amount' })
  })
})

describe('isValidateQueueRow (M22)', () => {
  it('matches a live pending income of a SENIOR or a DROP, as the queue of the dialog counts it', () => {
    const row = tx({ type: 'SENIOR_INCOME', status: 'PENDING' })
    expect(isValidateQueueRow(row)).toBe(true)
    expect(isValidateQueueRow({ ...row, deletedAt: '2026-09-02T10:00:00.000Z' })).toBe(false)
    expect(isValidateQueueRow({ ...row, adminPeriod: true })).toBe(false)
    expect(isValidateQueueRow(tx({ type: 'DROP_INCOME', status: 'PENDING' }))).toBe(true)
    expect(isValidateQueueRow(tx({ type: 'SALARY', status: 'PENDING' }))).toBe(false)
    expect(isValidateQueueRow(tx({ type: 'SENIOR_INCOME', status: 'VALIDATED' }))).toBe(false)
  })
})

/** The names a row shows, as the list passes them. */
const partyNames = (t: TransactionDto) =>
  [t.senderName, t.senderLabel, t.receiverName, t.receiverLabel].filter((n) => n !== null)

describe('applyFinanceSearch', () => {
  const ctx = {
    role: 'ADMIN',
    rates: RATES,
    currentUserId: 'me',
    companyLabel: 'Рахунок компанії',
    partyNames,
  }

  it('filters by q over parties, labels and project (case-insensitive)', () => {
    const a = tx({ receiverLabel: 'Хостинг Альфа' })
    const b = tx({ projectName: 'Проєкт Бета' })
    const c = tx({ senderName: 'Іван Тестовий' })
    const r = applyFinanceSearch([a, b, c], { q: 'хостинг' }, ctx)
    expect(r.rows.map((x) => x.id)).toEqual([a.id])
    expect(applyFinanceSearch([a, b, c], { q: 'БЕТА' }, ctx).rows).toEqual([b])
  })

  it('finds a text that goes on from one name into the next, whatever is empty between them', () => {
    const both = tx({ senderName: 'Іван Тестовий', receiverName: null, receiverLabel: 'Хостинг' })
    expect(applyFinanceSearch([both], { q: 'тестовий хостинг' }, ctx).rows).toEqual([both])
  })

  it('filters by type and status', () => {
    const a = tx({ type: 'SALARY', status: 'PENDING' })
    const b = tx({ type: 'SALARY', status: 'PAID' })
    const c = tx({ type: 'EXPENSE', status: 'PENDING' })
    expect(applyFinanceSearch([a, b, c], { type: 'SALARY' }, ctx).rows).toHaveLength(2)
    expect(applyFinanceSearch([a, b, c], { status: 'PENDING' }, ctx).rows).toHaveLength(2)
    expect(applyFinanceSearch([a, b, c], { type: 'SALARY', status: 'PENDING' }, ctx).rows).toEqual([
      a,
    ])
  })

  it('month matches the business day of txDate, else the Kyiv day of createdAt (§1.6 a)', () => {
    const nov = tx({ txDate: '2026-11-30T00:00:00.000Z' })
    const dec = tx({ txDate: '2026-12-01T00:00:00.000Z' })
    // No txDate: 2026-11-30 22:30 UTC is 2026-12-01 00:30 in Kyiv → December.
    const undated = tx({ txDate: null, createdAt: '2026-11-30T22:30:00.000Z' })
    const r = applyFinanceSearch([nov, dec, undated], { month: '2026-12' }, ctx)
    expect(r.rows.map((x) => x.id).sort()).toEqual([dec.id, undated.id].sort())
  })

  it('HR and JUNIOR ignore month', () => {
    const nov = tx({ txDate: '2026-11-30T00:00:00.000Z' })
    expect(applyFinanceSearch([nov], { month: '2026-12' }, { ...ctx, role: 'HR' }).rows).toEqual([
      nov,
    ])
    expect(
      applyFinanceSearch([nov], { month: '2026-12' }, { ...ctx, role: 'JUNIOR' }).rows,
    ).toEqual([nov])
  })

  it('queue=validate applies the validateQueue predicate for ADMIN only', () => {
    const q = tx({ type: 'SENIOR_INCOME', status: 'PENDING' })
    const s = tx({ type: 'SALARY', status: 'PENDING' })
    expect(applyFinanceSearch([q, s], { queue: 'validate' }, ctx).rows).toEqual([q])
    expect(
      applyFinanceSearch([q, s], { queue: 'validate' }, { ...ctx, role: 'SENIOR' }).rows,
    ).toHaveLength(2)
  })

  it('sorts by date desc by default', () => {
    const old = tx({ txDate: '2026-10-01T00:00:00.000Z' })
    const recent = tx({ txDate: '2026-11-20T00:00:00.000Z' })
    expect(applyFinanceSearch([old, recent], {}, ctx).rows).toEqual([recent, old])
    expect(applyFinanceSearch([old, recent], { dir: 'asc' }, ctx).rows).toEqual([old, recent])
  })

  it('sorts by amount through the USD value when the list mixes currencies (M6)', () => {
    // 10 000 UAH = 250 USD; 300 USD; 200 EUR = 220 USD; 260 USDT = 260 USD.
    const uah = tx({ amount: '10000', currency: 'UAH' })
    const usd = tx({ amount: '300', currency: 'USD' })
    const eur = tx({ amount: '200', currency: 'EUR' })
    const usdt = tx({ amount: '260', currency: 'USDT' })
    const desc = applyFinanceSearch([uah, usd, eur, usdt], { sort: 'amount' }, ctx).rows
    expect(desc).toEqual([usd, usdt, uah, eur])
    const asc = applyFinanceSearch([uah, usd, eur, usdt], { sort: 'amount', dir: 'asc' }, ctx)
    expect(asc.rows).toEqual([eur, uah, usdt, usd])
  })

  it('sorts by the stored amount when rates are missing (§6.2)', () => {
    const uah = tx({ amount: '10000', currency: 'UAH' })
    const usd = tx({ amount: '300', currency: 'USD' })
    expect(
      applyFinanceSearch([usd, uah], { sort: 'amount' }, { ...ctx, rates: undefined }).rows,
    ).toEqual([uah, usd])
  })

  it('a zero usdUah sorts every row by the stored amount, not a UAH/USD mix (CR-FIN-M-2)', () => {
    const uah = tx({ amount: '10000', currency: 'UAH' })
    const usd = tx({ amount: '300', currency: 'USD' })
    const eur = tx({ amount: '200', currency: 'EUR' })
    const broken = { ...ctx, rates: { ...RATES, usdUah: '0' } }
    expect(applyFinanceSearch([usd, eur, uah], { sort: 'amount' }, broken).rows).toEqual([
      uah,
      usd,
      eur,
    ])
  })

  it('amount ties fall back to date desc', () => {
    const older = tx({ amount: '50', txDate: '2026-10-01T00:00:00.000Z' })
    const newer = tx({ amount: '50', txDate: '2026-11-01T00:00:00.000Z' })
    expect(applyFinanceSearch([older, newer], { sort: 'amount', dir: 'asc' }, ctx).rows).toEqual([
      newer,
      older,
    ])
  })

  it('sorts by description with the Ukrainian collator, ties by date desc', () => {
    const ye = tx({ receiverLabel: 'Євген' })
    const ie = tx({ receiverLabel: 'Іван' })
    const a1 = tx({ receiverLabel: 'Альфа', txDate: '2026-10-01T00:00:00.000Z' })
    const a2 = tx({ receiverLabel: 'Альфа', txDate: '2026-11-01T00:00:00.000Z' })
    const r = applyFinanceSearch([ie, ye, a1, a2], { sort: 'description', dir: 'asc' }, ctx)
    // Ukrainian alphabet: А … Є … І
    expect(r.rows).toEqual([a2, a1, ye, ie])
  })

  it('sorts by description by the shown title, not the raw label (name before label, viewer side)', () => {
    // Raw-label order would be Альфа < Яна; the shown titles are Юрій and Борис.
    const x = tx({ receiverLabel: 'Альфа', receiverName: 'Юрій' })
    const y = tx({ receiverLabel: 'Яна', receiverName: 'Борис' })
    expect(applyFinanceSearch([x, y], { sort: 'description', dir: 'asc' }, ctx).rows).toEqual([
      y,
      x,
    ])
    // SENIOR on a row paid to them sees the sender: Віктор before Галина.
    const s1 = tx({ receiverId: 'me', receiverName: 'Аня', senderName: 'Галина' })
    const s2 = tx({ receiverId: 'me', receiverName: 'Яків', senderName: 'Віктор' })
    const senior = { ...ctx, role: 'SENIOR' }
    expect(applyFinanceSearch([s1, s2], { sort: 'description', dir: 'asc' }, senior).rows).toEqual([
      s2,
      s1,
    ])
  })

  describe('pager (A-5)', () => {
    const many = (n: number) => Array.from({ length: n }, () => tx({}))

    it('hides the pager at ≤ 50 matching rows and returns them all', () => {
      const r = applyFinanceSearch(many(50), { page: 2 }, ctx)
      expect(r.showPager).toBe(false)
      expect(r.rows).toHaveLength(50)
      expect(r.page).toBe(1)
      expect(r.total).toBe(50)
    })

    it('shows the pager from 51 rows and slices 50 per page', () => {
      const r1 = applyFinanceSearch(many(51), {}, ctx)
      expect(r1.showPager).toBe(true)
      expect(r1.rows).toHaveLength(50)
      expect(r1.pageCount).toBe(2)
      const r2 = applyFinanceSearch(many(51), { page: 2 }, ctx)
      expect(r2.rows).toHaveLength(1)
      expect(r2.page).toBe(2)
    })

    it('clamps a page past the end to the last page', () => {
      const r = applyFinanceSearch(many(120), { page: 9 }, ctx)
      expect(r.page).toBe(3)
      expect(r.rows).toHaveLength(20)
    })

    it('returns every matching row when paging is off (phone)', () => {
      const r = applyFinanceSearch(many(120), { page: 2 }, { ...ctx, paged: false })
      expect(r.rows).toHaveLength(120)
    })
  })
})

describe('roleEffectiveSearch (SOL-M-5)', () => {
  const deep = { deleted: '1', queue: 'validate', status: 'PENDING', q: 'x' } as const
  it('drops the ADMIN-only deleted and queue for any other role', () => {
    expect(roleEffectiveSearch(deep, 'SENIOR')).toEqual({ status: 'PENDING', q: 'x' })
    expect(
      hasActiveFilters(roleEffectiveSearch({ deleted: '1', queue: 'validate' }, 'SENIOR')),
    ).toBe(false)
  })
  it('keeps them for ADMIN', () => {
    expect(roleEffectiveSearch(deep, 'ADMIN')).toEqual(deep)
  })
})

describe('DROP filters in the URL (SOL-M-4)', () => {
  it('parses income and period, drops invalid values', () => {
    expect(parseFinanceSearch({ income: 'paid', period: 'prev' })).toEqual({
      income: 'paid',
      period: 'prev',
    })
    expect(parseFinanceSearch({ income: 'PAID', period: 'week' })).toEqual({})
    for (const period of ['current', '3m'])
      expect(parseFinanceSearch({ period })).toEqual({ period })
  })
})

describe('finance-search edges (mutation round 2)', () => {
  const ctx = {
    role: 'ADMIN',
    rates: RATES,
    currentUserId: 'me',
    companyLabel: 'Рахунок компанії',
    partyNames,
  }

  it('an empty or all-default query parses to an object with no keys at all', () => {
    expect(parseFinanceSearch({})).toStrictEqual({})
    expect(parseFinanceSearch({ sort: 'date', dir: 'desc', page: 1 })).toStrictEqual({})
  })

  it('a month must be the whole value', () => {
    expect(parseFinanceSearch({ month: '2026-11x' })).toStrictEqual({})
    expect(parseFinanceSearch({ month: 'x2026-11' })).toStrictEqual({})
  })

  it('description sort survives the parse', () => {
    expect(parseFinanceSearch({ sort: 'description' })).toStrictEqual({ sort: 'description' })
  })

  it('an empty patch keeps the page; a patch that sets the page with a filter keeps the new page', () => {
    expect(patchSearch({ page: 3 }, {})).toStrictEqual({ page: 3 })
    expect(patchSearch({ page: 2 }, { q: 'x', page: 4 })).toStrictEqual({ q: 'x', page: 4 })
    expect(patchSearch({ page: 2 }, { page: 5 })).toStrictEqual({ page: 5 })
  })

  it('«Скинути» without a search leaves no keys', () => {
    expect(resetFilters({ type: 'EXPENSE', page: 2 })).toStrictEqual({})
  })

  it('status, month and deleted each count as an active filter on their own', () => {
    expect(hasActiveFilters({ type: 'SALARY' })).toBe(true)
    expect(hasActiveFilters({ status: 'PENDING' })).toBe(true)
    expect(hasActiveFilters({ month: '2026-11' })).toBe(true)
    expect(hasActiveFilters({ deleted: '1' })).toBe(true)
    expect(hasActiveFilters({ queue: 'validate' })).toBe(true)
    expect(hasActiveFilters({ sort: 'amount', page: 2 })).toBe(false)
  })

  it('with a month filter a row without a usable date is left out, not a crash', () => {
    const rows = [tx({ txDate: null, createdAt: 'not a date' }), tx({})]
    const view = applyFinanceSearch(rows, { month: '2026-11' }, ctx)
    expect(view.rows.map((r) => r.id)).toEqual([rows[1]!.id])
  })

  it('no sort in the URL orders by date, newest first, not by title', () => {
    const older = tx({ txDate: '2026-11-01T00:00:00.000Z', receiverName: 'Ярема' })
    const newer = tx({ txDate: '2026-11-09T00:00:00.000Z', receiverName: 'Аврора' })
    const view = applyFinanceSearch([older, newer], {}, ctx)
    expect(view.rows.map((r) => r.id)).toEqual([newer.id, older.id])
  })

  it('equal amounts fall back to newest first even in ascending order', () => {
    const older = tx({ txDate: '2026-11-01T00:00:00.000Z' })
    const newer = tx({ txDate: '2026-11-09T00:00:00.000Z' })
    const view = applyFinanceSearch([older, newer], { sort: 'amount', dir: 'asc' }, ctx)
    expect(view.rows.map((r) => r.id)).toEqual([newer.id, older.id])
  })

  it('a broken EUR rate makes the stored amounts order the list, for every row alike', () => {
    const uah = tx({ amount: '100', currency: 'UAH' })
    const usd = tx({ amount: '50', currency: 'USD' })
    const good = applyFinanceSearch([uah, usd], { sort: 'amount' }, ctx)
    expect(good.rows.map((r) => r.id)).toEqual([usd.id, uah.id])
    const broken = applyFinanceSearch(
      [uah, usd],
      { sort: 'amount' },
      {
        ...ctx,
        rates: { ...RATES, eurUah: '0' },
      },
    )
    expect(broken.rows.map((r) => r.id)).toEqual([uah.id, usd.id])
  })

  it('a broken UAH rate makes the stored amounts order the list', () => {
    const uah = tx({ amount: '100', currency: 'UAH' })
    const usd = tx({ amount: '50', currency: 'USD' })
    const broken = applyFinanceSearch(
      [uah, usd],
      { sort: 'amount' },
      {
        ...ctx,
        rates: { ...RATES, usdUah: '0' },
      },
    )
    expect(broken.rows.map((r) => r.id)).toEqual([uah.id, usd.id])
  })

  it('the phone list never shows the pager, however many rows; a short paged list neither', () => {
    const many = Array.from({ length: 60 }, () => tx({}))
    expect(applyFinanceSearch(many, {}, { ...ctx, paged: false }).showPager).toBe(false)
    expect(applyFinanceSearch(many.slice(0, 10), {}, ctx).showPager).toBe(false)
    expect(applyFinanceSearch(many, {}, ctx).showPager).toBe(true)
  })
})

describe('the address of a transaction', () => {
  it('keeps a whole id and drops anything else', () => {
    const tx = '00000000-0000-4000-8000-000000000001'
    expect(parseFinanceSearch({ tx })).toEqual({ tx })
    expect(parseFinanceSearch({ tx: 'x' })).toEqual({})
  })
})
