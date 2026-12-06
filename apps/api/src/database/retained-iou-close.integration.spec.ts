/**
 * Owner decision 2026-12-05 (A3, follow-up of #1594): the one-time prod step that closes the OPEN
 * company IOUs booked before #1594 for a share the payer already kept, plus the read-only listing of
 * what it leaves (and of shares already paid twice). Run against REAL Postgres.
 *
 * Runs the ACTUAL files, not a paraphrase:
 *   - drizzle/manual/2026-12-06_retained_iou_close_backup.sql   (creates the backup table, pre-grants)
 *   - drizzle/manual/2026-12-06_retained_iou_close.sql          (the data fix, wired into deploy)
 *   - drizzle/manual-private/2026-12-06_retained_iou_listing.sql (owner-run, read only, never wired)
 *
 * Database: a SCRATCH database `crm_scratch_riou_<random>` is created on the server `DATABASE_URL`
 * points at, the Drizzle schema is pushed into it, and it is dropped in `afterAll`. Refused if
 * `DATABASE_URL` names `crm_db`. The dataset is exactly the rows below, so every count is exact.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_<scratch> \
 *     pnpm --filter @crm/api test -- retained-iou-close.integration
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from './schema'
import { hasDatabaseUrl } from '../test/require-real-db'

const FIX_PATH = path.resolve(__dirname, '../../drizzle/manual/2026-12-06_retained_iou_close.sql')
const PREPARE_PATH = path.resolve(
  __dirname,
  '../../drizzle/manual/2026-12-06_retained_iou_close_backup.sql',
)
const LISTING_PATH = path.resolve(
  __dirname,
  '../../drizzle/manual-private/2026-12-06_retained_iou_listing.sql',
)
const BACKUP_TABLE = '_retained_iou_close_backup_20261206'
const SCRATCH_NAME = /^crm_scratch_riou_[0-9a-f]{12}$/

const ADMIN_ID = 'cb7b0000-0000-4000-8000-0000000000a0'
const PAYER_A = 'cb7b0000-0000-4000-8000-0000000000a1'
const PAYER_B = 'cb7b0000-0000-4000-8000-0000000000a2'
const PAYER_C = 'cb7b0000-0000-4000-8000-0000000000a3'
const PAYER_D = 'cb7b0000-0000-4000-8000-0000000000a4'
const SENIOR_S = 'cb7b0000-0000-4000-8000-0000000000a5'

const IOU_TYPE = { drop: 'DROP_PENDING_PAYOUT', senior: 'SENIOR_PENDING_PAYOUT' } as const

interface IouSeed {
  type: string
  creditor: string
  amount: string
  /** transactions.payout_request_id (the settle path resets it; the obligation keeps its own). */
  txPayout: string | null
  /** pending_obligations.payout_request_id */
  obPayout: string | null
  txStatus?: string
  obStatus?: string
  fundingSource?: string | null
  createdAt?: string
  deletedAt?: string | null
}

