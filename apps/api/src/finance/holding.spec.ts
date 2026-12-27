import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { addCalendarMonths } from '@crm/shared'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { transactionTypeEnum } from '../database/schema'
import {
  FIRST_IN_HAND_PERIOD_MONTH,
  computeInHand,
  computeLegacyHolding,
  creditsHolding,
  debitsHolding,
  holdingBalance,
  holdingRowRates,
  lateLegacyRows,
  type HoldingRow,
} from './holding'
import type { ExchangeRateResult } from './nbu-currency.service'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'

/**
 * Manager-role plan PR 7b part 2 (AC 1, 2, 3, 5, 9 `in hand`): the HOLDING received / paid
 * sets, shared by the admin summary and `in hand`, and the two wrappers over the private
 * `computeHolding`. Unit doubles only (the mutation gate cannot see the integration spec,
 * `holding.integration.spec.ts`, which proves the same rules on real Postgres).
 */

const ME = 'u-me'
const OTHER = 'u-other'
const LIVE: ExchangeRateResult = {
  usdUah: '40',
  usdtUah: '40',
  eurUah: '44',
  date: 'live',
  stale: false,
}

let seq = 0
function row(over: Partial<HoldingRow> = {}): HoldingRow {
  seq += 1
  return {
    id: `tx-${seq}`,
    type: 'ADMIN_INCOME',
    amount: '10',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    fundingSource: null,
    txDate: new Date('2026-12-05T10:00:00Z'),
    ...over,
  }
}

type TxType = (typeof transactionTypeEnum.enumValues)[number]

// Review Focus 2: every `transaction_type` is classified. A value added later fails here until
// someone decides whether receiving it puts cash in the receiver's hand.
const CREDIT_ON_RECEIVE: Record<TxType, boolean> = {
  ADMIN_INCOME: true,
  SENIOR_INCOME: false,
  EXPENSE: false,
  SALARY: false,
  ADMIN_TRANSFER: true,
  PAYOUT: false,
  PAYOUT_ADMIN: true,
  DROP_INCOME: false,
  PAYOUT_DROP: false,
  PAYOUT_CONFIRMED: true,
  TOV_INCOME: false,
  SENIOR_PENDING_PAYOUT: false,
  SENIOR_PAID: false,
  ADMIN_INCOME_CASH: false,
  ADMIN_INCOME_CRYPTO: false,
  SENIOR_INCOME_CRYPTO: false,
  DIVIDEND_TO_ADMIN: false,
  DIVIDEND_TAX: false,
  COMPANY_DEPOSIT: false,
  DROP_PENDING_PAYOUT: false,
  MANAGER_PAYOUT: true,
}

describe('creditsHolding / debitsHolding (the received and paid sets)', () => {
  it('classifies every transaction_type, and no other value', () => {
    expect(Object.keys(CREDIT_ON_RECEIVE).sort()).toEqual(
      [...transactionTypeEnum.enumValues].sort(),
    )
  })

  it.each(transactionTypeEnum.enumValues)('%s received by me: credit as classified', (type) => {
    expect(creditsHolding(row({ type, receiverId: ME }), ME)).toBe(CREDIT_ON_RECEIVE[type])
  })

  it.each(transactionTypeEnum.enumValues)(
    '%s received by someone else: never my credit',
    (type) => {
      expect(creditsHolding(row({ type, receiverId: OTHER }), ME)).toBe(false)
    },
  )

  it('MANAGER_PAYOUT and an ADMIN -> MANAGER transfer are received (AC 1)', () => {
    expect(
      creditsHolding(row({ type: 'MANAGER_PAYOUT', receiverId: ME, senderId: OTHER }), ME),
    ).toBe(true)
    expect(
      creditsHolding(row({ type: 'ADMIN_TRANSFER', receiverId: ME, senderId: OTHER }), ME),
    ).toBe(true)
  })

  it('ADMIN_INCOME routed to the company account is not his cash', () => {
    const pooled = row({ type: 'ADMIN_INCOME', receiverId: ME, fundingSource: 'COMPANY_ACCOUNT' })
    expect(creditsHolding(pooled, ME)).toBe(false)
    expect(creditsHolding({ ...pooled, fundingSource: 'ADMIN_PERSONAL' }, ME)).toBe(true)
  })

  it.each(transactionTypeEnum.enumValues)('%s sent by me: always paid (debit)', (type) => {
    expect(debitsHolding(row({ type, senderId: ME }), ME)).toBe(true)
    expect(debitsHolding(row({ type, senderId: OTHER }), ME)).toBe(false)
    expect(debitsHolding(row({ type, senderId: null }), ME)).toBe(false)
  })
})

