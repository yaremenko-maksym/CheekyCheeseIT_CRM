import type { UncountedProfitRow } from '@crm/shared'
import { sql, type SQL } from 'drizzle-orm'

import type { DatabaseService } from '../database/database.service'
import type { currencyEnum } from '../database/schema'
import { ACCEPTED_TX_STATUSES } from './accepted-tx-status'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
import {
  EARNED_CLASSES,
  EXPENSE_SCOPE_CLASS,
  typesWithRule,
  type ProfitClass,
  type ProfitTypeRule,
} from './profit-layer'

/**
 * Manager-role plan PR 6 (design §4.2, §4.6): the read of the profit layer. One statement per
 * call, no locks; everything below is built from the constants of `profit-layer.ts`. The SQL is
 * authoritative for sums. `classifyRow` and `isProfitRowCounted` are its TS twins, pinned to it row
 * by row by `profit-layer-parity.integration.spec.ts`; the SQL text is pinned by
 * `profit-layer-sql.spec.ts`.
 *
 * Money is summed in Postgres `numeric`, never a JS number: shares multiply by `0.01` (exact in
 * `numeric`, unlike a division whose scale Postgres picks), and the result comes back as text.
 * Rows are grouped by currency and never converted: per-row historical NBU conversion is PR 8.
 *
 * Signs: every amount is stored positive. An income adds the company take
 * `gross × (100 − senior% − drop%) %`; a project expense, a junior salary and a manager-settlement
 * expense subtract their amount (a salary its obligation, `original_amount` once paid in another
 * currency). `earned` = Σ effect × the row's `managerSharePercent` %; a negative month stays
 * negative (no floor).
 */

type Currency = (typeof currencyEnum.enumValues)[number]

// Constants only: every value quoted below is a compile-time constant of this module or an enum
// value, never input, so it does no escaping. Caller input goes through bound `sql` parameters.
const quote = (value: string): string => `'${value}'`
const inList = (values: readonly string[]): string => values.map(quote).join(', ')
const typeIn = (rule: ProfitTypeRule): string => `t.type::text IN (${inList(typesWithRule(rule))})`

const expenseScopeCase = Object.entries(EXPENSE_SCOPE_CLASS)
  .map(([scope, cls]) => `WHEN ${quote(scope)} THEN ${quote(cls)}`)
  .join(' ')

const PROFIT_CLASS_TEXT = `CASE
  WHEN t.id IN (SELECT closing_transaction_id FROM pending_obligations WHERE closing_transaction_id IS NOT NULL) THEN 'CASH'
  WHEN ${typeIn('PROFIT_INCOME')} THEN 'PROFIT_INCOME'
  WHEN ${typeIn('BY_EXPENSE_SCOPE')} THEN CASE t.expense_scope::text ${expenseScopeCase} ELSE 'NEVER' END
  WHEN ${typeIn('BY_SALARY_RECEIVER')} THEN CASE WHEN r.role::text = 'JUNIOR' OR t.manager_id IS NOT NULL THEN 'PROFIT_SALARY' ELSE 'NEVER' END
  WHEN ${typeIn('CASH')} THEN 'CASH'
  ELSE 'NEVER' END`

/** `classifyRow` in SQL, over `transactions t LEFT JOIN users r ON r.id = t.receiver_id`. */
export const PROFIT_CLASS_SQL: SQL = sql.raw(PROFIT_CLASS_TEXT)

const PROJECT_CLASSES: readonly ProfitClass[] = ['PROFIT_INCOME', 'PROFIT_EXPENSE']

/** The class and status conditions of a profit row, before the snapshot guards. */
const PROFIT_ROW_TEXT = `cls IN (${inList(EARNED_CLASSES)})
    AND status::text IN (${inList(ACCEPTED_TX_STATUSES)})`

/**
 * The counted rows of the layer with their signed effect. With `EARNED_ROW_FILTER` on top this is
 * the row set of `isProfitRowCounted`; project net profit reads it without that filter.
 */
