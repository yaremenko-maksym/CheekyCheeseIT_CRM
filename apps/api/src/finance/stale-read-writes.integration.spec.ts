/**
 * A money write that starts from a value read before its transaction. REAL DB: a raw session commits
 * a change after the service has read the row and before the service writes it.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_test@127.0.0.1:55494/crm_test_x \
 *     pnpm --filter @crm/api exec vitest run stale-read-writes.integration.spec
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { PendingSettlementService } from './pending-settlement.service'
import type { TransactionsService } from './transactions.service'

const APP_NAME = 'stale-read-writes-spec'
const ADMIN_ID = '19580000-0000-4000-aa00-000000000001'
const PARTNER_ID = '19580000-0000-4000-aa00-000000000002'
const SENIOR_ID = '19580000-0000-4000-aa00-000000000003'
const JUNIOR_ID = '19580000-0000-4000-aa00-000000000004'
const DROP_ID = '19580000-0000-4000-aa00-000000000005'
const NOBODY_ID = '19580000-0000-4000-aa00-0000000000ff'
const USERS = [
  [ADMIN_ID, 'ADMIN'],
  [PARTNER_ID, 'ADMIN'],
  [SENIOR_ID, 'SENIOR'],
  [JUNIOR_ID, 'JUNIOR'],
  [DROP_ID, 'DROP'],
] as const
const USER_IDS = USERS.map(([id]) => id)
const TX_ID = '19580000-0000-4000-cc00-000000000001'
const PROJECT_ID = '19580000-0000-4000-bb00-000000000001'
const REQUEST_ID = '19580000-0000-4000-dd00-000000000001'
const HASH = `0x${'58'.repeat(32)}`
const RECEIPT = 'https://drive.google.com/file/stale-read'

type Resubmit = Parameters<TransactionsService['updateSeniorIncome']>[1]

const session = (id: string, role: SessionUser['role']): SessionUser => ({
  id,
  role,
  email: `${id}@spec.test`,
  displayName: role,
  avatarUrl: null,
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'en',
})
const admin = session(ADMIN_ID, 'ADMIN')
const senior = session(SENIOR_ID, 'SENIOR')
const drop = session(DROP_ID, 'DROP')

describe.skipIf(!hasDatabaseUrl())('money writes over a changed row (real DB)', () => {
  let raw: Pool
  let pool: Pool
  let race: ReturnType<typeof lockRace>
  let service: TransactionsService
  let settlement: PendingSettlementService

  const clean = async () => {
    await raw.query('DELETE FROM consumed_tx_hashes WHERE tx_hash = $1', [HASH])
    await raw.query(
      `DELETE FROM transaction_audit_log WHERE target_id IN
         (SELECT id FROM transactions WHERE created_by = ANY($1::uuid[]))`,
      [USER_IDS],
    )
    await raw.query('DELETE FROM pending_obligations WHERE creditor_user_id = $1', [SENIOR_ID])
    await raw.query('DELETE FROM salary_month_initializations WHERE receiver_id = $1', [JUNIOR_ID])
    await raw.query('DELETE FROM transactions WHERE created_by = ANY($1::uuid[])', [USER_IDS])
    await raw.query('DELETE FROM payout_requests WHERE id = $1', [REQUEST_ID])
    await raw.query('DELETE FROM projects WHERE id = $1', [PROJECT_ID])
    await raw.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [USER_IDS])
  }

  const seedTx = (row: { type: string; status: string; sender?: string; receiver?: string }) =>
    raw.query(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_id, receiver_id, notes,
         payout_request_id, period_month, tx_date, created_by)
       VALUES ($1, $2, $3, 100, $4, $5, $6, 'as read', $7, '2026-12', '2026-12-10', $8)`,
      [
        TX_ID,
        row.type,
        row.status,
        row.type === 'PAYOUT' ? 'USDT' : 'USD',
        row.sender ?? null,
        row.receiver ?? null,
        row.type === 'PAYOUT' ? REQUEST_ID : null,
        row.sender ?? row.receiver,
      ],
    )

  const stored = async () =>
    (
      await raw.query<{ status: string; amount: string; currency: string; notes: string | null }>(
        'SELECT status, amount::float8::text AS amount, currency, notes FROM transactions WHERE id = $1',
        [TX_ID],
      )
    ).rows[0]

  const seedProject = (paymentType: string) =>
    raw.query(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, currency, status, payment_type)
       VALUES ($1, 'Stale read', 'Co', 'x.test', now(), $2, 100, 'USD', 'ACTIVE', $3)`,
      [PROJECT_ID, ADMIN_ID, paymentType],
    )

  const outcome = (write: Promise<unknown>) =>
    write.then(
      () => 'ok',
      (e: { response?: { code?: string } }) => e.response?.code ?? String(e),
    )

  /** `write` reads, waits behind `statement`, and goes on after that statement is committed. */
  const afterCommitOf = async (
    statement: string,
    params: unknown[],
    write: () => Promise<unknown>,
  ): Promise<string> => {
    const client = await raw.connect()
    try {
      await client.query('BEGIN')
      await client.query(statement, params)
      const writing = outcome(write())
      // A write that does not wait here ends with its own outcome, which the test then names.
      await Promise.race([race.untilQueued(1), writing])
      await client.query('COMMIT')
      return await writing
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'transactions', column: 'notes' }])
    raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], application_name: APP_NAME })
    race = lockRace(raw, APP_NAME)
    const db = Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, {
      pool,
      db: drizzle(pool, { schema }),
    })
    service = makeTransactionsService({ db })
    settlement = new PendingSettlementService(
      db,
      { autoCreateForSeniorPayout: () => Promise.resolve() } as never,
      {} as never,
    )
  })

  beforeEach(async () => {
    await clean()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role)
       SELECT u.id, u.id || '@spec.test', u.role, u.role::role
         FROM unnest($1::uuid[], $2::text[]) AS u(id, role)`,
      [USER_IDS, USERS.map(([, role]) => role)],
    )
  })

  afterAll(async () => {
    if (!raw) return
    await clean()
    await pool.end()
    await raw.end()
  })

  describe('two ADMINs edit one row', () => {
    beforeEach(() => seedTx({ type: 'SENIOR_INCOME', status: 'PENDING', receiver: SENIOR_ID }))
    const otherEdit = `UPDATE transactions SET notes = 'the first edit' WHERE id = $1`

    it('the second edit of the same note is refused, not written over the first', async () => {
      expect(
        await afterCommitOf(otherEdit, [TX_ID], () =>
          service.adminUpdateTransaction(TX_ID, { notes: 'the second edit' }, admin),
        ),
      ).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
      expect(await stored()).toMatchObject({ notes: 'the first edit' })
    })

    it('an edit that sends the note back unchanged keeps what the other one just wrote', async () => {
      expect(
        await afterCommitOf(otherEdit, [TX_ID], () =>
          service.adminUpdateTransaction(TX_ID, { amount: 200, notes: 'as read' }, admin),
        ),
      ).toBe('ok')
      expect(await stored()).toMatchObject({ amount: '200', notes: 'the first edit' })
    })

    it('the second edit of the same category is refused, not written over the first', async () => {
      expect(
        await afterCommitOf(
          `UPDATE transactions SET receiver_label = 'the first' WHERE id = $1`,
          [TX_ID],
          () => service.adminUpdateTransaction(TX_ID, { category: 'the second' }, admin),
        ),
      ).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
      const { rows } = await raw.query(
        'SELECT receiver_label AS label FROM transactions WHERE id = $1',
        [TX_ID],
      )
      expect(rows).toEqual([{ label: 'the first' }])
    })
  })

  describe.each([
    [
      'SENIOR_INCOME',
      SENIOR_ID,
      (data: Resubmit) => service.updateSeniorIncome(TX_ID, data, senior),
    ],
    ['DROP_INCOME', DROP_ID, (data: Resubmit) => service.updateDropIncome(TX_ID, data, drop)],
  ] as const)('a rejected %s is sent again', (type, receiver, resubmit) => {
    beforeEach(() => seedTx({ type, status: 'REJECTED', receiver }))
    const adminEdit = `UPDATE transactions SET amount = 175, notes = 'by the admin' WHERE id = $1`

    it.each([
      ['without the other fields', {}],
      ['with every field as it was read', { amount: 100, currency: 'USD', notes: 'as read' }],
    ])('%s: what an ADMIN just wrote stays', async (_what, fields) => {
      expect(
        await afterCommitOf(adminEdit, [TX_ID], () =>
          resubmit({ ...fields, receiptExternalUrl: RECEIPT }),
        ),
      ).toBe('ok')
      expect(await stored()).toEqual({
        status: 'PENDING',
        amount: '175',
        currency: 'USD',
        notes: 'by the admin',
      })
    })

    it.each([
      ['alone', {}],
      ['with the amount and the currency as they were read', { amount: 100, currency: 'USD' }],
    ])('a new note %s: the amount an ADMIN just wrote stays', async (_what, fields) => {
      expect(
        await afterCommitOf('UPDATE transactions SET amount = 175 WHERE id = $1', [TX_ID], () =>
          resubmit({ ...fields, notes: 'by the author' }),
        ),
      ).toBe('ok')
      expect(await stored()).toEqual({
        status: 'PENDING',
        amount: '175',
        currency: 'USD',
        notes: 'by the author',
      })
    })

    it('a new amount is not booked in a currency its author never saw', async () => {
      expect(
        await afterCommitOf(
          `UPDATE transactions SET amount = 4000, currency = 'UAH' WHERE id = $1`,
          [TX_ID],
          () => resubmit({ amount: 110, receiptExternalUrl: RECEIPT }),
        ),
      ).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
      expect(await stored()).toMatchObject({ status: 'REJECTED', amount: '4000', currency: 'UAH' })
    })

    it('an author archived meanwhile is refused', async () => {
      expect(
        await afterCommitOf(
          `WITH u AS (UPDATE users SET archived_at = now() WHERE id = $2)
           UPDATE transactions SET updated_at = now() WHERE id = $1`,
          [TX_ID, receiver],
          () => resubmit({ receiptExternalUrl: RECEIPT }),
        ),
      ).toBe('FINANCE_INCOME_RECEIVER_ARCHIVED')
      expect(await stored()).toMatchObject({ status: 'REJECTED' })
    })
  })

  it('a salary month set on a salary whose day moved meanwhile sets the period from that day on', async () => {
    await seedTx({ type: 'SALARY', status: 'PENDING', receiver: JUNIOR_ID })
    expect(
      await afterCommitOf(
        `UPDATE transactions SET tx_date = '2026-11-20', period_month = '2026-11' WHERE id = $1`,
        [TX_ID],
        () => service.adminUpdateTransaction(TX_ID, { salaryMonth: '2026-12' }, admin),
      ),
    ).toBe('ok')
    const { rows } = await raw.query(
      'SELECT salary_month, period_month FROM transactions WHERE id = $1',
      [TX_ID],
    )
    expect(rows).toEqual([{ salary_month: '2026-12', period_month: '2026-12' }])
  })

  it('a salary is not created for a person archived meanwhile', async () => {
    expect(
      await afterCommitOf(
        // FOR UPDATE, as the archive of a person takes the row.
        `WITH l AS (SELECT id FROM users WHERE id = $1 FOR UPDATE)
         UPDATE users SET archived_at = now() WHERE id IN (SELECT id FROM l)`,
        [JUNIOR_ID],
        () =>
          service.createSalary(
            {
              receiverId: JUNIOR_ID,
              amount: 100,
              currency: 'USD',
              salaryMonth: '2026-12',
              idempotencyKey: crypto.randomUUID(),
            },
            admin,
          ),
      ),
    ).toBe('FINANCE_SALARY_RECEIVER_ARCHIVED')
    const { rows } = await raw.query('SELECT 1 FROM transactions WHERE receiver_id = $1', [
      JUNIOR_ID,
    ])
    expect(rows).toHaveLength(0)
  })

  describe.each([
    ['demoted', `role = 'SENIOR'`, 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN'],
    ['archived', 'archived_at = now()', 'FINANCE_PAYER_ADMIN_ARCHIVED'],
  ])('the paying ADMIN is %s after the check', (_change, set, code) => {
    const change = `WITH u AS (UPDATE users SET ${set} WHERE id = $2)
      UPDATE transactions SET updated_at = now() WHERE id = $1`
    const payer = {
      currency: 'USD',
      payerAdminId: PARTNER_ID,
      receiptExternalUrl: RECEIPT,
    } as const

    it('the salary stays unpaid', async () => {
      await seedTx({ type: 'SALARY', status: 'PENDING', receiver: JUNIOR_ID })
      expect(
        await afterCommitOf(change, [TX_ID, PARTNER_ID], () =>
          service.paySalary(TX_ID, payer, admin),
        ),
      ).toBe(code)
      expect(await stored()).toMatchObject({ status: 'PENDING' })
    })

    it('the owed share stays unpaid', async () => {
      await seedTx({
        type: 'SENIOR_PENDING_PAYOUT',
        status: 'PENDING_PAYMENT',
        receiver: SENIOR_ID,
      })
      const { rows } = await raw.query<{ id: string }>(
        `INSERT INTO pending_obligations (creditor_user_id, debtor_type, debtor_user_id,
           source_transaction_id, amount, currency, status)
         VALUES ($1, 'ADMIN', $2, $3, 100, 'USD', 'PENDING') RETURNING id`,
        [SENIOR_ID, ADMIN_ID, TX_ID],
      )
      expect(
        await afterCommitOf(change, [TX_ID, PARTNER_ID], () =>
          settlement.settleByAdmin(rows[0]!.id, admin, {
            fundingSource: 'ADMIN_PERSONAL',
            ...payer,
          }),
        ),
      ).toBe(code)
      expect(await stored()).toMatchObject({ status: 'PENDING_PAYMENT' })
    })
  })

  describe.each([
    [
      'demoted',
      `UPDATE users SET role = 'SENIOR' WHERE id = $1`,
      'FINANCE_RECIPIENT_MUST_BE_ADMIN',
      'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN',
    ],
    [
      'archived',
      'UPDATE users SET archived_at = now() WHERE id = $1',
      'FINANCE_RECIPIENT_ADMIN_ARCHIVED',
      'FINANCE_TRANSFER_RECEIVER_ARCHIVED',
    ],
  ])('the receiving ADMIN is %s after the check', (_, statement, payoutCode, transferCode) => {
    it('the payout is not confirmed', async () => {
      await raw.query(
        `INSERT INTO payout_requests (id, senior_id, income_amount, payable_amount,
           contract_address, status) VALUES ($1, $2, 100, 100, $3, 'PENDING')`,
        [REQUEST_ID, SENIOR_ID, `0x${'0'.repeat(40)}`],
      )
      await seedTx({ type: 'PAYOUT', status: 'PENDING_PAYMENT', sender: SENIOR_ID })
      expect(
        await afterCommitOf(statement, [PARTNER_ID], () =>
          service.confirmPayout(TX_ID, PARTNER_ID, admin, { txHash: HASH }),
        ),
      ).toBe(payoutCode)
      expect(await stored()).toMatchObject({ status: 'PENDING_PAYMENT' })
    })

    it('the transfer is not booked', async () => {
      expect(
        await afterCommitOf(statement, [PARTNER_ID], () =>
          service.createAdminTransfer(
            {
              idempotencyKey: crypto.randomUUID(),
              receiverId: PARTNER_ID,
              amount: 50,
              currency: 'USD',
              receiptExternalUrl: RECEIPT,
            },
            admin,
          ),
        ),
      ).toBe(transferCode)
      const { rows } = await raw.query('SELECT 1 FROM transactions WHERE created_by = $1', [
        ADMIN_ID,
      ])
      expect(rows).toHaveLength(0)
    })
  })

  it.each([
    ['USDT', 'FOP', 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH'],
    ['FOP', 'USDT', 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE'],
  ])('an income of a %s project that became %s is not booked', async (from, to, code) => {
    await seedProject(from)
    const income = {
      projectId: PROJECT_ID,
      amount: 100,
      receiverId: ADMIN_ID,
      idempotencyKey: crypto.randomUUID(),
      receiptExternalUrl: `https://etherscan.io/tx/${HASH}`,
    }
    expect(
      await afterCommitOf(
        'UPDATE projects SET payment_type = $2 WHERE id = $1',
        [PROJECT_ID, to],
        () =>
          from === 'USDT'
            ? service.declareUsdtProjectIncome(income, admin)
            : service.createAdminIncome({ ...income, currency: 'USDT' }, admin),
      ),
    ).toBe(code)
    const { rows } = await raw.query('SELECT 1 FROM transactions WHERE created_by = $1', [ADMIN_ID])
    expect(rows).toHaveLength(0)
  })

  it.each([
    ['USDT', 'FOP'],
    ['FOP', 'USDT'],
  ])('the twin of a booked %s income gets that income, not the refusal', async (from, to) => {
    await seedProject(from)
    const link = `https://etherscan.io/tx/${HASH}`
    const income = {
      projectId: PROJECT_ID,
      amount: 100,
      receiverId: ADMIN_ID,
      idempotencyKey: crypto.randomUUID(),
      receiptExternalUrl: link,
    }
    const twin = async () =>
      from === 'USDT'
        ? service.declareUsdtProjectIncome(income, admin)
        : service.createAdminIncome({ ...income, currency: 'USDT' }, admin)
    let answer: unknown
    expect(
      await afterCommitOf(
        `WITH p AS (UPDATE projects SET payment_type = $3 WHERE id = $2)
         INSERT INTO transactions (id, type, status, amount, currency, receiver_id, project_id,
           idempotency_key, period_month, tx_date, created_by, receipt_external_url)
         VALUES ($1, 'ADMIN_INCOME', 'PAID', 100, 'USDT', $4, $2, $5, '2026-12', '2026-12-10', $4, $6)`,
        [TX_ID, PROJECT_ID, to, ADMIN_ID, income.idempotencyKey, link],
        async () => {
          answer = await twin()
        },
      ),
    ).toBe('ok')
    expect(answer).toMatchObject({ id: TX_ID })
  })

  it('a salary whose PAY entry cannot be written stays unpaid', async () => {
    await seedTx({ type: 'SALARY', status: 'PENDING', receiver: JUNIOR_ID })
    const pay = (impersonatorId?: string) =>
      outcome(
        service.paySalary(
          TX_ID,
          { currency: 'USD', receiptExternalUrl: RECEIPT },
          { ...admin, impersonatorId },
        ),
      )
    // The journal names the real operator; one that does not exist breaks its foreign key.
    expect(await pay(NOBODY_ID)).toContain('transaction_audit_log')
    expect(await stored()).toMatchObject({ status: 'PENDING' })
    expect(await pay()).toBe('ok')
    expect(await stored()).toMatchObject({ status: 'PAID' })
  })
})
