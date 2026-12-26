/**
 * Owner decisions 2026-12-05 / 2026-12-06 (A3, follow-up of #1594): the one-time prod step that
 * closes the OPEN company IOUs booked before #1594 for a share the payer already kept, plus the
 * read-only listing of what it leaves (and of shares already paid with money). Run against REAL
 * Postgres.
 *
 * Runs the ACTUAL files, not a paraphrase:
 *   - drizzle/manual/2026-12-06_retained_iou_close_backup.sql   (creates the backup table, pre-grants)
 *   - drizzle/manual/2026-12-06_retained_iou_close.sql          (the data fix, wired into deploy)
 *   - drizzle/manual-private/2026-12-06_retained_iou_listing.sql (owner-run, read only, never wired)
 * Settled IOUs are written by the REAL settle (`settleObligationInTx`), not an invented shape.
 *
 * Database: a SCRATCH database `crm_scratch_riou_<random>` is created on the server `DATABASE_URL`
 * points at, the Drizzle schema is pushed into it, and it is dropped in `afterAll`. Refused by the
 * shared `assertNotLiveDb` guard. The dataset is exactly the rows below, so every count is exact.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch base db> \
 *     pnpm --filter @crm/api exec vitest run retained-iou-close.integration.spec
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from './schema'
import type { DrizzleTx } from './types'
import { settleObligationInTx } from '../finance/pending-settlement-tx.util'
import { assertNotLiveDb } from '../test/assert-not-live-db'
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
const PAYER_E = 'cb7b0000-0000-4000-8000-0000000000a6'
const PAYER_F = 'cb7b0000-0000-4000-8000-0000000000a7'

const IOU_TYPE = { drop: 'DROP_PENDING_PAYOUT', senior: 'SENIOR_PENDING_PAYOUT' } as const
const CLOSED = [
  'closed',
  'closed-dust',
  'closed-plus-cent',
  'closed-minus-cent',
  'sum-half-1',
  'sum-half-2',
]

interface IouSeed {
  type: string
  creditor: string
  amount: string
  /** pending_obligations.amount, when it must differ from the transaction amount. */
  obAmount?: string
  /** transactions.payout_request_id (the settle path resets it; the obligation keeps its own). */
  txPayout: string | null
  /** pending_obligations.payout_request_id */
  obPayout: string | null
  txStatus?: string
  obStatus?: string
  fundingSource?: string | null
  currency?: string
  createdAt?: string
  deletedAt?: string | null
}

type Row = Record<string, unknown>
type Queryable = Pick<Pool | PoolClient, 'query'>