const COUNTED_CTE_TEXT = `WITH classified AS (
  SELECT t.id, t.manager_id, t.manager_share_percent, t.project_id, t.period_month, t.status,
    t.amount, t.currency, t.original_amount, t.original_currency,
    t.senior_share_percent, t.drop_share_percent,
    ${PROFIT_CLASS_TEXT} AS cls
  FROM transactions t LEFT JOIN users r ON r.id = t.receiver_id
  WHERE t.deleted_at IS NULL
    AND t.period_month > ${quote(LEGACY_LAST_PERIOD_MONTH)}
), counted AS (
  SELECT id, cls, manager_id, manager_share_percent, project_id, period_month,
    CASE cls
      WHEN 'PROFIT_INCOME' THEN amount * (100 - senior_share_percent - drop_share_percent) * 0.01
      WHEN 'PROFIT_SALARY' THEN -COALESCE(original_amount, amount)
      ELSE -amount END AS effect,
    CASE WHEN cls = 'PROFIT_SALARY' THEN COALESCE(original_currency, currency) ELSE currency END AS effect_currency
  FROM classified
  WHERE ${PROFIT_ROW_TEXT}
    AND (cls <> 'PROFIT_INCOME' OR (senior_share_percent IS NOT NULL AND drop_share_percent IS NOT NULL))
)`
const COUNTED_CTE = sql.raw(COUNTED_CTE_TEXT)

/** A row of `counted` that belongs to a manager's `earned`. */
const EARNED_ROW_FILTER = 'manager_id IS NOT NULL AND manager_share_percent IS NOT NULL'

/** The ids of the rows `managerEarnedSql` sums: the SQL side of the `isProfitRowCounted` parity. */
export function earnedRowIdsSql(): SQL {
  return sql.raw(`${COUNTED_CTE_TEXT}\nSELECT id FROM counted WHERE ${EARNED_ROW_FILTER}`)
}

const GROUPED = sql.raw('GROUP BY 1, 2, 3 ORDER BY 1, 2, 3')

/** `earned` (profit part) per manager per period per currency (AC 3). */
export function managerEarnedSql(filter: { managerId?: string }): SQL {
  const one = filter.managerId === undefined ? sql`` : sql` AND manager_id = ${filter.managerId}`
  return sql`${COUNTED_CTE}
SELECT manager_id, period_month, effect_currency,
  trim_scale(SUM(effect * manager_share_percent * 0.01))::text AS earned
FROM counted
WHERE ${sql.raw(EARNED_ROW_FILTER)}${one}
${GROUPED}`
}

/**
 * Manager-role plan PR 9a (AC 4, AC 7): one manager's `earned` row by row, with the row's business
 * date (so it is converted at its own day's NBU rate) and its project (the drill-down). The same
 * counted rows and the same `effect × manager_share_percent × 0.01` as `managerEarnedSql`; the
 * earned filter runs inside the subquery because its columns are unqualified.
 */
export function managerEarnedRowsSql(managerId: string): SQL {
  return sql`${COUNTED_CTE}
SELECT e.id, e.project_id, p.name AS project_name, e.period_month, e.effect_currency,
  trim_scale(e.effect * e.manager_share_percent * 0.01)::text AS earned, t.tx_date
FROM (SELECT * FROM counted WHERE ${sql.raw(EARNED_ROW_FILTER)} AND manager_id = ${managerId}) e
JOIN transactions t ON t.id = e.id
LEFT JOIN projects p ON p.id = e.project_id
ORDER BY e.period_month, e.id`
}

/** Net profit per project per period per currency, for reports. A junior salary belongs to a
 * manager, not a project (design §4.4), and a settlement expense to a manager: neither is here. */
export function projectNetProfitSql(filter: { projectId?: string }): SQL {
  const one = filter.projectId === undefined ? sql`` : sql` AND project_id = ${filter.projectId}`
  return sql`${COUNTED_CTE}
SELECT project_id, period_month, effect_currency, trim_scale(SUM(effect))::text AS net_profit
FROM counted
WHERE cls IN (${sql.raw(inList(PROJECT_CLASSES))}) AND project_id IS NOT NULL${one}
${GROUPED}`
}

/**
 * Backlog 509: the profit rows the guards above leave out because a snapshot is missing. An income
 * without both share snapshots is in no figure at all; a row with a manager but no manager share is
 * in the project figure only. A row without a manager is not listed: it is the normal state of a
 * project that has none, and a later assignment never rewrites its rows.
 */