describe('holdingRowRates (one batch of row days, PR 8 rule)', () => {
  function nbuStub(byDay: Record<string, Partial<ExchangeRateResult>> = {}) {
    return {
      getRatesForDays: vi.fn((days: readonly string[], live: ExchangeRateResult) =>
        Promise.resolve(
          new Map(days.map((d) => [d, { ...live, ...(byDay[d] ?? {}), date: d }] as const)),
        ),
      ),
    }
  }

  it('asks nothing when no counted row needs a rate (USD / USDT, or not counted)', async () => {
    const nbu = nbuStub()
    const rows = [
      row({ currency: 'USD', receiverId: ME }),
      row({ currency: 'USDT', senderId: ME }),
      row({ currency: 'UAH', receiverId: OTHER }),
    ]
    const rates = await holdingRowRates(
      rows,
      (tx) => tx.receiverId === ME || tx.senderId === ME,
      nbu,
      LIVE,
      'spec',
    )
    expect(rates.size).toBe(0)
    expect(nbu.getRatesForDays).not.toHaveBeenCalled()
  })

  it('looks up each counted non-USD row by its business day, once, with the live rate', async () => {
    const nbu = nbuStub()
    // txDate is a date-only value stored at UTC midnight: its UTC day is the business day
    const a = row({ currency: 'UAH', receiverId: ME, txDate: new Date('2026-12-02T00:00:00Z') })
    const b = row({ currency: 'EUR', senderId: ME, txDate: new Date('2026-12-03T00:00:00Z') })
    const rates = await holdingRowRates([a, b], () => true, nbu, LIVE, 'spec')
    expect(nbu.getRatesForDays).toHaveBeenCalledTimes(1)
    expect(nbu.getRatesForDays.mock.calls[0]![0]).toEqual(['20261202', '20261203'])
    expect(nbu.getRatesForDays.mock.calls[0]![1]).toBe(LIVE)
    expect(rates.get(a)?.date).toBe('20261202')
    expect(rates.get(b)?.date).toBe('20261203')
  })

  it('falls back to the live rate for a day the batch did not return', async () => {
    const nbu = {
      getRatesForDays: vi.fn(() => Promise.resolve(new Map<string, ExchangeRateResult>())),
    }
    const a = row({ currency: 'UAH', receiverId: ME })
    const rates = await holdingRowRates([a], () => true, nbu, LIVE, 'spec')
    expect(rates.get(a)).toBe(LIVE)
  })

  it('fails loud, naming the caller, on a NULL txDate in a row that needs a rate', async () => {
    const nbu = nbuStub()
    const bad = row({ id: 'tx-null', currency: 'UAH', receiverId: ME, txDate: null })
    await expect(holdingRowRates([bad], () => true, nbu, LIVE, 'spec')).rejects.toThrow(
      'spec: transaction tx-null has a NULL tx_date',
    )
    expect(nbu.getRatesForDays).not.toHaveBeenCalled()
  })

  it('PR 7b part 3: a UAH target prices USD / USDT / EUR rows by their day and skips UAH rows', async () => {
    const nbu = nbuStub()
    const usd = row({ currency: 'USD', txDate: new Date('2026-12-02T00:00:00Z') })
    const usdt = row({ currency: 'USDT', txDate: new Date('2026-12-03T00:00:00Z') })
    const eur = row({ currency: 'EUR', txDate: new Date('2026-12-04T00:00:00Z') })
    const uah = row({ currency: 'UAH', txDate: new Date('2026-12-05T00:00:00Z') })
    const rates = await holdingRowRates([usd, usdt, eur, uah], () => true, nbu, LIVE, 'spec', 'UAH')
    expect(nbu.getRatesForDays.mock.calls[0]![0]).toEqual(['20261202', '20261203', '20261204'])
    expect(rates.has(uah)).toBe(false)
    expect(rates.get(usd)?.date).toBe('20261202')
  })

  it('PR 7b part 3: an EUR target prices a USDT row but not an EUR row', async () => {
    const nbu = nbuStub()
    const usdt = row({ currency: 'USDT', txDate: new Date('2026-12-02T00:00:00Z') })
    const eur = row({ currency: 'EUR', txDate: new Date('2026-12-03T00:00:00Z') })
    const rates = await holdingRowRates([usdt, eur], () => true, nbu, LIVE, 'spec', 'EUR')
    expect([...rates.keys()]).toEqual([usdt])
  })

  it('PR 7b part 3: a USDT target needs no rate for a USD row (the peg)', async () => {
    const nbu = nbuStub()
    const rates = await holdingRowRates(
      [row({ currency: 'USD' })],
      () => true,
      nbu,
      LIVE,
      'spec',
      'USDT',
    )
    expect(rates.size).toBe(0)
    expect(nbu.getRatesForDays).not.toHaveBeenCalled()
  })
})

