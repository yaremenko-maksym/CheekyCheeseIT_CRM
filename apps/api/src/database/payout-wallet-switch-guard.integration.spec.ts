/**
 * Company-account removal S2 (plan §5 S2 "In-flight payouts" gate 1 + "Database backstop" H8,
 * design note D5, AC 5 guard parts): `drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql`
 * against REAL Postgres.
 *
 * Applies the ACTUAL file the way the deploy's `psql -v ON_ERROR_STOP=1 --single-transaction`
 * call does: one BEGIN / COMMIT, each statement sent as its own command (the repo pattern of
 * `role-pending-index-forward-ddl.integration.spec.ts`; no spec shells out to `psql`).
 *
 * The gates are whole-table aggregates (every PENDING request, every duplicate pair), so the spec
 * runs in a SCRATCH database `crm_scratch_pwsg_<random>` created on the server `DATABASE_URL`
 * points at, schema pushed by drizzle-kit (which builds the index WITHOUT the marker, the
 * dev / CI shape), dropped in `afterAll`. Refused by the shared `assertNotLiveDb` guard. The cases
 * run in order and each restores the state the next one expects.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch base db> \
 *     pnpm --filter @crm/api exec vitest run payout-wallet-switch-guard.integration.spec
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { splitSqlStatements } from './manual-sql-statements'
import * as schema from './schema'
import { assertNotLiveDb } from '../test/assert-not-live-db'
import { hasDatabaseUrl } from '../test/require-real-db'

const FILE = path.resolve(
  __dirname,
  '../../drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql',
)
const INDEX = 'uq_transactions_payout_confirmed_per_request'
const MARKER = 's2-payout-wallet-switch-guard:applied'
const SCRATCH_NAME = /^crm_scratch_pwsg_[0-9a-f]{12}$/

const ADMIN_ID = 'cb7c0000-0000-4000-8000-0000000000a0'
const SENIOR_ID = 'cb7c0000-0000-4000-8000-0000000000a1'
const OLD_ADMIN_ID = 'cb7c0000-0000-4000-8000-0000000000a2'
const COMPANY_WALLET = '0xAbCdEf' + '0'.repeat(34)
const ADMIN_WALLET = '0x' + '1'.repeat(40)

interface IndexState {
  def: string | null
  comment: string | null
}

describe.skipIf(!hasDatabaseUrl())('S2 payout wallet-switch guard file (2026-12-16)', () => {
  let adminPool: Pool
  let pool: Pool
  let scratchName: string
  let pushedDef: string
  let paidRequestId: string

  /** Apply the file in one transaction; the error (if any) and the NOTICE lines it raised. */
  async function apply(): Promise<{
    error: (Error & { code?: string }) | null
    notices: string[]
  }> {
    const client = await pool.connect()
    const notices: string[] = []
    const onNotice = (m: { message?: string | undefined }) => void notices.push(m.message ?? '')
    client.on('notice', onNotice)
    try {
      await client.query('BEGIN')
      try {
        for (const statement of splitSqlStatements(readFileSync(FILE, 'utf8')))
          await client.query(statement)
        await client.query('COMMIT')
        return { error: null, notices }
      } catch (e) {
        await client.query('ROLLBACK')
        return { error: e as Error, notices }
      }
    } finally {
      client.off('notice', onNotice)
      client.release()
    }
  }

  async function indexState(): Promise<IndexState> {
    const { rows } = await pool.query<{ def: string | null; comment: string | null }>(
      `SELECT pg_get_indexdef(c.oid) AS def, obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1`,
      [INDEX],
    )
    return rows[0] ?? { def: null, comment: null }
  }

  async function insertRequest(status: 'PENDING' | 'PAID'): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address, status)
       VALUES ($1, 100, 74, $2, $3) RETURNING id`,
      [SENIOR_ID, COMPANY_WALLET, status],
    )
    return rows[0]!.id
  }

  async function insertConfirmed(requestId: string, deletedAt: string | null = null) {
    await pool.query(
      `INSERT INTO transactions (type, status, amount, currency, tx_date, period_month, created_by,
                                 recipient_id, receiver_id, payout_request_id, deleted_at)
       VALUES ('PAYOUT_CONFIRMED', 'PAID', 74, 'USDT', '2026-12-10T10:00:00Z', '2026-12', $1,
               $2, $2, $3, $4)`,
      [ADMIN_ID, SENIOR_ID, requestId, deletedAt],
    )
  }

  /**
   * A PENDING obligation on a senior IOU that a pre-S2 settle already part-paid (`settled_amount`
   * > 0) from `fundingSource`. After S2 every settle is ADMIN_PERSONAL and `isFundingSourceMismatch`
   * refuses a top-up from another pot, so a COMPANY_ACCOUNT partial could never be closed (F4).
   * Returns the cleanup that deletes both rows.
   */
  async function insertPartialObligation(
    fundingSource: string | null,
    settledAmount: number | null = 30,
    status: 'PENDING' | 'PAID' | 'CANCELLED' = 'PENDING',
  ): Promise<() => Promise<void>> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO transactions (type, status, amount, currency, tx_date, period_month, created_by,
                                 recipient_id, settled_amount, funding_source)
       VALUES ('SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', 74, 'USDT', '2026-12-09T10:00:00Z',
               '2026-12', $1, $2, $3, $4) RETURNING id`,
      [ADMIN_ID, SENIOR_ID, settledAmount, fundingSource],
    )
    const txId = rows[0]!.id
    await pool.query(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, debtor_user_id,
                                        source_transaction_id, amount, status)
       VALUES ($1, 'ADMIN', $2, $3, 74, $4)`,
      [SENIOR_ID, ADMIN_ID, txId, status],
    )
    return async () => {
      await pool.query(`DELETE FROM pending_obligations WHERE source_transaction_id = $1`, [txId])
      await pool.query(`DELETE FROM transactions WHERE id = $1`, [txId])
    }
  }

  beforeAll(async () => {
    const baseUrl = process.env['DATABASE_URL']!
    assertNotLiveDb(baseUrl, 'payout-wallet-switch-guard')
    const base = new URL(baseUrl)
    scratchName = `crm_scratch_pwsg_${randomBytes(6).toString('hex')}`
    if (!SCRATCH_NAME.test(scratchName)) throw new Error(`bad scratch name ${scratchName}`)

    adminPool = new Pool({ connectionString: base.toString(), max: 1 })
    adminPool.on('error', () => undefined)
    const who = await adminPool.query('SELECT current_database() AS db')
    if (who.rows[0].db === 'crm_db') throw new Error('connected to crm_db — refusing')
    await adminPool.query(`CREATE DATABASE ${scratchName}`)

    const scratchUrl = new URL(base.toString())
    scratchUrl.pathname = `/${scratchName}`
    assertNotLiveDb(scratchUrl.toString(), 'payout-wallet-switch-guard')
    pool = new Pool({ connectionString: scratchUrl.toString(), max: 2 })
    pool.on('error', () => undefined)

    const { pushSchema } = await import('drizzle-kit/api')
    const pushed = await pushSchema(schema, drizzle(pool, { schema }) as never)
    await pushed.apply()

    const state = await indexState()
    if (state.def === null) throw new Error(`db:push did not build ${INDEX}`)
    pushedDef = state.def

    for (const [id, role, wallet, archived] of [
      [ADMIN_ID, 'ADMIN', ADMIN_WALLET, null],
      [SENIOR_ID, 'SENIOR', null, null],
      // An ARCHIVED admin on the company wallet is not a gate-2 hit (only active admins are).
      [OLD_ADMIN_ID, 'ADMIN', COMPANY_WALLET.toLowerCase(), '2026-01-01T00:00:00Z'],
    ] as const) {
      await pool.query(
        `INSERT INTO users (id, email, display_name, role, google_id, wallet_usdt_erc20, archived_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, `${id}@pwsg.test`, role, role, `g-${id}`, wallet, archived],
      )
    }
    await pool.query(`INSERT INTO company_account (wallet_address) VALUES ($1)`, [COMPANY_WALLET])
    paidRequestId = await insertRequest('PAID')
    await insertConfirmed(paidRequestId) // one credit per request: legitimate, not a duplicate
  }, 90_000)

  afterAll(async () => {
    try {
      await pool?.end()
    } finally {
      if (adminPool && scratchName && SCRATCH_NAME.test(scratchName)) {
        await adminPool.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`)
      }
      await adminPool?.end()
    }
  })

  it('refuses on a PENDING payout request and changes nothing (index stays unmarked)', async () => {
    const pendingId = await insertRequest('PENDING')
    const before = await indexState()

    const { error } = await apply()

    expect(error?.message).toBe('payout wallet-switch guard refused: pending_requests=1')
    expect(await indexState()).toEqual(before)
    expect(before.comment).toBeNull()
    await pool.query(`DELETE FROM payout_requests WHERE id = $1`, [pendingId])
  })

  it('refuses when the active ADMIN wallet equals the company wallet (case-insensitive)', async () => {
    await pool.query(`UPDATE users SET wallet_usdt_erc20 = $2 WHERE id = $1`, [
      ADMIN_ID,
      COMPANY_WALLET.toUpperCase().replace('0X', '0x'),
    ])
    const before = await indexState()

    const { error } = await apply()

    expect(error?.message).toBe(
      'payout wallet-switch guard refused: admin_wallet_is_company_wallet=1',
    )
    expect(await indexState()).toEqual(before)
    await pool.query(`UPDATE users SET wallet_usdt_erc20 = $2 WHERE id = $1`, [
      ADMIN_ID,
      ADMIN_WALLET,
    ])
  })

  it('refuses on a duplicate PAYOUT_CONFIRMED pair (trashed row included); index not created', async () => {
    await pool.query(`DROP INDEX IF EXISTS ${INDEX}`)
    await insertConfirmed(paidRequestId, '2026-12-11T10:00:00Z') // a trashed second credit

    const { error } = await apply()

    expect(error?.message).toBe('payout wallet-switch guard refused: duplicate_payout_confirmed=1')
    expect(await indexState()).toEqual({ def: null, comment: null })
    await pool.query(
      `DELETE FROM transactions WHERE payout_request_id = $1 AND deleted_at IS NOT NULL`,
      [paidRequestId],
    )
  })

  it('names every failing gate at once, counts only', async () => {
    const pendingId = await insertRequest('PENDING')
    await insertConfirmed(paidRequestId)
    const cleanPartial = await insertPartialObligation('COMPANY_ACCOUNT')

    const { error } = await apply()

    expect(error?.message).toBe(
      'payout wallet-switch guard refused: pending_requests=1, duplicate_payout_confirmed=1, ' +
        'company_funded_partial_obligations=1',
    )
    await cleanPartial()
    await pool.query(`DELETE FROM payout_requests WHERE id = $1`, [pendingId])
    await pool.query(
      `DELETE FROM transactions
        WHERE id = (SELECT id FROM transactions WHERE payout_request_id = $1
                     ORDER BY created_at DESC, id DESC LIMIT 1)`,
      [paidRequestId],
    )
  })

  it('refuses on a PENDING obligation partially settled from COMPANY_ACCOUNT; index not created', async () => {
    const cleanPartial = await insertPartialObligation('COMPANY_ACCOUNT')
    try {
      const { error } = await apply()

      expect(error?.message).toBe(
        'payout wallet-switch guard refused: company_funded_partial_obligations=1',
      )
      expect(await indexState()).toEqual({ def: null, comment: null })
    } finally {
      await cleanPartial()
    }
  })

  it.each([
    ['partially settled from ADMIN_PERSONAL', 'ADMIN_PERSONAL', 30, 'PENDING'],
    ['partially settled with a NULL marker (pre-S2 personal)', null, 30, 'PENDING'],
    ['with a COMPANY_ACCOUNT marker and nothing settled', 'COMPANY_ACCOUNT', null, 'PENDING'],
    ['already PAID despite a COMPANY_ACCOUNT partial', 'COMPANY_ACCOUNT', 30, 'PAID'],
  ] as const)('passes gate 4 for an obligation %s', async (_label, funding, settled, status) => {
    const cleanPartial = await insertPartialObligation(funding, settled, status)
    try {
      const { error } = await apply()

      expect(error).toBeNull()
      expect(await indexState()).toEqual({ def: pushedDef, comment: MARKER })
    } finally {
      await cleanPartial()
      await pool.query(`DROP INDEX IF EXISTS ${INDEX}`) // the next case expects the prod shape
    }
  })

  it('clean DB, index absent (prod shape): creates the Drizzle-identical index and sets the marker', async () => {
    expect((await indexState()).def).toBeNull()

    const { error } = await apply()

    expect(error).toBeNull()
    expect(await indexState()).toEqual({ def: pushedDef, comment: MARKER })
  })

  it('the created index rejects a second PAYOUT_CONFIRMED for one request with 23505', async () => {
    const err = await insertConfirmed(paidRequestId).then(
      () => null,
      (e: Error & { code?: string; constraint?: string }) => e,
    )
    expect(err?.code).toBe('23505')
    expect(err?.constraint).toBe(INDEX)
  })

  it('clean DB, index present without the marker (db:push shape): keeps the index and marks it', async () => {
    await pool.query(`COMMENT ON INDEX ${INDEX} IS NULL`)

    const { error } = await apply()

    expect(error).toBeNull()
    expect(await indexState()).toEqual({ def: pushedDef, comment: MARKER })
  })

  it('with the marker set, skips even with a PENDING request and without company_account', async () => {
    const pendingId = await insertRequest('PENDING')
    const cleanPartial = await insertPartialObligation('COMPANY_ACCOUNT')
    await pool.query(`ALTER TABLE company_account RENAME TO company_account_moved_away`)
    try {
      const { error, notices } = await apply()

      expect(error).toBeNull()
      expect(notices).toEqual([
        'payout wallet-switch guard: already applied (marker set), nothing to do',
      ])
      expect(await indexState()).toEqual({ def: pushedDef, comment: MARKER })
    } finally {
      await pool.query(`ALTER TABLE company_account_moved_away RENAME TO company_account`)
      await pool.query(`DELETE FROM payout_requests WHERE id = $1`, [pendingId])
      await cleanPartial()
    }
  })
})