export function uncountedProfitRowsSql(): SQL {
  return sql`${COUNTED_CTE}
SELECT c.id, t.type::text AS type, c.manager_id, p.name AS project_name, c.period_month,
  c.amount::text AS amount, c.currency,
  CASE WHEN n.id IS NULL THEN 'NO_SHARES' ELSE 'NO_MANAGER_SHARE' END AS reason
FROM (SELECT * FROM classified WHERE ${sql.raw(PROFIT_ROW_TEXT)}) c
JOIN transactions t ON t.id = c.id
LEFT JOIN counted n ON n.id = c.id
LEFT JOIN projects p ON p.id = c.project_id
WHERE n.id IS NULL OR (c.manager_id IS NOT NULL AND c.manager_share_percent IS NULL)
ORDER BY c.period_month DESC, c.id`
}

/**
 * One manager's `earned` for one period in one currency. The figure is per currency and
 * unconverted (per-row historical NBU conversion is PR 8) and unrounded (exact `numeric`, trailing
 * zeros trimmed). Scales: `amount` is `numeric(18,6)` and every share an integer, so each `× 0.01`
 * adds 2 decimals: an income effect has up to 8, a cost effect 6; `earned` has up to 10 when an
 * income is in the sum, 8 otherwise; project net profit up to 8. A consumer converts per row
 * first, then rounds once at the aggregate it shows or pays.
 */
export interface ManagerEarnedRow {
  managerId: string
  periodMonth: string
  currency: Currency
  /** Exact decimal as text; negative when costs exceed the company take. */
  earned: string
}

export interface ProjectNetProfitRow {
  projectId: string
  periodMonth: string
  currency: Currency
  netProfit: string
}

/** One row of `managerEarnedRowsSql`: exact `earned` text in `currency`, unconverted. */
export interface ManagerEarnedRowDetail {
  id: string
  projectId: string | null
  projectName: string | null
  periodMonth: string
  currency: Currency
  earned: string
  txDate: Date | null
}

type Db = Pick<DatabaseService['db'], 'execute'>

export async function readManagerEarned(
  db: Db,
  filter: { managerId?: string },
): Promise<ManagerEarnedRow[]> {
  const { rows } = await db.execute(managerEarnedSql(filter))
  return rows.map((row) => ({
    managerId: row.manager_id as string,
    periodMonth: row.period_month as string,
    currency: row.effect_currency as Currency,
    earned: row.earned as string,
  }))
}

export async function readProjectNetProfit(
  db: Db,
  filter: { projectId?: string },
): Promise<ProjectNetProfitRow[]> {
  const { rows } = await db.execute(projectNetProfitSql(filter))
  return rows.map((row) => ({
    projectId: row.project_id as string,
    periodMonth: row.period_month as string,
    currency: row.effect_currency as Currency,
    netProfit: row.net_profit as string,
  }))
}

export async function readUncountedProfitRows(db: Db): Promise<UncountedProfitRow[]> {
  const { rows } = await db.execute(uncountedProfitRowsSql())
  return rows.map((row) => ({
    transactionId: row.id as string,
    type: row.type as string,
    managerId: row.manager_id as string | null,
    projectName: row.project_name as string | null,
    periodMonth: row.period_month as string,
    amount: row.amount as string,
    currency: row.currency as Currency,
    reason: row.reason as UncountedProfitRow['reason'],
  }))
}

export async function readManagerEarnedRows(
  db: Db,
  managerId: string,
): Promise<ManagerEarnedRowDetail[]> {
  const { rows } = await db.execute(managerEarnedRowsSql(managerId))
  return rows.map((row) => ({
    id: row.id as string,
    projectId: row.project_id as string | null,
    projectName: row.project_name as string | null,
    periodMonth: row.period_month as string,
    currency: row.effect_currency as Currency,
    earned: row.earned as string,
    // CR-H-1: `tx_date` is a NOT NULL timestamptz, but a raw `execute` returns it as TEXT
    // (Drizzle's node-postgres type parsers), so it is parsed here, as Drizzle's own column does.
    txDate: new Date(row.tx_date as string),
  }))
}