describe('holdingBalance', () => {
  it('received minus paid, each row at its own rate, scaled-integer rounded', () => {
    const inUah = row({ type: 'ADMIN_INCOME', currency: 'UAH', amount: '4000', receiverId: ME })
    const outEur = row({ type: 'EXPENSE', currency: 'EUR', amount: '20', senderId: ME })
    const inUsd = row({ type: 'MANAGER_PAYOUT', currency: 'USD', amount: '0.1', receiverId: ME })
    const inUsd2 = row({ type: 'ADMIN_TRANSFER', currency: 'USD', amount: '0.2', receiverId: ME })
    const foreign = row({ type: 'ADMIN_INCOME', amount: '999', receiverId: OTHER })
    const rowRates = new Map([
      [inUah, { ...LIVE, usdUah: '50' }],
      [outEur, { ...LIVE, usdUah: '50', eurUah: '55' }],
    ])
    // 4000/50 + 0.1 + 0.2 - 20*55/50 = 80 + 0.3 - 22 = 58.3 (no float drift)
    expect(holdingBalance([inUah, outEur, inUsd, inUsd2, foreign], ME, rowRates, LIVE)).toEqual({
      balance: 58.3,
      stale: false,
    })
  })

  it('a row without its own rate converts at the live rate', () => {
    const inUah = row({ type: 'ADMIN_INCOME', currency: 'UAH', amount: '400', receiverId: ME })
    expect(holdingBalance([inUah], ME, new Map(), LIVE).balance).toBe(10)
  })

  it('is stale only when a counted row was priced on a stale rate', () => {
    const counted = row({ type: 'ADMIN_INCOME', currency: 'UAH', amount: '400', receiverId: ME })
    const ignored = row({ type: 'ADMIN_INCOME', currency: 'UAH', amount: '400', receiverId: OTHER })
    const staleRate = { ...LIVE, stale: true }
    expect(
      holdingBalance([counted, ignored], ME, new Map([[ignored, staleRate]]), LIVE).stale,
    ).toBe(false)
    expect(holdingBalance([counted], ME, new Map([[counted, staleRate]]), LIVE).stale).toBe(true)
    // the live rate's own flag is not a row's: rows without a per-day rate never mark it
    expect(holdingBalance([counted], ME, new Map(), { ...LIVE, stale: true }).stale).toBe(false)
  })

  it('a row both sent and received by me nets to zero (counted once on each side)', () => {
    const self = row({ type: 'ADMIN_TRANSFER', amount: '5', receiverId: ME, senderId: ME })
    expect(holdingBalance([self], ME, new Map(), LIVE).balance).toBe(0)
  })

  // Manager finance parity AC6: a MANAGER who records a salary or an expense with an ADMIN as the
  // paying party (sender = that ADMIN) moves the ADMIN's holding, never his own.
  it('an ADMIN-sender PAID salary or expense a manager recorded counts against the ADMIN, not the manager', () => {
    const MANAGER_ID = 'u-manager'
    const ADMIN_ID = 'u-admin'
    const salary = row({ type: 'SALARY', amount: '30', senderId: ADMIN_ID, receiverId: 'u-junior' })
    const expense = row({ type: 'EXPENSE', amount: '12', senderId: ADMIN_ID })
    expect(holdingBalance([salary, expense], ADMIN_ID, new Map(), LIVE).balance).toBe(-42)
    expect(holdingBalance([salary, expense], MANAGER_ID, new Map(), LIVE).balance).toBe(0)
    // The same rows with the manager as the payer move his holding instead.
    const own = [salary, expense].map((r) => ({ ...r, senderId: MANAGER_ID }))
    expect(holdingBalance(own, MANAGER_ID, new Map(), LIVE).balance).toBe(-42)
    expect(holdingBalance(own, ADMIN_ID, new Map(), LIVE).balance).toBe(0)
  })

  // Manager finance parity AC6, receiving side and settle: income he declared with an ADMIN
  // receiver, a payout he confirmed to an ADMIN recipient, and an IOU he settled with an ADMIN
  // payer (the settled row's sender is that ADMIN) move the ADMIN's holding, never his own.
  it('an ADMIN-party income, payout confirmation or settle a manager recorded counts for the ADMIN, not the manager', () => {
    const MANAGER_ID = 'u-manager'
    const ADMIN_ID = 'u-admin'
    const income = row({ type: 'ADMIN_INCOME', amount: '100', receiverId: ADMIN_ID })
    const confirmed = row({ type: 'PAYOUT_CONFIRMED', amount: '40', receiverId: ADMIN_ID })
    const settled = row({
      type: 'SENIOR_PENDING_PAYOUT',
      amount: '25',
      senderId: ADMIN_ID,
      receiverId: 'u-senior',
    })
    const rows = [income, confirmed, settled]
    expect(holdingBalance(rows, ADMIN_ID, new Map(), LIVE).balance).toBe(115)
    expect(holdingBalance(rows, MANAGER_ID, new Map(), LIVE).balance).toBe(0)
  })
})

