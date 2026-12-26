/**
 * An income is checked once, even when two decisions arrive together. REAL DB: a raw session holds
 * the income, so both decisions have read PENDING before either of them writes.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_test@127.0.0.1:55494/crm_test_x \
 *     pnpm --filter @crm/api exec vitest run validate-income-race.integration.spec
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { PayoutConfirmationService } from './payout-confirmation.service'

const APP_NAME = 'validate-income-race-spec'
const ADMIN_ID = '19210000-0000-4000-aa00-000000000001'
const SENIOR_ID = '19210000-0000-4000-aa00-000000000002'
const USER_IDS = [ADMIN_ID, SENIOR_ID]
const TX_ID = '19210000-0000-4000-cc00-000000000001'

const admin: SessionUser = {
  id: ADMIN_ID,
  role: 'ADMIN',
  email: 'validate-race-admin@spec.test',
  displayName: 'ADMIN',
  avatarUrl: null,
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'en',
}

type Action = 'validate' | 'reject'
const RESULT = {
  validate: { status: 'VALIDATED', reason: null, journal: 'VALIDATE' },
  reject: { status: 'REJECTED', reason: 'blurry', journal: 'REJECT' },
} as const

describe.skipIf(!hasDatabaseUrl())('two decisions on one income (real DB)', () => {
  let raw: Pool
  let pool: Pool
  let race: ReturnType<typeof lockRace>
  let service: PayoutConfirmationService
  const notify = vi.fn()

  const clean = async () => {
    await raw.query('DELETE FROM transaction_audit_log WHERE target_id = $1', [TX_ID])
    await raw.query('DELETE FROM transactions WHERE id = $1', [TX_ID])
    await raw.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [USER_IDS])
  }

  const decide = (action: Action) =>
    service.validateTransaction(TX_ID, action, action === 'reject' ? 'blurry' : null, admin).then(
      () => 'ok',
      (e: { response?: { code?: string } }) => e.response?.code ?? String(e),
    )

  const income = async () =>
    (
      await raw.query<{ status: string; reason: string | null }>(
        'SELECT status, rejection_reason AS reason FROM transactions WHERE id = $1',
        [TX_ID],
      )
    ).rows[0]
  const journal = async () =>
    (
      await raw.query<{ action: string }>(
        'SELECT action FROM transaction_audit_log WHERE target_id = $1',
        [TX_ID],
      )
    ).rows.map((row) => row.action)

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'transactions', column: 'rejection_reason' }])
    raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], application_name: APP_NAME })
    race = lockRace(raw, APP_NAME)
    const db = Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, {
      pool,
      db: drizzle(pool, { schema }),
    })
    service = new PayoutConfirmationService(db, { notifyTransactionStatusChanged: notify } as never)
  })

  beforeEach(async () => {
    notify.mockReset()
    await clean()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role)
       SELECT u.id, u.id || '@spec.test', u.role, u.role::role
         FROM unnest($1::uuid[], $2::text[]) AS u(id, role)`,
      [USER_IDS, ['ADMIN', 'SENIOR']],
    )
    await raw.query(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id,
         period_month, tx_date, created_by)
       VALUES ($1, 'SENIOR_INCOME', 'PENDING', 100, 'EUR', $2, '2026-12', now(), $2)`,
      [TX_ID, SENIOR_ID],
    )
  })

  afterAll(async () => {
    if (!raw) return
    await clean()
    await pool.end()
    await raw.end()
  })

  it.each<[Action, Action]>([
    ['validate', 'validate'],
    ['validate', 'reject'],
    ['reject', 'validate'],
    ['reject', 'reject'],
  ])('%s, then %s: the first one counts, the second is refused', async (first, second) => {
    await race.whileHolding(
      'SELECT id FROM transactions WHERE id = $1 FOR UPDATE',
      [TX_ID],
      async (release) => {
        const one = decide(first)
        await race.untilQueued(1)
        const two = decide(second)
        await race.untilQueued(2)
        await release()

        expect(await one).toBe('ok')
        expect(await two).toBe('FINANCE_TRANSACTION_NOT_PENDING')
      },
    )

    const { status, reason, journal: action } = RESULT[first]
    expect(await income()).toEqual({ status, reason })
    expect(await journal()).toEqual([action])
    expect(notify).toHaveBeenCalledExactlyOnceWith(TX_ID, status, reason, admin, expect.any(Date))
  })

  it.each<Action>(['validate', 'reject'])(
    '%s while a delete is still open: it waits, then says the income is deleted',
    async (action) => {
      const client = await raw.connect()
      try {
        await client.query('BEGIN')
        await client.query('UPDATE transactions SET deleted_at = now() WHERE id = $1', [TX_ID])
        const deciding = decide(action)
        await race.untilQueued(1)
        await client.query('COMMIT')

        expect(await deciding).toBe('FINANCE_TRANSACTION_DELETED_RESTORE_FIRST')
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
      expect(await income()).toEqual({ status: 'PENDING', reason: null })
      expect(await journal()).toEqual([])
      expect(notify).not.toHaveBeenCalled()
    },
  )
})
