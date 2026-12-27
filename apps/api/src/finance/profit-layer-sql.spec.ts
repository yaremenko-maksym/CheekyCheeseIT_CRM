import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import {
  PROFIT_CLASS_SQL,
  earnedRowIdsSql,
  managerEarnedRowsSql,
  managerEarnedSql,
  projectNetProfitSql,
  readManagerEarned,
  readManagerEarnedRows,
  readProjectNetProfit,
  readUncountedProfitRows,
  uncountedProfitRowsSql,
} from './profit-layer-sql'

/**
 * Manager-role plan PR 6: the SQL text of the profit-layer read. The real sums are proven on a
 * scratch DB by `profit-layer.integration.spec.ts`; the mutation gate cannot run that spec, so
 * this one pins each clause of the generated SQL (expected fragments written out by hand).
 */

const dialect = new PgDialect()
const render = (q: Parameters<PgDialect['sqlToQuery']>[0]) => dialect.sqlToQuery(q)
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

describe('PROFIT_CLASS_SQL — mirrors classifyRow', () => {
  const text = squash(render(PROFIT_CLASS_SQL).sql)

  it('checks the closing-obligation link first, as one uncorrelated (hashed) set', () => {
    expect(
      text.startsWith(
        "CASE WHEN t.id IN (SELECT closing_transaction_id FROM pending_obligations WHERE closing_transaction_id IS NOT NULL) THEN 'CASH'",
      ),
    ).toBe(true)
  })

  it('lists the income types', () => {
    expect(text).toContain(
      "WHEN t.type::text IN ('ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME_CASH', 'ADMIN_INCOME_CRYPTO') THEN 'PROFIT_INCOME'",
    )
  })

  it('classifies EXPENSE by scope, no scope -> NEVER', () => {
    expect(text).toContain(
      "WHEN t.type::text IN ('EXPENSE') THEN CASE t.expense_scope::text WHEN 'PROJECT' THEN 'PROFIT_EXPENSE' WHEN 'GENERAL' THEN 'NEVER' WHEN 'MANAGER_SETTLEMENT' THEN 'SETTLEMENT_EXPENSE' ELSE 'NEVER' END",
    )
  })

  it('classifies SALARY by receiver role or manager snapshot', () => {
    expect(text).toContain(
      "WHEN t.type::text IN ('SALARY') THEN CASE WHEN r.role::text = 'JUNIOR' OR t.manager_id IS NOT NULL THEN 'PROFIT_SALARY' ELSE 'NEVER' END",
    )
  })

  it('lists the cash types and ends in NEVER', () => {
    expect(text).toContain(
      "WHEN t.type::text IN ('ADMIN_TRANSFER', 'PAYOUT', 'PAYOUT_DROP', 'PAYOUT_CONFIRMED', 'SENIOR_PENDING_PAYOUT', 'SENIOR_PAID', 'DROP_PENDING_PAYOUT', 'MANAGER_PAYOUT') THEN 'CASH'",
    )
    expect(text.endsWith("ELSE 'NEVER' END")).toBe(true)
  })
})