describe('computeInHand / computeLegacyHolding (the two wrappers)', () => {
  const dialect = new PgDialect()

  function dbStub(rows: HoldingRow[]) {
    const cap: { where?: unknown; columns?: Record<string, unknown> } = {}
    const db = {
      select: (columns: Record<string, unknown>) => {
        cap.columns = columns
        return {
          from: () => ({
            where: (w: unknown) => {
              cap.where = w
              return Promise.resolve(rows)
            },
          }),
        }
      },
    }
    return { db: db as never, cap }
  }

  function whereSql(cap: { where?: unknown }) {
    return dialect.sqlToQuery(cap.where as never)
  }

  const nbu = {
    getRatesForDays: vi.fn(() => Promise.resolve(new Map<string, ExchangeRateResult>())),
  }

  it('FIRST_IN_HAND_PERIOD_MONTH is the month after the legacy cutoff', () => {
    expect(FIRST_IN_HAND_PERIOD_MONTH).toBe(
      addCalendarMonths(`${LEGACY_LAST_PERIOD_MONTH}-01`, 1).slice(0, 7),
    )
  })

  it("in hand reads only his PAID, live rows of periods >= '2026-12'", async () => {
    const { db, cap } = dbStub([])
    await computeInHand(db, ME, { nbu, live: LIVE })
    const q = whereSql(cap)
    expect(q.sql).toContain('"transactions"."deleted_at" is null')
    expect(q.sql).toContain('"transactions"."status" = $')
    expect(q.sql).toContain('("transactions"."sender_id" = $')
    expect(q.sql).toContain('or "transactions"."receiver_id" = $')
    expect(q.sql).toContain('"transactions"."period_month" >= $')
    expect(q.sql).not.toContain('"transactions"."period_month" <=')
    expect(q.params).toEqual(['PAID', ME, ME, '2026-12'])
  })

  it("the legacy figure reads only periods <= '2026-11'", async () => {
    const { db, cap } = dbStub([])
    await computeLegacyHolding(db, ME, { nbu, live: LIVE })
    const q = whereSql(cap)
    expect(q.sql).toContain('"transactions"."period_month" <= $')
    expect(q.sql).not.toContain('"transactions"."period_month" >=')
    expect(q.params).toEqual(['PAID', ME, ME, '2026-11'])
  })

  it('selects exactly the columns the shared sets and the per-day rate read', async () => {
    const { db, cap } = dbStub([])
    await computeInHand(db, ME, { nbu, live: LIVE })
    expect(Object.keys(cap.columns ?? {}).sort()).toEqual(
      [
        'amount',
        'createdAt',
        'currency',
        'fundingSource',
        'id',
        'periodMonth',
        'receiverId',
        'senderId',
        'txDate',
        'type',
      ].sort(),
    )
  })

  it('returns received minus paid in USD, each non-USD row at its own day rate (AC 9)', async () => {
    const days = {
      getRatesForDays: vi.fn((ds: readonly string[], live: ExchangeRateResult) =>
        Promise.resolve(
          new Map(
            ds.map(
              (d) =>
                [
                  d,
                  d === '20261202'
                    ? { ...live, usdUah: '50', date: d }
                    : { ...live, usdUah: '40', date: d },
                ] as const,
            ),
          ),
        ),
      ),
    }
    const { db } = dbStub([
      row({
        type: 'ADMIN_INCOME',
        currency: 'UAH',
        amount: '5000',
        receiverId: ME,
        txDate: new Date('2026-12-02T09:00:00Z'),
      }),
      row({
        type: 'MANAGER_PAYOUT',
        currency: 'USDT',
        amount: '30',
        receiverId: ME,
        senderId: OTHER,
      }),
      row({
        type: 'SALARY',
        currency: 'UAH',
        amount: '2000',
        senderId: ME,
        receiverId: OTHER,
        txDate: new Date('2026-12-08T09:00:00Z'),
      }),
    ])
    // 5000/50 + 30 - 2000/40 = 100 + 30 - 50 = 80; today's rate (40) would give 125 + 30 - 50 = 105
    await expect(computeInHand(db, ME, { nbu: days, live: LIVE })).resolves.toEqual({
      usd: 80,
      stale: false,
    })
    expect(days.getRatesForDays).toHaveBeenCalledTimes(1)
  })

  it('fails loud on a NULL txDate, naming computeHolding', async () => {
    const { db } = dbStub([row({ id: 'tx-null', currency: 'UAH', receiverId: ME, txDate: null })])
    await expect(computeInHand(db, ME, { nbu, live: LIVE })).rejects.toThrow(
      'computeHolding: transaction tx-null has a NULL tx_date',
    )
  })

  it('carries a stale per-day rate to the result', async () => {
    const staleNbu = {
      getRatesForDays: vi.fn((ds: readonly string[], live: ExchangeRateResult) =>
        Promise.resolve(new Map(ds.map((d) => [d, { ...live, stale: true, date: d }] as const))),
      ),
    }
    const { db } = dbStub([row({ currency: 'UAH', amount: '400', receiverId: ME })])
    await expect(computeLegacyHolding(db, ME, { nbu: staleNbu, live: LIVE })).resolves.toEqual({
      usd: 10,
      stale: true,
      // The row is dated 2026-12-05, so it is also listed as a late legacy row.
      lateRows: [expect.objectContaining({ usd: 10, txDate: '2026-12-05' })],
    })
  })
})

