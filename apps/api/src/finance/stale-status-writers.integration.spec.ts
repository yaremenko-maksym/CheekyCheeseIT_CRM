/**
 * A write decided on a row that another session changed in between must not land on the new state.
 * REAL DB: a raw session changes the row and commits only when the call under test waits for it, so
 * the call has read the old row and writes after the change.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_test@127.0.0.1:55494/crm_test_x \
 *     pnpm --filter @crm/api exec vitest run stale-status-writers.integration.spec
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { NotificationsService } from '../notifications/notifications.service'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { PendingSettlementService } from './pending-settlement.service'
import type { TransactionsService } from './transactions.service'

const APP_NAME = 'stale-status-writers-spec'
const ADMIN_ID = '19220000-0000-4000-aa00-000000000001'
const SENIOR_ID = '19220000-0000-4000-aa00-000000000002'
const DROP_ID = '19220000-0000-4000-aa00-000000000003'
const USER_IDS = [ADMIN_ID, SENIOR_ID, DROP_ID]
const DOC_ID = '19220000-0000-4000-bb00-000000000001'
const TX_ID = '19220000-0000-4000-cc00-000000000001'
const REQUEST_ID = '19220000-0000-4000-ee00-000000000001'
const OLD_LINK = 'https://files.spec.test/old'
const NEW_LINK = 'https://files.spec.test/new'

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

type IncomeType = 'SENIOR_INCOME' | 'DROP_INCOME'
type PayableType = 'SALARY' | 'SENIOR_PENDING_PAYOUT'

describe.skipIf(!hasDatabaseUrl())('a write that waited for another one (real DB)', () => {
  let raw: Pool
  let pool: Pool
  let race: ReturnType<typeof lockRace>
  let service: TransactionsService
  let settlement: PendingSettlementService

  const clean = async () => {
    await raw.query('DELETE FROM notifications WHERE user_id = ANY($1::uuid[])', [USER_IDS])
    await raw.query('DELETE FROM transaction_audit_log WHERE target_id = $1', [TX_ID])
    await raw.query('DELETE FROM pending_obligations WHERE source_transaction_id = $1', [TX_ID])
    await raw.query('DELETE FROM transactions WHERE id = $1', [TX_ID])
    await raw.query('DELETE FROM payout_requests WHERE id = $1', [REQUEST_ID])
    await raw.query('DELETE FROM documents WHERE id = $1', [DOC_ID])
    await raw.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [USER_IDS])
  }

  const seed = (type: IncomeType | PayableType, status: string) =>
    raw.query(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, period_month,
         tx_date, created_by, receipt_external_url)
       VALUES ($1, $2, $3, 100, 'EUR', $4, '2026-12', now(), $4, $5)`,
      [TX_ID, type, status, type === 'DROP_INCOME' ? DROP_ID : SENIOR_ID, OLD_LINK],
    )

  /** `call` reads the row before `change` commits and writes after it. */
  const behind = async (change: string, call: () => Promise<unknown>): Promise<string> => {
    const client = await raw.connect()
    try {
      await client.query('BEGIN')
      await client.query(`UPDATE transactions SET ${change} WHERE id = '${TX_ID}'`)
      const running = call().then(
        () => 'written',
        (e: { response?: { code?: string } }) => e.response?.code ?? String(e),
      )
      await race.untilQueued(1)
      await client.query('COMMIT')
      return await running
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  }

  const row = async () =>
    (
      await raw.query<Record<string, unknown>>(
        `SELECT status, amount::float8 AS amount, deleted_at AS deleted,
                receipt_document_id AS document, receipt_external_url AS link
           FROM transactions WHERE id = $1`,
        [TX_ID],
      )
    ).rows[0]
  const journal = async () =>
    (
      await raw.query<{ action: string; metadata: Record<string, unknown> }>(
        'SELECT action, metadata FROM transaction_audit_log WHERE target_id = $1',
        [TX_ID],
      )
    ).rows

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'transactions', column: 'receipt_document_id' }])
    raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], application_name: APP_NAME })
    race = lockRace(raw, APP_NAME)
    const db = Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, {
      pool,
      db: drizzle(pool, { schema }),
    })
    service = makeTransactionsService({
      db,
      notificationsService: new NotificationsService(db, {} as never),
    })
    const invoices = { autoCreateForSeniorPayout: () => Promise.resolve() }
    settlement = new PendingSettlementService(db, invoices as never, {} as never)
  })

  beforeEach(async () => {
    await clean()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role)
       SELECT u.id, u.id || '@spec.test', u.role, u.role::role
         FROM unnest($1::uuid[], $2::text[]) AS u(id, role)`,
      [USER_IDS, ['ADMIN', 'SENIOR', 'DROP']],
    )
    await raw.query(
      `INSERT INTO payout_requests (id, senior_id, income_amount, payable_amount, contract_address)
       VALUES ($1, $2, 100, 74, '0x0000000000000000000000000000000000000001')`,
      [REQUEST_ID, SENIOR_ID],
    )
    await raw.query(
      `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
       VALUES ($1, $2, 'RECEIPT', 'file.pdf', $3, 10, 'application/pdf', $2)`,
      [DOC_ID, ADMIN_ID, `spec/${DOC_ID}.pdf`],
    )
  })

  afterAll(async () => {
    if (!raw) return
    await clean()
    await pool.end()
    await raw.end()
  })

  describe.each<[IncomeType, () => Promise<unknown>]>([
    ['SENIOR_INCOME', () => service.updateSeniorIncome(TX_ID, { amount: 999 }, senior)],
    ['DROP_INCOME', () => service.updateDropIncome(TX_ID, { amount: 999 }, drop)],
  ])('resubmit of a rejected %s', (type, resubmit) => {
    beforeEach(() => seed(type, 'REJECTED'))

    it.each(['PENDING', 'VALIDATED', 'PENDING_PAYMENT'])(
      'the income became %s meanwhile: refused, the income stays as it is',
      async (status) => {
        expect(await behind(`status = '${status}'`, resubmit)).toBe(
          'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
        )

        expect(await row()).toMatchObject({ status, amount: 100 })
      },
    )

    it('the income was deleted meanwhile: the answer says so', async () => {
      expect(await behind('deleted_at = now()', resubmit)).toBe(
        'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST',
      )
    })

    it('control: a change that leaves the income rejected does not stop it', async () => {
      expect(await behind(`notes = 'x'`, resubmit)).toBe('written')

      expect(await row()).toMatchObject({ status: 'PENDING', amount: 999 })
    })
  })

  describe('the journal names the amount that was decided on', () => {
    it.each([
      ['validate', 'VALIDATE'],
      ['reject', 'REJECT'],
    ] as const)('%s', async (action, entry) => {
      await seed('SENIOR_INCOME', 'PENDING')

      expect(
        await behind(`amount = 200, currency = 'USD'`, () =>
          service.validateTransaction(TX_ID, action, action === 'reject' ? 'blurry' : null, admin),
        ),
      ).toBe('written')

      expect(await journal()).toMatchObject([
        {
          action: entry,
          metadata: { type: 'SENIOR_INCOME', amount: '200.000000', currency: 'USD' },
        },
      ])
    })

    it('delete', async () => {
      await seed('SENIOR_INCOME', 'VALIDATED')

      expect(
        await behind(`amount = 200, currency = 'USD'`, () =>
          service.adminDeleteTransaction(TX_ID, 'entered twice', admin),
        ),
      ).toBe('written')

      expect(await journal()).toMatchObject([
        { action: 'DELETE', metadata: { amount: '200.000000', currency: 'USD' } },
      ])
    })
  })

  it('a restore journals the deletion that it undoes, not the one it read before', async () => {
    await seed('SENIOR_INCOME', 'VALIDATED')
    await raw.query(
      `UPDATE transactions SET deleted_at = now(), deletion_reason = 'entered twice' WHERE id = $1`,
      [TX_ID],
    )

    // Restored and deleted again by another ADMIN meanwhile.
    expect(
      await behind(`deleted_at = now(), deletion_reason = 'wrong project'`, () =>
        service.restoreTransaction(TX_ID, 'it was right', admin),
      ),
    ).toBe('written')

    expect(await row()).toMatchObject({ deleted: null })
    expect(await journal()).toEqual([
      {
        action: 'RESTORE',
        metadata: { reason: 'it was right', previousDeletionReason: 'wrong project' },
      },
    ])
  })

  it('delete of an income that a payout request took meanwhile is refused', async () => {
    await seed('SENIOR_INCOME', 'VALIDATED')

    expect(
      await behind(`status = 'PENDING_PAYMENT', payout_request_id = '${REQUEST_ID}'`, () =>
        service.adminDeleteTransaction(TX_ID, 'entered twice', admin),
      ),
    ).toBe('FINANCE_DELETE_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN')

    expect(await row()).toMatchObject({ status: 'PENDING_PAYMENT', deleted: null })
    expect(await journal()).toEqual([])
  })

  it('a second reject after a resubmit is told to the author too', async () => {
    await seed('SENIOR_INCOME', 'PENDING')
    await service.validateTransaction(TX_ID, 'reject', 'first', admin)
    await service.updateSeniorIncome(TX_ID, { amount: 90 }, senior)
    await service.validateTransaction(TX_ID, 'reject', 'second', admin)

    const { rows } = await raw.query<{ reason: string }>(
      `SELECT data->>'rejectionReasonPreview' AS reason FROM notifications
        WHERE user_id = $1 AND type = 'TRANSACTION_STATUS_CHANGED' ORDER BY created_at`,
      [SENIOR_ID],
    )
    expect(rows.map(({ reason }) => reason)).toEqual(['first', 'second'])
  })

  describe.each<[string, () => Promise<unknown>]>([
    [
      'attachOrReplaceReceipt',
      () => service.attachOrReplaceReceipt(TX_ID, { receiptExternalUrl: NEW_LINK }, admin),
    ],
    [
      'adminUpdateTransaction',
      () => service.adminUpdateTransaction(TX_ID, { receiptExternalUrl: NEW_LINK }, admin),
    ],
  ])('%s after another receipt was linked meanwhile', (_name, swap) => {
    beforeEach(() => seed('SENIOR_INCOME', 'VALIDATED'))

    // The journal would name the receipt before it, so nothing would protect the linked file.
    it.each([
      ['a file', `receipt_external_url = NULL, receipt_document_id = '${DOC_ID}'`, DOC_ID, null],
      ['a link', `receipt_external_url = '${OLD_LINK}2'`, null, `${OLD_LINK}2`],
    ])('%s: refused, that receipt stays', async (_kind, change, document, link) => {
      expect(await behind(change, swap)).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')

      expect(await row()).toMatchObject({ document, link })
      expect(await journal()).toEqual([])
    })
  })

  describe.each<[PayableType, string, () => Promise<unknown>]>([
    [
      'SALARY',
      'PENDING',
      () => service.paySalary(TX_ID, { receiptExternalUrl: NEW_LINK, currency: 'EUR' }, admin),
    ],
    [
      'SENIOR_PENDING_PAYOUT',
      'PENDING_PAYMENT',
      () =>
        settlement.settleByAdminSourceTransaction(TX_ID, admin, {
          receiptExternalUrl: NEW_LINK,
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: ADMIN_ID,
          currency: 'USD',
        }),
    ],
  ])('pay of a %s after another receipt was linked meanwhile', (type, status, pay) => {
    // The journal entry is what keeps a replaced file from being deleted.
    it.each([
      ['a file', `receipt_external_url = NULL, receipt_document_id = '${DOC_ID}'`, DOC_ID, null],
      ['a link', `receipt_external_url = '${OLD_LINK}2'`, null, `${OLD_LINK}2`],
    ])('%s: the journal names it as the replaced one', async (_kind, change, document, link) => {
      await seed(type, status)
      if (type === 'SENIOR_PENDING_PAYOUT') {
        await raw.query(
          `INSERT INTO pending_obligations (creditor_user_id, debtor_type, debtor_user_id,
             source_transaction_id, amount, currency, status)
           VALUES ($1, 'ADMIN', $2, $3, 100, 'EUR', 'PENDING')`,
          [SENIOR_ID, ADMIN_ID, TX_ID],
        )
      }

      expect(await behind(change, pay)).toBe('written')

      expect(await row()).toMatchObject({ status: 'PAID', document: null, link: NEW_LINK })
      expect(await journal()).toMatchObject([
        {
          action: 'PAY',
          metadata: { oldDocId: document, oldExtUrl: link, newDocId: null, newExtUrl: NEW_LINK },
        },
      ])
    })
  })

  it('an author replaces a receipt while the income becomes paid: refused, the receipt stays', async () => {
    await seed('SENIOR_INCOME', 'VALIDATED')

    expect(
      await behind(`status = 'PAID'`, () =>
        service.attachOrReplaceReceipt(TX_ID, { receiptExternalUrl: NEW_LINK }, senior),
      ),
    ).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')

    expect(await row()).toMatchObject({ status: 'PAID', link: OLD_LINK })
    expect(await journal()).toEqual([])
  })

  it('control: an edit that writes no receipt does not mind a new one', async () => {
    await seed('SENIOR_INCOME', 'VALIDATED')

    expect(
      await behind(`receipt_external_url = '${NEW_LINK}'`, () =>
        service.adminUpdateTransaction(TX_ID, { notes: 'checked' }, admin),
      ),
    ).toBe('written')

    expect(await row()).toMatchObject({ link: NEW_LINK })
  })
})