describe.skipIf(!hasDatabaseUrl())(
  'retained IOU one-time close + read-only listing (2026-12-06)',
  () => {
    let adminPool: Pool
    let pool: Pool
    let scratchName: string
    let fixSql: string
    let prepareSql: string
    let noPrepareError: unknown
    let prepareTwice: unknown
    let listingSql: string
    /** label -> { tx, ob } ids */
    const rows = new Map<string, { tx: string; ob: string }>()
    const payouts = new Map<string, string>()

    async function insertPayout(label: string, payer: string, income: string, payable: string) {
      const res = await pool.query<{ id: string }>(
        `INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address, status)
         VALUES ($1, $2, $3, $4, 'PAID') RETURNING id`,
        [payer, income, payable, '0x' + '7'.repeat(40)],
      )
      payouts.set(label, res.rows[0]!.id)
      return res.rows[0]!.id
    }

    async function insertIou(label: string, s: IouSeed) {
      const tx = await pool.query<{ id: string }>(
        `INSERT INTO transactions
           (type, status, amount, currency, tx_date, period_month, created_by, created_at,
            recipient_id, receiver_id, payout_request_id, funding_source, deleted_at)
         VALUES ($1, $2, $3, 'USDT', '2026-11-10T10:00:00Z', '2026-11', $4, $5, $6, $6, $7, $8, $9)
         RETURNING id`,
        [
          s.type,
          s.txStatus ?? 'PENDING_PAYMENT',
          s.amount,
          ADMIN_ID,
          s.createdAt ?? '2026-11-10T10:00:00Z',
          s.creditor,
          s.txPayout,
          s.fundingSource ?? null,
          s.deletedAt ?? null,
        ],
      )
      const ob = await pool.query<{ id: string }>(
        `INSERT INTO pending_obligations
           (creditor_user_id, debtor_type, source_transaction_id, amount, currency, status, payout_request_id)
         VALUES ($1, 'COMPANY', $2, $3, 'USDT', $4, $5) RETURNING id`,
        [s.creditor, tx.rows[0]!.id, s.amount, s.obStatus ?? 'PENDING', s.obPayout],
      )
      rows.set(label, { tx: tx.rows[0]!.id, ob: ob.rows[0]!.id })
    }

    /** Apply a file on one connection, returning the NOTICE lines it raised and its results. */
    async function apply(sqlText: string): Promise<{ notices: string[]; results: unknown }> {
      const client = await pool.connect()
      const notices: string[] = []
      const onNotice = (m: { message?: string }) => notices.push(m.message ?? '')
      client.on('notice', onNotice)
      try {
        const results = await client.query(sqlText)
        return { notices, results }
      } finally {
        client.off('notice', onNotice)
        client.release()
      }
    }

    async function snapshot(): Promise<Record<string, unknown>> {
      const tx = await pool.query<{ id: string; row: unknown }>(
        `SELECT id, to_jsonb(t) AS row FROM transactions t ORDER BY id`,
      )
      const ob = await pool.query<{ id: string; row: unknown }>(
        `SELECT id, to_jsonb(o) AS row FROM pending_obligations o ORDER BY id`,
      )
      return Object.fromEntries([...tx.rows, ...ob.rows].map((r) => [r.id, r.row]))
    }

    async function state(label: string) {
      const ids = rows.get(label)!
      const res = await pool.query<{
        tx_status: string
        funding_source: string | null
        ob_status: string
      }>(
        `SELECT t.status AS tx_status, t.funding_source, o.status AS ob_status
           FROM transactions t JOIN pending_obligations o ON o.source_transaction_id = t.id
          WHERE t.id = $1`,
        [ids.tx],
      )
      return res.rows[0]!
    }

    async function listing(): Promise<{ reason: string; obligation_id: string }[]> {
      const { results } = await apply(listingSql)
      const sets = (Array.isArray(results) ? results : [results]) as {
        rows: Record<string, unknown>[]
        fields?: { name: string }[]
      }[]
      const detail = sets.find(
        (s) =>
          s.fields?.some((f) => f.name === 'obligation_id') &&
          s.fields.some((f) => f.name === 'reason'),
      )
      if (!detail) throw new Error('listing returned no detail result set')
      return detail.rows as { reason: string; obligation_id: string }[]
    }

    let before: Record<string, unknown>
    let firstRun: string[]

    beforeAll(async () => {
      const base = new URL(process.env['DATABASE_URL']!)
      if (base.pathname.replace('/', '') === 'crm_db')
        throw new Error('refusing to run against crm_db')
      scratchName = `crm_scratch_riou_${randomBytes(6).toString('hex')}`
      if (!SCRATCH_NAME.test(scratchName)) throw new Error(`bad scratch name ${scratchName}`)

      adminPool = new Pool({ connectionString: base.toString(), max: 1 })
      adminPool.on('error', () => undefined)
      const who = await adminPool.query('SELECT current_database() AS db')
      if (who.rows[0].db === 'crm_db') throw new Error('connected to crm_db — refusing')
      await adminPool.query(`CREATE DATABASE ${scratchName}`)

      const scratchUrl = new URL(base.toString())
      scratchUrl.pathname = `/${scratchName}`
      pool = new Pool({ connectionString: scratchUrl.toString(), max: 4 })
      pool.on('error', () => undefined)

      const db = drizzle(pool, { schema })
      const { pushSchema } = await import('drizzle-kit/api')
      const pushed = await pushSchema(schema, db as never)
      await pushed.apply()

      for (const [id, role] of [
        [ADMIN_ID, 'ADMIN'],
        [PAYER_A, 'DROP'],
        [PAYER_B, 'DROP'],
        [PAYER_C, 'DROP'],
        [PAYER_D, 'DROP'],
        [SENIOR_S, 'SENIOR'],
      ] as const) {
        await pool.query(
          `INSERT INTO users (id, email, display_name, role, google_id) VALUES ($1, $2, $3, $4, $5)`,
          [id, `riou-${id.slice(-2)}@test.spec`, `RIOU ${id.slice(-2)}`, role, `g-${id}`],
        )
      }

      // 1. Old open IOU for the share payer A kept (kept = 100 - 74 = 26): CLOSED. The senior's
      //    IOU on the same payout belongs to another creditor: untouched.
      const pr1 = await insertPayout('pr1', PAYER_A, '100', '74')
      await insertIou('closed', {
        type: IOU_TYPE.drop,
        creditor: PAYER_A,
        amount: '26',
        txPayout: pr1,
        obPayout: pr1,
      })
      await insertIou('same-payout-senior', {
        type: IOU_TYPE.senior,
        creditor: SENIOR_S,
        amount: '10',
        txPayout: pr1,
        obPayout: pr1,
      })
      // 1b. Under a cent of rounding dust (kept 26, IOU 25.995), payout link on the obligation
      //     only (the settle reset shape): CLOSED.
      const pr5 = await insertPayout('pr5', PAYER_A, '100', '74')
      await insertIou('closed-dust', {
        type: IOU_TYPE.drop,
        creditor: PAYER_A,
        amount: '25.995',
        txPayout: null,
        obPayout: pr5,
      })

      // 2. Post-#1594 split: retained row + open remainder booked in one transaction (equal
      //    created_at). The remainder is payable: SKIPPED, and not a kept-mismatch either.
      const pr2 = await insertPayout('pr2', PAYER_B, '100', '80')
      const splitAt = '2026-12-06T09:00:00.123456Z'
      await insertIou('split-retained', {
        type: IOU_TYPE.drop,
        creditor: PAYER_B,
        amount: '20',
        txPayout: pr2,
        obPayout: pr2,
        txStatus: 'PAID',
        obStatus: 'CANCELLED',
        fundingSource: 'RETAINED',
        createdAt: splitAt,
      })
      await insertIou('split-remainder', {
        type: IOU_TYPE.drop,
        creditor: PAYER_B,
        amount: '6',
        txPayout: pr2,
        obPayout: pr2,
        createdAt: splitAt,
      })

      // 3. Open IOU of another payer's payout whose creditor is not the payer: untouched.
      const pr3 = await insertPayout('pr3', PAYER_C, '100', '74')
      await insertIou('other-payer', {
        type: IOU_TYPE.senior,
        creditor: SENIOR_S,
        amount: '26',
        txPayout: pr3,
        obPayout: pr3,
      })

      // 4. Payer D kept 10 but its old IOU says 26: not closed, listed as a kept mismatch.
      const pr4 = await insertPayout('pr4', PAYER_D, '100', '90')
      await insertIou('kept-mismatch', {
        type: IOU_TYPE.drop,
        creditor: PAYER_D,
        amount: '26',
        txPayout: pr4,
        obPayout: pr4,
      })

      // 5. A kept share already paid with money (the double payment): listed, never written.
      const pr6 = await insertPayout('pr6', PAYER_A, '100', '74')
      await insertIou('paid-twice', {
        type: IOU_TYPE.drop,
        creditor: PAYER_A,
        amount: '26',
        txPayout: null,
        obPayout: pr6,
        txStatus: 'PAID',
        obStatus: 'PAID',
        fundingSource: 'COMPANY_ACCOUNT',
      })

      // 6. Open IOU with no payout link at all (payer unknown, SO-1 fail-open): listed, untouched.
      await insertIou('unresolved', {
        type: IOU_TYPE.drop,
        creditor: PAYER_A,
        amount: '26',
        txPayout: null,
        obPayout: null,
      })

      // 7. Soft-deleted old open payer IOU: untouched, not listed.
      const pr7 = await insertPayout('pr7', PAYER_A, '100', '74')
      await insertIou('soft-deleted', {
        type: IOU_TYPE.drop,
        creditor: PAYER_A,
        amount: '26',
        txPayout: pr7,
        obPayout: pr7,
        deletedAt: '2026-11-11T10:00:00Z',
      })

      fixSql = readFileSync(FIX_PATH, 'utf-8')
      prepareSql = readFileSync(PREPARE_PATH, 'utf-8')
      listingSql = readFileSync(LISTING_PATH, 'utf-8')
      before = await snapshot()
      // The close file never creates its backup table: without the prepare file it fails loud.
      noPrepareError = await apply(fixSql).then(
        () => null,
        (e: unknown) => e,
      )
      await apply(prepareSql)
      prepareTwice = await apply(prepareSql).then(
        () => null,
        (e: unknown) => e,
      )
      firstRun = (await apply(fixSql)).notices
    }, 60_000)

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

    it('refuses to run (and writes nothing) before the prepare file created the backup table', () => {
      expect(String((noPrepareError as Error | null)?.message)).toContain(
        'retained iou close: backup table _retained_iou_close_backup_20261206 is missing',
      )
    })

    it('the prepare file is idempotent; the close run marks the backup table', async () => {
      expect(prepareTwice).toBeNull()
      const marker = await pool.query<{ c: string | null }>(
        `SELECT obj_description('public.${BACKUP_TABLE}'::regclass, 'pg_class') AS c`,
      )
      expect(marker.rows[0]!.c).not.toBeNull() // set by the close run in beforeAll
    })

    it('prints aggregate counts only on the first run', () => {
      expect(firstRun).toEqual([
        'retained iou close: prior_run=false',
        'retained iou close: candidates=3 closed=2 left_kept_mismatch=1 open_payer_unresolved=1',
      ])
    })

    it('closes exactly the old open IOUs whose payer kept the same amount', async () => {
      for (const label of ['closed', 'closed-dust']) {
        expect(await state(label)).toEqual({
          tx_status: 'PAID',
          funding_source: 'RETAINED',
          ob_status: 'CANCELLED',
        })
      }
      const backup = await pool.query<{
        obligation_id: string
        transaction_id: string
        prior_funding_source: string | null
      }>(
        `SELECT obligation_id, transaction_id, prior_funding_source FROM ${BACKUP_TABLE} ORDER BY obligation_id`,
      )
      const expected = ['closed', 'closed-dust'].map((l) => rows.get(l)!)
      expect(backup.rows.map((r) => r.obligation_id).sort()).toEqual(
        expected.map((r) => r.ob).sort(),
      )
      expect(backup.rows.map((r) => r.transaction_id).sort()).toEqual(
        expected.map((r) => r.tx).sort(),
      )
      expect(backup.rows.every((r) => r.prior_funding_source === null)).toBe(true)
    })

    it('leaves every other row byte-for-byte as it was', async () => {
      const after = await snapshot()
      const closed = new Set(['closed', 'closed-dust'].flatMap((l) => Object.values(rows.get(l)!)))
      const untouched = Object.keys(before).filter((id) => !closed.has(id))
      expect(untouched.length).toBe(Object.keys(before).length - 4)
      for (const id of untouched) expect(after[id]).toEqual(before[id])
    })

    it('a second run changes nothing and does not fail', async () => {
      const mid = await snapshot()
      const { notices } = await apply(fixSql)
      expect(notices).toEqual([
        'retained iou close: prior_run=true; already applied, skipped (closable_now=0)',
      ])
      expect(await snapshot()).toEqual(mid)
    })

    it('marks the run even when nothing is closed, so a later run never closes rows', async () => {
      const client = await pool.connect()
      const notices: string[] = []
      const onNotice = (m: { message?: string }) => notices.push(m.message ?? '')
      client.on('notice', onNotice)
      try {
        await client.query('BEGIN')
        await client.query(`COMMENT ON TABLE public.${BACKUP_TABLE} IS NULL`)
        await client.query(`DELETE FROM public.${BACKUP_TABLE}`)
        await client.query(`UPDATE transactions SET deleted_at = now() WHERE deleted_at IS NULL`)
        await client.query(fixSql)
        await client.query(fixSql)
        expect(notices).toEqual([
          'retained iou close: prior_run=false',
          'retained iou close: candidates=0 closed=0 left_kept_mismatch=0 open_payer_unresolved=0',
          'retained iou close: prior_run=true; already applied, skipped (closable_now=0)',
        ])
      } finally {
        await client.query('ROLLBACK')
        client.off('notice', onNotice)
        client.release()
      }
    })

    it('the read-only listing returns the kept mismatch, the unresolved payer and the double payment', async () => {
      const mid = await snapshot()
      const listed = await listing()
      const byReason = (reason: string) =>
        listed
          .filter((r) => r.reason === reason)
          .map((r) => r.obligation_id)
          .sort()
      expect(byReason('KEPT_MISMATCH')).toEqual([rows.get('kept-mismatch')!.ob])
      expect(byReason('PAYER_UNRESOLVED')).toEqual([rows.get('unresolved')!.ob])
      expect(byReason('PAID_TWICE')).toEqual([rows.get('paid-twice')!.ob])
      expect(listed).toHaveLength(3)
      // closed and kept-mismatch are disjoint and together are every candidate
      const closed = ['closed', 'closed-dust'].map((l) => rows.get(l)!.ob)
      expect(closed.filter((id) => byReason('KEPT_MISMATCH').includes(id))).toEqual([])
      expect(await snapshot()).toEqual(mid)
    })

    it('the listing returns only ids, amounts, currency, dates and the reason', async () => {
      const listed = await listing()
      const allowed = new Set([
        'reason',
        'reason_rows',
        'reason_total_amount',
        'obligation_id',
        'transaction_id',
        'payout_request_id',
        'type',
        'amount',
        'currency',
        'payer_iou_total',
        'kept_amount',
        'tx_date',
        'created_at',
      ])
      for (const key of Object.keys(listed[0]!)) expect(allowed.has(key)).toBe(true)
      // per-reason aggregates ride on every line (window sums)
      const mismatch = listed.find((r) => r.reason === 'KEPT_MISMATCH') as unknown as {
        reason_rows: string
        reason_total_amount: string
      }
      expect(Number(mismatch.reason_rows)).toBe(1)
      expect(Number(mismatch.reason_total_amount)).toBe(26)
    })
  },
)