describe('lateLegacyRows (design §6.2: November-period rows entered or dated after the cutoff)', () => {
  // `row` spreads `over` last, so a given `createdAt` / `periodMonth` overrides the default.
  function detail(over: Partial<HoldingRow> & { periodMonth?: string; createdAt?: Date } = {}) {
    return {
      periodMonth: '2026-11',
      createdAt: new Date('2026-11-20T10:00:00Z'),
      ...row({ txDate: new Date('2026-11-20T00:00:00Z'), ...over }),
    }
  }
  const noRates = new Map<HoldingRow, ExchangeRateResult>()

  it('lists a row dated in December, signed and in USD', () => {
    const tx = detail({
      id: 'tx-dec',
      type: 'ADMIN_INCOME',
      receiverId: ME,
      txDate: new Date('2026-12-01T00:00:00Z'),
    })
    expect(lateLegacyRows([tx], ME, noRates, LIVE)).toEqual([
      {
        transactionId: 'tx-dec',
        userId: ME,
        type: 'ADMIN_INCOME',
        periodMonth: '2026-11',
        txDate: '2026-12-01',
        amount: '10',
        currency: 'USD',
        usd: 10,
      },
    ])
  })

  it('lists a November-dated row entered in December (Kyiv day of createdAt)', () => {
    // 22:30 UTC on 30 Nov is already 1 Dec in Kyiv.
    const tx = detail({
      senderId: ME,
      receiverId: OTHER,
      type: 'SALARY',
      createdAt: new Date('2026-11-30T22:30:00Z'),
    })
    const out = lateLegacyRows([tx], ME, noRates, LIVE)
    expect(out).toHaveLength(1)
    expect(out[0]!.usd).toBe(-10)
    expect(out[0]!.txDate).toBe('2026-11-20')
  })

  it('omits a row dated and entered in November', () => {
    const tx = detail({ receiverId: ME, createdAt: new Date('2026-11-30T21:30:00Z') })
    expect(lateLegacyRows([tx], ME, noRates, LIVE)).toEqual([])
  })

  it('omits a late row he both sent and received (it nets to zero)', () => {
    const tx = detail({
      type: 'ADMIN_INCOME',
      senderId: ME,
      receiverId: ME,
      txDate: new Date('2026-12-02T00:00:00Z'),
    })
    expect(lateLegacyRows([tx], ME, noRates, LIVE)).toEqual([])
  })

  it('omits a late row that does not move his HOLDING', () => {
    const tx = detail({
      senderId: OTHER,
      receiverId: 'u-third',
      txDate: new Date('2026-12-02T00:00:00Z'),
    })
    expect(lateLegacyRows([tx], ME, noRates, LIVE)).toEqual([])
  })

  it('prices a late row at its own day rate', () => {
    const tx = detail({
      currency: 'UAH',
      amount: '500',
      receiverId: ME,
      txDate: new Date('2026-12-03T00:00:00Z'),
    })
    const rates = new Map<HoldingRow, ExchangeRateResult>([[tx, { ...LIVE, usdUah: '50' }]])
    expect(lateLegacyRows([tx], ME, rates, LIVE)[0]!.usd).toBe(10)
  })
})

describe('computeHolding has no caller but the two wrappers', () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return sourceFiles(path)
      return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : []
    })
  }

  it('is called only inside holding.ts, by computeInHand and computeLegacyHolding', () => {
    const srcRoot = join(__dirname, '..')
    const files = sourceFiles(srcRoot)
    expect(files.length).toBeGreaterThan(100)
    const callers = files.filter((f) => /\bcomputeHolding\s*\(/.test(readFileSync(f, 'utf8')))
    expect(
      callers.map((f) =>
        f
          .slice(srcRoot.length + 1)
          .split(sep)
          .join('/'),
      ),
    ).toEqual(['finance/holding.ts'])
    const own = readFileSync(join(__dirname, 'holding.ts'), 'utf8')
    // one definition + one call per wrapper
    expect(own.match(/\bcomputeHolding\s*\(/g)).toHaveLength(3)
    expect(own).not.toMatch(/export\s+(async\s+)?function\s+computeHolding\b/)
    expect(own).not.toMatch(/export\s*\{[^}]*\bcomputeHolding\b/)
  })
})