describe('managerEarnedSql', () => {
  // Built inside each test: a mutant that breaks the builder must fail a test, not the collection.
  const all = () => render(managerEarnedSql({}))
  const text = () => squash(all().sql)

  it('reads live rows of the new model only', () => {
    expect(text()).toContain('WITH classified AS ( SELECT t.id, t.manager_id,')
    expect(text()).toContain('), counted AS ( SELECT id, cls, manager_id,')
    expect(text()).toContain(
      'FROM transactions t LEFT JOIN users r ON r.id = t.receiver_id WHERE t.deleted_at IS NULL',
    )
    expect(text()).toContain("AND t.period_month > '2026-11'")
  })

  it('keeps the earned classes with the accepted statuses only, no PENDING salary (D1)', () => {
    expect(text()).toContain(
      "WHERE cls IN ('PROFIT_INCOME', 'PROFIT_EXPENSE', 'PROFIT_SALARY', 'SETTLEMENT_EXPENSE')",
    )
    expect(text()).toContain(
      "AND status::text IN ('VALIDATED', 'PENDING_PAYMENT', 'PAID') AND (cls <> 'PROFIT_INCOME'",
    )
    // D1: the status filter is exactly the accepted list, and no bare 'PENDING' token is anywhere
    // in the query ('PENDING_PAYMENT' and the PENDING_* type names are other tokens).
    const statusLists = [...text().matchAll(/status::text IN \(([^)]*)\)/g)].map((m) => m[1])
    expect(statusLists).toStrictEqual(["'VALIDATED', 'PENDING_PAYMENT', 'PAID'"])
    expect(text()).not.toMatch(/'PENDING'/)
  })

  it('drops an income without both share snapshots', () => {
    expect(text()).toContain(
      "AND (cls <> 'PROFIT_INCOME' OR (senior_share_percent IS NOT NULL AND drop_share_percent IS NOT NULL))",
    )
  })

  it('signs each class: company take for income, minus the obligation for a salary, minus the amount else', () => {
    expect(text()).toContain(
      "CASE cls WHEN 'PROFIT_INCOME' THEN amount * (100 - senior_share_percent - drop_share_percent) * 0.01 WHEN 'PROFIT_SALARY' THEN -COALESCE(original_amount, amount) ELSE -amount END AS effect",
    )
    expect(text()).toContain(
      "CASE WHEN cls = 'PROFIT_SALARY' THEN COALESCE(original_currency, currency) ELSE currency END AS effect_currency",
    )
  })

  it('sums effect × the row manager share, exact, per manager / period / currency', () => {
    expect(text()).toContain(
      'SELECT manager_id, period_month, effect_currency, trim_scale(SUM(effect * manager_share_percent * 0.01))::text AS earned FROM counted WHERE manager_id IS NOT NULL AND manager_share_percent IS NOT NULL',
    )
    expect(text().endsWith('GROUP BY 1, 2, 3 ORDER BY 1, 2, 3')).toBe(true)
    expect(all().params).toStrictEqual([])
    expect(text()).toContain('manager_share_percent IS NOT NULL GROUP BY 1, 2, 3')
  })

  it('filters one manager by a bound parameter', () => {
    const one = render(managerEarnedSql({ managerId: 'mgr-1' }))
    expect(squash(one.sql)).toContain(
      'AND manager_share_percent IS NOT NULL AND manager_id = $1 GROUP BY',
    )
    expect(one.params).toEqual(['mgr-1'])
  })
})

describe('earnedRowIdsSql — the row set `earned` sums (parity with isProfitRowCounted)', () => {
  it('selects the counted ids under the same manager guards as managerEarnedSql', () => {
    const q = render(earnedRowIdsSql())
    const text = squash(q.sql)
    expect(text.startsWith('WITH classified AS ( SELECT t.id,')).toBe(true)
    expect(
      text.endsWith(
        ') SELECT id FROM counted WHERE manager_id IS NOT NULL AND manager_share_percent IS NOT NULL',
      ),
    ).toBe(true)
    expect(text).toContain("AND status::text IN ('VALIDATED', 'PENDING_PAYMENT', 'PAID')")
    expect(q.params).toStrictEqual([])
  })
})

describe('uncountedProfitRowsSql — the rows a missing snapshot leaves out (backlog 509)', () => {
  it('takes accepted profit rows that are not counted, or have a manager without a share', () => {
    const q = render(uncountedProfitRowsSql())
    const text = squash(q.sql)
    expect(text.startsWith('WITH classified AS ( SELECT t.id,')).toBe(true)
    expect(text).toContain(
      "FROM (SELECT * FROM classified WHERE cls IN ('PROFIT_INCOME', 'PROFIT_EXPENSE', 'PROFIT_SALARY', 'SETTLEMENT_EXPENSE') AND status::text IN ('VALIDATED', 'PENDING_PAYMENT', 'PAID')) c",
    )
    expect(text).toContain("CASE WHEN n.id IS NULL THEN 'NO_SHARES' ELSE 'NO_MANAGER_SHARE' END")
    expect(
      text.endsWith(
        'LEFT JOIN counted n ON n.id = c.id LEFT JOIN projects p ON p.id = c.project_id WHERE n.id IS NULL OR (c.manager_id IS NOT NULL AND c.manager_share_percent IS NULL) ORDER BY c.period_month DESC, c.id',
      ),
    ).toBe(true)
    expect(q.params).toStrictEqual([])
  })
})

describe('projectNetProfitSql', () => {
  const all = () => render(projectNetProfitSql({}))
  const text = () => squash(all().sql)

  it('sums income and project expense only (no salary, no settlement), per project / period / currency', () => {
    expect(text()).toContain(
      "SELECT project_id, period_month, effect_currency, trim_scale(SUM(effect))::text AS net_profit FROM counted WHERE cls IN ('PROFIT_INCOME', 'PROFIT_EXPENSE') AND project_id IS NOT NULL",
    )
    expect(text().endsWith('GROUP BY 1, 2, 3 ORDER BY 1, 2, 3')).toBe(true)
    expect(text()).toContain('AND project_id IS NOT NULL GROUP BY 1, 2, 3')
    expect(all().params).toStrictEqual([])
  })

  it('filters one project by a bound parameter', () => {
    const one = render(projectNetProfitSql({ projectId: 'prj-1' }))
    expect(squash(one.sql)).toContain('AND project_id IS NOT NULL AND project_id = $1 GROUP BY')
    expect(one.params).toEqual(['prj-1'])
  })
})

