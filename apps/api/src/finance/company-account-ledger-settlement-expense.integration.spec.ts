import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { hasDatabaseUrl } from '../test/require-real-db'
import { computeCompanyAccountBalanceForDisplay } from './company-account-balance'

/**
 * Manager-role plan PR 7a, item 5 (SPEC-L-2): the company-account ledger debits a manager
 * settlement EXPENSE paid from the company wallet (scope `MANAGER_SETTLEMENT`, funding source
 * `COMPANY_ACCOUNT`, USDT, PAID) through the existing EXPENSE term, and a `MANAGER_PAYOUT` paid
 * from it through the 10th term. Real Postgres, no mocks.
 *
 * Every case runs in one REPEATABLE READ transaction that is always rolled back: the balance is a
 * sum over the whole shared scratch DB, so the snapshot keeps other specs' writes out of the
 * before/after delta, and nothing this spec books survives it.
 *
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7a \
 *     pnpm --filter @crm/api test -- company-account-ledger-settlement-expense.integration
 */

const ADMIN_ID = 'cb7a0000-0000-4000-aa00-000000000001'
const ROLLBACK = new Error('rollback: this spec never commits')

let pool: Pool
let db: ReturnType<typeof drizzle<typeof schema>>

interface Row {
  type: 'EXPENSE' | 'MANAGER_PAYOUT'
  status: string
  amount: number
  scope?: string | null
  funding?: string | null
  currency?: string
}

/** The balance change the given rows cause, measured inside one rolled-back snapshot. */
async function balanceDelta(rows: Row[]): Promise<number> {
  let delta = Number.NaN
  await db
    .transaction(
      async (dbtx: DrizzleTx) => {
        const before = (await computeCompanyAccountBalanceForDisplay(dbtx)).balance
        await dbtx.execute(
          sql`INSERT INTO users (id, email, display_name, role)
                     VALUES (${ADMIN_ID}, 'ledger-settlement@spec.test', 'Ledger spec admin', 'ADMIN')
                     ON CONFLICT (id) DO NOTHING`,
        )
        for (const row of rows) {
          await dbtx.execute(
            sql`INSERT INTO transactions (type, status, amount, currency, tx_date, period_month,
                         created_by, expense_scope, funding_source)
                       VALUES (${row.type}::transaction_type, ${row.status}::transaction_status,
                         ${row.amount}, ${row.currency ?? 'USDT'}, '2026-12-02'::date, '2026-12',
                         ${ADMIN_ID}, ${row.scope ?? null}::expense_scope, ${row.funding ?? null})`,
          )
        }
        const after = (await computeCompanyAccountBalanceForDisplay(dbtx)).balance
        delta = Math.round((after - before) * 100) / 100
        throw ROLLBACK
      },
      { isolationLevel: 'repeatable read' },
    )
    .catch((error: unknown) => {
      if (error !== ROLLBACK) throw error
    })
  return delta
}

describe.skipIf(!hasDatabaseUrl())(
  'company-account ledger: manager settlement paid from the company wallet (real DB)',
  () => {
    beforeAll(async () => {
      pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
      const { rows } = await pool.query<{ db: string }>('SELECT current_database() AS db')
      if (rows[0]?.db === 'crm_db') throw new Error('refusing to run against the live crm_db')
      db = drizzle(pool, { schema })
    })

    afterAll(async () => {
      await pool?.end()
    })

    it('a settlement EXPENSE paid from the company wallet debits the balance', async () => {
      const delta = await balanceDelta([
        {
          type: 'EXPENSE',
          status: 'PAID',
          amount: 37,
          scope: 'MANAGER_SETTLEMENT',
          funding: 'COMPANY_ACCOUNT',
        },
      ])
      expect(delta).toBe(-37)
    })

    it('a MANAGER_PAYOUT paid from the company wallet debits the balance (10th term)', async () => {
      const delta = await balanceDelta([
        { type: 'MANAGER_PAYOUT', status: 'PAID', amount: 11, funding: 'COMPANY_ACCOUNT' },
      ])
      expect(delta).toBe(-11)
    })

    it('controls: unpaid, partner-paid, or not on the company wallet leaves the balance alone', async () => {
      const delta = await balanceDelta([
        {
          type: 'EXPENSE',
          status: 'PENDING',
          amount: 5,
          scope: 'MANAGER_SETTLEMENT',
          funding: 'COMPANY_ACCOUNT',
        },
        { type: 'EXPENSE', status: 'PAID', amount: 7, scope: 'MANAGER_SETTLEMENT', funding: null },
        { type: 'MANAGER_PAYOUT', status: 'PAID', amount: 3, funding: null },
      ])
      expect(delta).toBe(0)
    })
  },
)