/** A snapshot row without `updated_at` (a rollback rewrites it; every other column must match). */
const withoutUpdatedAt = (snap: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(snap).map(([id, r]) => {
      const { updated_at: _ignored, ...rest } = r as Row
      return [id, rest]
    }),
  )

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
    let forced: { error: unknown; backupRows: number; marker: unknown; snap: Row }
    let locked: { error: unknown; backupRows: number; marker: unknown; snap: Row }
    const drifted = new Map<
      string,
      { error: unknown; backupRows: number; marker: unknown; snap: Row }
    >()
    /** label -> { tx, ob } ids */
    const rows = new Map<string, { tx: string; ob: string }>()

    async function insertPayout(payer: string, income: string, payable: string) {
      const res = await pool.query<{ id: string }>(
        `INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address, status)
         VALUES ($1, $2, $3, $4, 'PAID') RETURNING id`,
        [payer, income, payable, '0x' + '7'.repeat(40)],
      )
      return res.rows[0]!.id
    }

    async function insertIou(label: string, s: IouSeed) {
      const tx = await pool.query<{ id: string }>(
        `INSERT INTO transactions
           (type, status, amount, currency, tx_date, period_month, created_by, created_at,
            recipient_id, receiver_id, payout_request_id, funding_source, deleted_at)
         VALUES ($1, $2, $3, $10, '2026-11-10T10:00:00Z', '2026-11', $4, $5, $6, $6, $7, $8, $9)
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
          s.currency ?? 'USDT',
        ],
      )
      const ob = await pool.query<{ id: string }>(
        `INSERT INTO pending_obligations
           (creditor_user_id, debtor_type, source_transaction_id, amount, currency, status, payout_request_id)
         VALUES ($1, 'COMPANY', $2, $3, $6, $4, $5) RETURNING id`,
        [
          s.creditor,
          tx.rows[0]!.id,
          s.obAmount ?? s.amount,
          s.obStatus ?? 'PENDING',
          s.obPayout,
          s.currency ?? 'USDT',
        ],
      )
      rows.set(label, { tx: tx.rows[0]!.id, ob: ob.rows[0]!.id })
    }

    /** Settle a drop IOU through the REAL settle writer (no company-account debit). */
    async function settle(label: string, amount: string) {
      const ids = rows.get(label)!
      const db = drizzle(pool, { schema })
      await db.transaction((dbtx) =>
        settleObligationInTx(dbtx as unknown as DrizzleTx, {
          obligation: { id: ids.ob, amount, sourceTransactionId: ids.tx },
          actor: { id: ADMIN_ID },
          funding: undefined,
          isDropObligation: true,
          currency: 'USDT',
          senderId: ADMIN_ID,
          senderLabel: 'riou-spec',
          settledAmountThisSettle: Number(amount),
          sourceSettledAmount: null,
          sourceSeniorSharePercent: null,
          sourceDropSharePercent: null,
          originalAmount: undefined,
          originalCurrency: undefined,
          exchangeRate: undefined,
          txDateToWrite: undefined,
          sourceTxDate: null,
        }),
      )
    }

    /**
     * Reopen a settled drop IOU with the column writes of the income-edit revert (the `isSettled`
     * branch of apps/api/src/finance/edit-cascade-apply.util.ts): obligation back to PENDING with
     * the new debt, row back to DROP_PENDING_PAYOUT / PENDING_PAYMENT with the share percent, the
     * fx triplet cleared; the accumulator, receipt, payer, date and currency (settled_amount,
     * funding_source, ...) kept. Omitted, as irrelevant to the close: the `notes` text and the
     * CASCADE_REOPEN audit row.
     */
    async function revertReopen(label: string, newAmount: string) {
      const ids = rows.get(label)!
      await pool.query(
        `UPDATE pending_obligations SET status = 'PENDING', closing_transaction_id = NULL, amount = $2,
                updated_at = now() WHERE id = $1 AND status = 'PAID'`,
        [ids.ob, newAmount],
      )
      await pool.query(
        `UPDATE transactions SET type = 'DROP_PENDING_PAYOUT', status = 'PENDING_PAYMENT', amount = $2,
                drop_share_percent = 26, original_amount = NULL, original_currency = NULL,
                exchange_rate = NULL, updated_at = now() WHERE id = $1`,
        [ids.tx, newAmount],
      )
    }

    /** Apply a file on one connection, returning the NOTICE lines it raised and its results. */
    async function apply(sqlText: string): Promise<{ notices: string[]; results: unknown }> {
      const client = await pool.connect()
      const notices: string[] = []
      const onNotice = (m: { message?: string | undefined }) => void notices.push(m.message ?? '')
      client.on('notice', onNotice)
      try {
        const results = await client.query(sqlText)
        return { notices, results }
      } finally {
        client.off('notice', onNotice)
        client.release()
      }
    }

    async function snapshot(q: Queryable = pool): Promise<Row> {
      const tx = await q.query<{ id: string; row: unknown }>(
        `SELECT id, to_jsonb(t) AS row FROM transactions t ORDER BY id`,
      )
      const ob = await q.query<{ id: string; row: unknown }>(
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
           FROM transactions t JOIN pending_obligations o ON o.id = $2
          WHERE t.id = $1`,
        [ids.tx, ids.ob],
      )
      return res.rows[0]!
    }

    async function listing(): Promise<Row[]> {
      const { results } = await apply(listingSql)
      const sets = (Array.isArray(results) ? results : [results]) as {
        rows: Row[]
        fields?: { name: string }[]
      }[]
      const detail = sets.find(
        (s) =>
          s.fields?.some((f) => f.name === 'obligation_id') &&
          s.fields.some((f) => f.name === 'reason'),
      )
      if (!detail) throw new Error('listing returned no detail result set')
      return detail.rows
    }

    let before: Row
    let firstRun: string[]

    beforeAll(async () => {
      const baseUrl = process.env['DATABASE_URL']!
      assertNotLiveDb(baseUrl, 'retained-iou-close')
      const base = new URL(baseUrl)
      scratchName = `crm_scratch_riou_${randomBytes(6).toString('hex')}`
      if (!SCRATCH_NAME.test(scratchName)) throw new Error(`bad scratch name ${scratchName}`)

      adminPool = new Pool({ connectionString: base.toString(), max: 1 })
      adminPool.on('error', () => undefined)
      const who = await adminPool.query('SELECT current_database() AS db')
      if (who.rows[0].db === 'crm_db') throw new Error('connected to crm_db — refusing')
      await adminPool.query(`CREATE DATABASE ${scratchName}`)

      const scratchUrl = new URL(base.toString())
      scratchUrl.pathname = `/${scratchName}`
      assertNotLiveDb(scratchUrl.toString(), 'retained-iou-close')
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
        [PAYER_E, 'DROP'],
        [PAYER_F, 'DROP'],
      ] as const) {
        await pool.query(
          `INSERT INTO users (id, email, display_name, role, google_id) VALUES ($1, $2, $3, $4, $5)`,
          [id, `riou-${id.slice(-2)}@test.spec`, `RIOU ${id.slice(-2)}`, role, `g-${id}`],
        )
      }
      const drop = (
        creditor: string,
        amount: string,
        pr: string | null,
        extra?: Partial<IouSeed>,
      ) => ({
        type: IOU_TYPE.drop,
        creditor,
        amount,
        txPayout: pr,
        obPayout: pr,
        ...extra,
      })

      // 1. Old open IOU for the share payer A kept (kept = 100 - 74 = 26): CLOSED. The senior's
      //    IOU on the same payout belongs to another creditor: untouched.
      const pr1 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('closed', drop(PAYER_A, '26', pr1))
      await insertIou('same-payout-senior', {
        ...drop(SENIOR_S, '10', pr1),
        type: IOU_TYPE.senior,
      })
      // 1b. Under a cent of rounding dust (kept 26, IOU 25.995), payout link on the obligation
      //     only (the settle reset shape): CLOSED.
      const pr5 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('closed-dust', drop(PAYER_A, '25.995', null, { obPayout: pr5 }))

      // 2. Post-#1594 split: retained row + open remainder booked in one transaction (equal
      //    created_at). The remainder is payable: SKIPPED, and not listed either.
      const pr2 = await insertPayout(PAYER_B, '100', '80')
      const splitAt = '2026-12-06T09:00:00.123456Z'
      await insertIou(
        'split-retained',
        drop(PAYER_B, '20', pr2, {
          txStatus: 'PAID',
          obStatus: 'CANCELLED',
          fundingSource: 'RETAINED',
          createdAt: splitAt,
        }),
      )
      await insertIou('split-remainder', drop(PAYER_B, '6', pr2, { createdAt: splitAt }))
      // 2b. The same split, remainder then paid by the REAL settle (type flips to PAYOUT_DROP,
      //     row link reset): the retained sibling still matches through the type mapping, so the
      //     paid remainder is never a payer IOU and never listed as PAID_TWICE.
      const pr13 = await insertPayout(PAYER_B, '100', '80')
      const splitPaidAt = '2026-12-06T09:30:00.654321Z'
      await insertIou(
        'split-paid-retained',
        drop(PAYER_B, '20', pr13, {
          txStatus: 'PAID',
          obStatus: 'CANCELLED',
          fundingSource: 'RETAINED',
          createdAt: splitPaidAt,
        }),
      )
      await insertIou('split-paid-remainder', drop(PAYER_B, '6', pr13, { createdAt: splitPaidAt }))
      await settle('split-paid-remainder', '6')

      // 3. Open IOU of another payer's payout whose creditor is not the payer: untouched.
      const pr3 = await insertPayout(PAYER_C, '100', '74')
      await insertIou('other-payer', { ...drop(SENIOR_S, '26', pr3), type: IOU_TYPE.senior })

      // 4. Kept mismatch in BOTH directions: D kept 10, IOU 26 (over); A kept 26, IOU 20 (under).
      const pr4 = await insertPayout(PAYER_D, '100', '90')
      await insertIou('kept-mismatch', drop(PAYER_D, '26', pr4))
      const pr8 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('under-kept', drop(PAYER_A, '20', pr8))

      // 5. A kept share settled with money by the REAL settle (type flips to PAYOUT_DROP, the
      //    row's payout link reset, obligation PAID): PAID_TWICE, never written.
      const pr6 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('paid-twice', drop(PAYER_A, '26', pr6))
      await settle('paid-twice', '26')

      // 6. Open IOUs with no payout link at all (payer unknown, SO-1 fail-open): listed, untouched.
      await insertIou('unresolved', drop(PAYER_A, '26', null))
      await insertIou('unresolved-eur', drop(PAYER_A, '5', null, { currency: 'EUR' }))

      // 7. Soft-deleted old open payer IOU: untouched, not listed.
      const pr7 = await insertPayout(PAYER_A, '100', '74')
      await insertIou(
        'soft-deleted',
        drop(PAYER_A, '26', pr7, { deletedAt: '2026-11-11T10:00:00Z' }),
      )

      // 8. SR-H-1: settled with money (real settle, 30), then reopened by the income-edit revert
      //    at 26 = kept. Its amount matches, but money touched it: NOT closed, MONEY_TOUCHED.
      const pr9 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('reopened', drop(PAYER_A, '30', pr9))
      await settle('reopened', '30')
      await revertReopen('reopened', '26')

      // 9. Amount matches kept, but the IOU is in EUR (kept is USDT): CURRENCY_MISMATCH.
      const pr10 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('currency', drop(PAYER_A, '26', pr10, { currency: 'EUR' }))

      // 10. SR-H-2: kept 13 = one clean open IOU of 13, beside a sibling IOU of 13 the real settle
      //     paid. The pre-fix close never saw the flipped sibling and would have closed the clean
      //     one; now it is SIBLING_NOT_CLOSABLE and the sibling PAID_TWICE.
      const pr11 = await insertPayout(PAYER_A, '100', '87')
      await insertIou('sibling-clean', drop(PAYER_A, '13', pr11))
      await insertIou('sibling-paid', drop(PAYER_A, '13', pr11))
      await settle('sibling-paid', '13')

      // 11. SO-7: one open IOU with a PAID and a PENDING obligation (allowed by
      //     uq_pending_obligations_source_pending): one line, MONEY_TOUCHED, sums not doubled.
      const pr12 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('pair', drop(PAYER_A, '26', pr12))
      await pool.query(
        `INSERT INTO pending_obligations
           (creditor_user_id, debtor_type, source_transaction_id, amount, currency, status, payout_request_id)
         VALUES ($1, 'COMPANY', $2, '26', 'USDT', 'PAID', $3)`,
        [PAYER_A, rows.get('pair')!.tx, pr12],
      )

      // 12. SO R3: the one-cent match is inclusive. kept 26: 26.01 and 25.99 CLOSE; 26.011 and
      //     25.989 (scale 6 allows them) are KEPT_MISMATCH.
      const cents: [string, string][] = [
        ['closed-plus-cent', '26.01'],
        ['closed-minus-cent', '25.99'],
        ['over-cent', '26.011'],
        ['under-cent', '25.989'],
      ]
      for (const [label, amount] of cents) {
        await insertIou(label, drop(PAYER_A, amount, await insertPayout(PAYER_A, '100', '74')))
      }

      // 13. SPEC-M-3: two clean IOUs of 13 on one payout request, kept 26: the SUM matches, both
      //     CLOSE.
      const pr14 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('sum-half-1', drop(PAYER_A, '13', pr14))
      await insertIou('sum-half-2', drop(PAYER_A, '13', pr14))

      // 14. SO R6: transaction 26 = kept, but its obligation says 20: OBLIGATION_AMOUNT_MISMATCH.
      const pr15 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('ob-amount', drop(PAYER_A, '26', pr15, { obAmount: '20' }))

      // 15. SR-M-5: booked on 2026-08-22, before the settled-amount markers were live (a payment
      //     then left no trace): LEGACY_PRE_MARKERS, even though it matches kept.
      const pr16 = await insertPayout(PAYER_A, '100', '74')
      await insertIou('legacy', drop(PAYER_A, '26', pr16, { createdAt: '2026-08-22T20:00:00Z' }))

      // 16. CR-L-1: payer E has an IOU with no payout link the REAL settle paid (settled before
      //     the link existed), so E's clean IOU that matches kept is UNLINKED_PAID_SIBLING.
      await insertIou('unlinked-paid', drop(PAYER_E, '10', null))
      await settle('unlinked-paid', '10')
      const pr17 = await insertPayout(PAYER_E, '100', '74')
      await insertIou('unlinked-sibling', drop(PAYER_E, '26', pr17))

      // 17. S3-1: payer F has an unlinked paid IOU and no payer IOU it could block, so the listing
      //     leaves it out (UNLINKED_PAID lists only the rows behind an UNLINKED_PAID_SIBLING line).
      await insertIou('unlinked-paid-alone', drop(PAYER_F, '7', null))
      await settle('unlinked-paid-alone', '7')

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

      // Fail-loud: a trigger silently skips every transactions UPDATE, so the updated count falls
      // short of the selected set. The whole run must roll back.
      await pool.query(
        `CREATE FUNCTION riou_skip_update() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NULL; END $f$`,
      )
      await pool.query(
        `CREATE TRIGGER riou_skip_update BEFORE UPDATE ON transactions FOR EACH ROW EXECUTE FUNCTION riou_skip_update()`,
      )
      const forcedError = await apply(fixSql).then(
        () => null,
        (e: unknown) => e,
      )
      await pool.query(`DROP TRIGGER riou_skip_update ON transactions`)
      await pool.query(`DROP FUNCTION riou_skip_update()`)
      const failedRun = async (error: unknown) => ({
        error,
        backupRows: Number(
          (await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${BACKUP_TABLE}`)).rows[0]!.n,
        ),
        marker: (
          await pool.query<{ c: string | null }>(
            `SELECT obj_description('public.${BACKUP_TABLE}'::regclass, 'pg_class') AS c`,
          )
        ).rows[0]!.c,
        snap: await snapshot(),
      })
      forced = await failedRun(forcedError)

      // S3-2: a money marker appears on a selected row between the backup INSERT and the UPDATEs
      // (a trigger on the backup table, same transaction). Each UPDATE must re-check it, skip the
      // row, and so fail the count check; without the re-check the run would commit.
      for (const [name, driftSql] of [
        [
          'settled_currency',
          `UPDATE transactions SET settled_currency = 'USDT' WHERE id = NEW.transaction_id`,
        ],
        ['type', `UPDATE transactions SET type = 'PAYOUT_DROP' WHERE id = NEW.transaction_id`],
        [
          'paid_obligation',
          `INSERT INTO pending_obligations
             (creditor_user_id, debtor_type, source_transaction_id, amount, currency, status, payout_request_id)
           SELECT creditor_user_id, debtor_type, source_transaction_id, amount, currency, 'PAID', payout_request_id
             FROM pending_obligations WHERE id = NEW.obligation_id`,
        ],
      ] as const) {
        await pool.query(
          `CREATE FUNCTION riou_drift() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN ${driftSql}; RETURN NEW; END $f$`,
        )
        await pool.query(
          `CREATE TRIGGER riou_drift AFTER INSERT ON ${BACKUP_TABLE} FOR EACH ROW EXECUTE FUNCTION riou_drift()`,
        )
        const driftError = await apply(fixSql).then(
          () => null,
          (e: unknown) => e,
        )
        await pool.query(`DROP TRIGGER riou_drift ON ${BACKUP_TABLE}`)
        await pool.query(`DROP FUNCTION riou_drift()`)
        drifted.set(name, await failedRun(driftError))
      }

      // SO R2: another connection holds a row lock on a row the close reads but never writes (the
      // paid sibling's transaction). The first run must fail on lock_timeout (the file's own 5 s)
      // in its lock statement, before any write.
      const holder = await pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query(`SELECT 1 FROM transactions WHERE id = $1 FOR UPDATE`, [
          rows.get('sibling-paid')!.tx,
        ])
        const lockedError = await apply(fixSql).then(
          () => null,
          (e: unknown) => e,
        )
        await holder.query('ROLLBACK')
        locked = await failedRun(lockedError)
      } finally {
        holder.release()
      }

      firstRun = (await apply(fixSql)).notices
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

    it('refuses to run (and writes nothing) before the prepare file created the backup table', () => {
      expect(String((noPrepareError as Error | null)?.message)).toContain(
        'retained iou close: backup table _retained_iou_close_backup_20261206 is missing',
      )
    })

    it('rolls back everything when an UPDATE count disagrees with the selected set', () => {
      expect(String((forced.error as Error | null)?.message)).toContain(
        'retained iou close: counts disagree (selected=6, backed_up=6, obligations_updated=6, transactions_updated=0)',
      )
      expect(forced.backupRows).toBe(0)
      expect(forced.marker).toBeNull()
      expect(forced.snap).toEqual(before)
    })

    it('every UPDATE re-checks the selected shape: a marker appearing mid-run fails the count check', () => {
      for (const [name, counts] of [
        ['settled_currency', 'obligations_updated=6, transactions_updated=0'],
        ['type', 'obligations_updated=6, transactions_updated=0'],
        ['paid_obligation', 'obligations_updated=0, transactions_updated=6'],
      ] as const) {
        const run = drifted.get(name)!
        expect(String((run.error as Error | null)?.message), name).toContain(
          `retained iou close: counts disagree (selected=6, backed_up=6, ${counts})`,
        )
        expect(run.backupRows, name).toBe(0)
        expect(run.marker, name).toBeNull()
        expect(run.snap, name).toEqual(before)
      }
    })

    it('fails on lock_timeout (55P03) and writes nothing while a live transaction holds a row it reads', () => {
      expect((locked.error as { code?: string } | null)?.code).toBe('55P03')
      expect(locked.backupRows).toBe(0)
      expect(locked.marker).toBeNull()
      expect(locked.snap).toEqual(before)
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
        'retained iou close: candidates=17 closed=6 left_money_touched=2 left_legacy_pre_markers=1 left_currency_mismatch=1 left_obligation_amount_mismatch=1 left_unlinked_paid_sibling=1 left_sibling_not_closable=1 left_kept_mismatch=4 open_payer_unresolved=2',
      ])
    })

    it('closes exactly the old open IOUs whose payer kept the same amount', async () => {
      for (const label of CLOSED) {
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
      const expected = CLOSED.map((l) => rows.get(l)!)
      expect(backup.rows.map((r) => r.obligation_id).sort()).toEqual(
        expected.map((r) => r.ob).sort(),
      )
      expect(backup.rows.map((r) => r.transaction_id).sort()).toEqual(
        expected.map((r) => r.tx).sort(),
      )
      expect(backup.rows.every((r) => r.prior_funding_source === null)).toBe(true)
    })

    it('leaves every other row byte-for-byte as it was (money-touched, reopened, paid included)', async () => {
      const after = await snapshot()
      const closed = new Set(CLOSED.flatMap((l) => Object.values(rows.get(l)!)))
      const untouched = Object.keys(before).filter((id) => !closed.has(id))
      expect(untouched.length).toBe(Object.keys(before).length - 2 * CLOSED.length)
      for (const id of untouched) expect(after[id]).toEqual(before[id])
    })

    it('the rollback SQL in the file header restores the snapshot', async () => {
      const lines = fixSql.split('\n')
      const from = lines.indexOf('-- ROLLBACK SQL (begin)')
      const to = lines.indexOf('-- ROLLBACK SQL (end)')
      expect(from).toBeGreaterThan(0)
      expect(to).toBeGreaterThan(from + 1)
      const rollbackSql = lines
        .slice(from + 1, to)
        .map((l) => l.replace(/^--/, ''))
        .join('\n')
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        expect(withoutUpdatedAt(await snapshot(client))).not.toEqual(withoutUpdatedAt(before))
        await client.query(rollbackSql)
        expect(withoutUpdatedAt(await snapshot(client))).toEqual(withoutUpdatedAt(before))
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    })

    it('a second run changes nothing and does not fail', async () => {
      const mid = await snapshot()
      const { notices } = await apply(fixSql)
      expect(notices).toEqual([
        'retained iou close: prior_run=true; already applied, skipped (closable_now=0)',
      ])
      expect(await snapshot()).toEqual(mid)
    })

    it('a later run counts a newly closable IOU (closable_now=1) and writes nothing', async () => {
      const client = await pool.connect()
      const notices: string[] = []
      const onNotice = (m: { message?: string | undefined }) => void notices.push(m.message ?? '')
      client.on('notice', onNotice)
      try {
        await client.query('BEGIN')
        const pr = await client.query<{ id: string }>(
          `INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address, status)
           VALUES ($1, '100', '74', $2, 'PAID') RETURNING id`,
          [PAYER_A, '0x' + '7'.repeat(40)],
        )
        const tx = await client.query<{ id: string }>(
          `INSERT INTO transactions
             (type, status, amount, currency, tx_date, period_month, created_by, created_at,
              recipient_id, receiver_id, payout_request_id)
           VALUES ('DROP_PENDING_PAYOUT', 'PENDING_PAYMENT', '26', 'USDT', '2026-11-10T10:00:00Z',
                   '2026-11', $1, '2026-11-10T10:00:00Z', $2, $2, $3)
           RETURNING id`,
          [ADMIN_ID, PAYER_A, pr.rows[0]!.id],
        )
        await client.query(
          `INSERT INTO pending_obligations
             (creditor_user_id, debtor_type, source_transaction_id, amount, currency, status, payout_request_id)
           VALUES ($1, 'COMPANY', $2, '26', 'USDT', 'PENDING', $3)`,
          [PAYER_A, tx.rows[0]!.id, pr.rows[0]!.id],
        )
        const mid = await snapshot(client)
        const backupBefore = await client.query(
          `SELECT * FROM ${BACKUP_TABLE} ORDER BY obligation_id`,
        )
        await client.query(fixSql)
        expect(notices).toEqual([
          'retained iou close: prior_run=true; already applied, skipped (closable_now=1)',
        ])
        expect(await snapshot(client)).toEqual(mid)
        expect(
          (await client.query(`SELECT * FROM ${BACKUP_TABLE} ORDER BY obligation_id`)).rows,
        ).toEqual(backupBefore.rows)
      } finally {
        await client.query('ROLLBACK')
        client.off('notice', onNotice)
        client.release()
      }
    })

    it('marks the run even when nothing is closed, so a later run never closes rows', async () => {
      const client = await pool.connect()
      const notices: string[] = []
      const onNotice = (m: { message?: string | undefined }) => void notices.push(m.message ?? '')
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
          'retained iou close: candidates=0 closed=0 left_money_touched=0 left_legacy_pre_markers=0 left_currency_mismatch=0 left_obligation_amount_mismatch=0 left_unlinked_paid_sibling=0 left_sibling_not_closable=0 left_kept_mismatch=0 open_payer_unresolved=0',
          'retained iou close: prior_run=true; already applied, skipped (closable_now=0)',
        ])
      } finally {
        await client.query('ROLLBACK')
        client.off('notice', onNotice)
        client.release()
      }
    })

    it('the read-only listing returns every row the close left, once, with its reason', async () => {
      const mid = await snapshot()
      const listed = await listing()
      const byReason = (reason: string) =>
        listed
          .filter((r) => r.reason === reason)
          .map((r) => r.obligation_id)
          .sort()
      const ob = (...labels: string[]) => labels.map((l) => rows.get(l)!.ob).sort()
      expect(byReason('KEPT_MISMATCH')).toEqual(
        ob('kept-mismatch', 'under-kept', 'over-cent', 'under-cent'),
      )
      expect(byReason('LEGACY_PRE_MARKERS')).toEqual(ob('legacy'))
      expect(byReason('OBLIGATION_AMOUNT_MISMATCH')).toEqual(ob('ob-amount'))
      expect(byReason('UNLINKED_PAID_SIBLING')).toEqual(ob('unlinked-sibling'))
      expect(byReason('PAYER_UNRESOLVED')).toEqual(ob('unresolved', 'unresolved-eur'))
      expect(byReason('PAID_TWICE')).toEqual(ob('paid-twice', 'sibling-paid'))
      expect(listed.map((r) => r.obligation_id)).not.toContain(rows.get('split-paid-remainder')!.ob)
      expect(byReason('MONEY_TOUCHED')).toEqual(ob('reopened', 'pair'))
      expect(byReason('CURRENCY_MISMATCH')).toEqual(ob('currency'))
      expect(byReason('SIBLING_NOT_CLOSABLE')).toEqual(ob('sibling-clean'))
      expect(byReason('UNLINKED_PAID')).toEqual(ob('unlinked-paid'))
      expect(listed.map((r) => r.transaction_id)).not.toContain(rows.get('unlinked-paid-alone')!.tx)
      expect(listed).toHaveLength(16)
      expect(new Set(listed.map((r) => r.transaction_id)).size).toBe(16)
      const closed = ob(...CLOSED)
      expect(listed.filter((r) => closed.includes(r.obligation_id as string))).toEqual([])
      expect(await snapshot()).toEqual(mid)
    })

    it('listing totals never double a fanned-out IOU and never sum across currencies', async () => {
      const listed = await listing()
      const line = (label: string) => listed.find((r) => r.transaction_id === rows.get(label)!.tx)!
      expect(Number(line('pair').payer_iou_total)).toBe(26)
      expect(Number(line('pair').reason_total_amount)).toBe(52) // reopened 26 + pair 26
      expect(line('kept-mismatch')).toMatchObject({ reason_rows: '4' })
      expect(Number(line('kept-mismatch').reason_total_amount)).toBe(98) // 26 + 20 + 26.011 + 25.989
      for (const [label, total] of [
        ['legacy', 26],
        ['ob-amount', 26],
        ['unlinked-sibling', 26],
        ['unlinked-paid', 10],
      ] as const) {
        expect(line(label)).toMatchObject({ currency: 'USDT', reason_rows: '1' })
        expect(Number(line(label).reason_total_amount)).toBe(total)
      }
      expect(line('unresolved')).toMatchObject({ currency: 'USDT', reason_rows: '1' })
      expect(Number(line('unresolved').reason_total_amount)).toBe(26)
      expect(line('unresolved-eur')).toMatchObject({ currency: 'EUR', reason_rows: '1' })
      expect(Number(line('unresolved-eur').reason_total_amount)).toBe(5)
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
        'settled_amount',
        'payer_iou_total',
        'kept_amount',
        'tx_date',
        'created_at',
      ])
      for (const key of Object.keys(listed[0]!)) expect(allowed.has(key)).toBe(true)
    })
  },
)