describe('readers map the rows', () => {
  const fakeDb = (rows: Record<string, unknown>[]) => {
    const execute = vi.fn().mockResolvedValue({ rows })
    return { db: { execute } as unknown as DatabaseService['db'], execute }
  }

  it('readManagerEarned', async () => {
    const { db, execute } = fakeDb([
      { manager_id: 'm', period_month: '2026-12', effect_currency: 'USD', earned: '-12.5' },
    ])
    await expect(readManagerEarned(db, { managerId: 'm' })).resolves.toEqual([
      { managerId: 'm', periodMonth: '2026-12', currency: 'USD', earned: '-12.5' },
    ])
    expect(render(execute.mock.calls[0]![0]).params).toEqual(['m'])
  })

  it('readProjectNetProfit', async () => {
    const { db, execute } = fakeDb([
      { project_id: 'p', period_month: '2027-01', effect_currency: 'UAH', net_profit: '100' },
    ])
    await expect(readProjectNetProfit(db, {})).resolves.toEqual([
      { projectId: 'p', periodMonth: '2027-01', currency: 'UAH', netProfit: '100' },
    ])
    expect(render(execute.mock.calls[0]![0]).sql).toContain('AS net_profit')
  })

  it('readUncountedProfitRows', async () => {
    const { db } = fakeDb([
      {
        id: 't1',
        type: 'EXPENSE',
        manager_id: 'm',
        project_name: null,
        period_month: '2026-12',
        amount: '5.000000',
        currency: 'EUR',
        reason: 'NO_MANAGER_SHARE',
      },
    ])
    await expect(readUncountedProfitRows(db)).resolves.toEqual([
      {
        transactionId: 't1',
        type: 'EXPENSE',
        managerId: 'm',
        projectName: null,
        periodMonth: '2026-12',
        amount: '5.000000',
        currency: 'EUR',
        reason: 'NO_MANAGER_SHARE',
      },
    ])
  })

  // CR-H-1: a raw `execute` returns `timestamptz` as TEXT (Drizzle's node-postgres parsers), never
  // a Date; the reader parses it, so `rateDayKey` can format it.
  it('readManagerEarnedRows parses the pg text tx_date into a Date', async () => {
    const { db, execute } = fakeDb([
      {
        id: 't1',
        project_id: 'p1',
        project_name: 'P',
        period_month: '2026-12',
        effect_currency: 'UAH',
        earned: '1845',
        tx_date: '2026-12-10 14:00:00+02',
      },
    ])
    const [row] = await readManagerEarnedRows(db, 'mgr-1')
    expect(row).toEqual({
      id: 't1',
      projectId: 'p1',
      projectName: 'P',
      periodMonth: '2026-12',
      currency: 'UAH',
      earned: '1845',
      txDate: new Date('2026-12-10T12:00:00.000Z'),
    })
    expect(row!.txDate!.toISOString()).toBe('2026-12-10T12:00:00.000Z')
    expect(render(execute.mock.calls[0]![0]).params).toEqual(['mgr-1'])
  })
})

describe('managerEarnedRowsSql', () => {
  it("lists one manager's earned rows with the transaction day and the project name", () => {
    const q = render(managerEarnedRowsSql('mgr-1'))
    const text = squash(q.sql)
    expect(text.startsWith('WITH classified AS ( SELECT t.id,')).toBe(true)
    expect(text).toContain(
      'SELECT e.id, e.project_id, p.name AS project_name, e.period_month, e.effect_currency, trim_scale(e.effect * e.manager_share_percent * 0.01)::text AS earned, t.tx_date',
    )
    expect(text).toContain(
      'FROM (SELECT * FROM counted WHERE manager_id IS NOT NULL AND manager_share_percent IS NOT NULL AND manager_id = $1) e',
    )
    expect(text).toContain(
      'JOIN transactions t ON t.id = e.id LEFT JOIN projects p ON p.id = e.project_id ORDER BY e.period_month, e.id',
    )
    expect(text.endsWith('ORDER BY e.period_month, e.id')).toBe(true)
    expect(q.params).toEqual(['mgr-1'])
  })
})
