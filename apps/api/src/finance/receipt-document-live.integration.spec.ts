/**
 * A deleted document cannot become the receipt of a transaction. REAL DB, every writer of
 * `receipt_document_id`.
 *
 * 1. Control: with a live document the writer sets the link.
 * 2. The document is deleted already: 404, nothing is written.
 * 3. The delete is open in another session while the writer runs: the writer waits for it, then
 *    answers 404 and writes nothing.
 * 4. A permanent delete that stopped halfway: its document stays refused, so the delete can finish.
 * 5. A transaction comes back from the trash only when its receipt and its invoice are live.
 * 6. The own receipt sent again with its id in upper case is the same document, not a new one.
 * 7. A document that is the receipt of another transaction: 409, nothing is written.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_test@127.0.0.1:55494/crm_test_x \
 *     pnpm --filter @crm/api exec vitest run receipt-document-live.integration.spec
 */
import { randomUUID } from 'crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachReceiptSchema, type SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { DocumentsService } from '../documents/documents.service'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import type { NbuCurrencyService } from './nbu-currency.service'
import { PendingSettlementService } from './pending-settlement.service'
import type { TransactionsService } from './transactions.service'

const APP_NAME = 'receipt-document-live-spec'
const ADMIN_ID = '19190000-0000-4000-aa00-000000000001'
const PARTNER_ID = '19190000-0000-4000-aa00-000000000002'
const MANAGER_ID = '19190000-0000-4000-aa00-000000000003'
const SENIOR_ID = '19190000-0000-4000-aa00-000000000004'
const DROP_ID = '19190000-0000-4000-aa00-000000000005'
const JUNIOR_ID = '19190000-0000-4000-aa00-000000000006'
const USER_IDS = [ADMIN_ID, PARTNER_ID, MANAGER_ID, SENIOR_ID, DROP_ID, JUNIOR_ID]
const PROJECT_ID = '19190000-0000-4000-dd00-000000000001'
const DOC_ID = '19190000-0000-4000-bb00-000000000001'
const TX_ID = '19190000-0000-4000-cc00-000000000001'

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

const nbu = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20261201' }),
} as unknown as NbuCurrencyService
const invoices = new Proxy({}, { get: () => () => Promise.resolve() }) as never

const receipt = { receiptDocumentId: DOC_ID }
const booking = () => ({ ...receipt, idempotencyKey: randomUUID(), amount: 100, currency: 'EUR' })

interface Services {
  finance: TransactionsService
  settlement: PendingSettlementService
}
interface Writer {
  name: string
  actor: SessionUser
  /** An existing row the writer sets the receipt on: `type`, `status`, and who gets the money. */
  row?: { type: string; status: string; receiverId: string }
  /** Whose the document must be, when not the actor's. */
  documentOwner?: string
  /** `createAdminIncome` takes only a project without a drop whose senior is the ADMIN. */
  ownProject?: true
  write: (s: Services) => Promise<unknown>
}

const WRITERS: Writer[] = [
  {
    name: 'createSeniorIncome',
    actor: senior,
    write: (s) => s.finance.createSeniorIncome({ ...booking(), projectId: PROJECT_ID }, senior),
  },
  {
    name: 'createDropIncome',
    actor: drop,
    write: (s) => s.finance.createDropIncome({ ...booking(), projectId: PROJECT_ID }, drop),
  },
  {
    name: 'createAdminIncome',
    actor: admin,
    ownProject: true,
    write: (s) =>
      s.finance.createAdminIncome({ ...booking(), currency: 'EUR', projectId: PROJECT_ID }, admin),
  },
  {
    name: 'createExpense',
    actor: admin,
    write: (s) => s.finance.createExpense({ ...booking(), category: 'Hosting' }, admin),
  },
  {
    name: 'createAdminTransfer',
    actor: admin,
    write: (s) => s.finance.createAdminTransfer({ ...booking(), receiverId: PARTNER_ID }, admin),
  },
  {
    name: 'createManagerPayout',
    actor: admin,
    write: (s) =>
      s.finance.createManagerPayout(
        { ...booking(), currency: 'EUR', receiverId: MANAGER_ID },
        admin,
      ),
  },
  {
    name: 'paySalary',
    actor: admin,
    row: { type: 'SALARY', status: 'PENDING', receiverId: JUNIOR_ID },
    write: (s) => s.finance.paySalary(TX_ID, { ...receipt, currency: 'EUR' }, admin),
  },
  {
    name: 'settleByAdmin',
    actor: admin,
    row: { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT', receiverId: SENIOR_ID },
    write: (s) =>
      s.settlement.settleByAdminSourceTransaction(TX_ID, admin, {
        ...receipt,
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: ADMIN_ID,
        currency: 'USD',
      }),
  },
  {
    name: 'updateSeniorIncome',
    actor: senior,
    row: { type: 'SENIOR_INCOME', status: 'REJECTED', receiverId: SENIOR_ID },
    write: (s) => s.finance.updateSeniorIncome(TX_ID, receipt, senior),
  },
  {
    name: 'updateDropIncome',
    actor: drop,
    row: { type: 'DROP_INCOME', status: 'REJECTED', receiverId: DROP_ID },
    write: (s) => s.finance.updateDropIncome(TX_ID, receipt, drop),
  },
  {
    name: 'attachOrReplaceReceipt',
    actor: admin,
    row: { type: 'EXPENSE', status: 'PAID', receiverId: PARTNER_ID },
    write: (s) => s.finance.attachOrReplaceReceipt(TX_ID, receipt, admin),
  },
  {
    name: 'adminUpdateTransaction',
    actor: admin,
    row: { type: 'EXPENSE', status: 'PAID', receiverId: PARTNER_ID },
    documentOwner: PARTNER_ID,
    write: (s) => s.finance.adminUpdateTransaction(TX_ID, receipt, admin),
  },
]

describe.skipIf(!hasDatabaseUrl())('a deleted document as a receipt (real DB)', () => {
  let raw: Pool
  let pool: Pool
  let services: Services
  let documents: DocumentsService
  const deleteOrThrow = vi.fn()
  let race: ReturnType<typeof lockRace>

  const clean = async () => {
    const mine = `SELECT id FROM transactions WHERE created_by = ANY($1::uuid[])`
    await raw.query(`DELETE FROM pending_obligations WHERE source_transaction_id IN (${mine})`, [
      USER_IDS,
    ])
    await raw.query(`DELETE FROM transaction_audit_log WHERE actor_id = ANY($1::uuid[])`, [
      USER_IDS,
    ])
    await raw.query(`DELETE FROM transactions WHERE created_by = ANY($1::uuid[])`, [USER_IDS])
    await raw.query('DELETE FROM documents WHERE id = $1', [DOC_ID])
    await raw.query('DELETE FROM projects WHERE id = $1', [PROJECT_ID])
    await raw.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [USER_IDS])
  }

  const seed = async (
    { actor, row, ownProject, documentOwner }: Writer,
    documentDeleted = false,
  ) => {
    if (ownProject) {
      await raw.query('UPDATE projects SET senior_id = $1, drop_id = NULL WHERE id = $2', [
        actor.id,
        PROJECT_ID,
      ])
    }
    await raw.query(
      `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by, deleted_at)
       VALUES ($1, $2, 'RECEIPT', 'file.pdf', $3, 10, 'application/pdf', $2, $4)`,
      [
        DOC_ID,
        documentOwner ?? actor.id,
        `spec/${DOC_ID}.pdf`,
        documentDeleted ? new Date() : null,
      ],
    )
    if (!row) return
    await raw.query(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_id, receiver_id,
         recipient_id, project_id, period_month, tx_date, created_by, salary_month, salary_origin)
       VALUES ($1, $2, $3, 100, $10, $4, $5, $6, $7, '2026-12', now(), $4, $8, $9)`,
      [
        TX_ID,
        row.type,
        row.status,
        ADMIN_ID,
        row.receiverId,
        row.type === 'SENIOR_PENDING_PAYOUT' ? row.receiverId : null,
        row.type === 'SALARY' || row.type === 'EXPENSE' ? null : PROJECT_ID,
        row.type === 'SALARY' ? '2026-12' : null,
        row.type === 'SALARY' ? 'CRON' : null,
        row.type === 'SENIOR_PENDING_PAYOUT' ? 'USDT' : 'EUR',
      ],
    )
    if (row.type !== 'SENIOR_PENDING_PAYOUT') return
    await raw.query(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, debtor_user_id,
         source_transaction_id, amount, currency, status)
       VALUES ($1, 'ADMIN', $2, $3, 100, 'USDT', 'PENDING')`,
      [row.receiverId, ADMIN_ID, TX_ID],
    )
  }

  /** What the writer left: `status` and the link of every row of this spec. */
  const rows = async () =>
    (
      await raw.query<{ status: string; linked: boolean }>(
        `SELECT status, receipt_document_id = $2 AS linked FROM transactions
          WHERE created_by = ANY($1::uuid[]) ORDER BY created_at`,
        [USER_IDS, DOC_ID],
      )
    ).rows

  const outcome = (writer: Writer) =>
    writer.write(services).then(
      () => 'written',
      (e: { response?: { code?: string } }) => e.response?.code ?? String(e),
    )

  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'transactions', column: 'receipt_document_id' },
      { table: 'documents', column: 'deleted_at' },
    ])
    raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
    pool = new Pool({
      connectionString: process.env['DATABASE_URL'],
      application_name: APP_NAME,
    })
    race = lockRace(raw, APP_NAME)
    const db = Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, {
      pool,
      db: drizzle(pool, { schema }),
    })
    documents = new DocumentsService(db, { deleteOrThrow } as never, {} as never, {} as never)
    services = {
      finance: makeTransactionsService({
        db,
        invoicesService: invoices,
        documentsService: documents,
        nbuCurrencyService: nbu,
        etherscanService: {} as never,
      }),
      settlement: new PendingSettlementService(db, invoices, nbu),
    }
  })

  beforeEach(async () => {
    await clean()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role)
       SELECT u.id, u.id || '@spec.test', u.role, u.role::role
         FROM unnest($1::uuid[], $2::text[]) AS u(id, role)`,
      [USER_IDS, ['ADMIN', 'ADMIN', 'MANAGER', 'SENIOR', 'DROP', 'JUNIOR']],
    )
    await raw.query(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, drop_id, currency, rate, payment_type)
       VALUES ($1, 'Receipt live', 'Corp', 'fintech', '2025-01-01', $2, $3, 'EUR', 1000, 'FOP')`,
      [PROJECT_ID, SENIOR_ID, DROP_ID],
    )
  })

  afterAll(async () => {
    if (!raw) return
    await clean()
    await pool.end()
    await raw.end()
  })

  describe.each(WRITERS)('$name', (writer) => {
    it('control: a live document becomes the receipt', async () => {
      await seed(writer)

      expect(await outcome(writer)).toBe('written')

      expect((await rows()).filter((r) => r.linked)).toHaveLength(1)
    })

    it('a deleted document is refused and nothing is written', async () => {
      await seed(writer, true)
      const before = await rows()

      expect(await outcome(writer)).toBe('FINANCE_RECEIPT_DOCUMENT_NOT_FOUND')

      expect(await rows()).toEqual(before)
    })

    it('a document that is the receipt of another transaction is refused by name', async () => {
      await seed(writer)
      await raw.query(
        `INSERT INTO transactions (type, status, amount, currency, sender_id, receiver_id,
           period_month, tx_date, created_by, receipt_document_id)
         VALUES ('EXPENSE', 'PAID', 5, 'EUR', $1, $2, '2026-12', now(), $1, $3)`,
        [ADMIN_ID, PARTNER_ID, DOC_ID],
      )
      const before = await rows()

      expect(await outcome(writer)).toBe('FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND')

      expect(await rows()).toEqual(before)
    })

    it('a delete that is still open: the writer waits for it, then refuses', async () => {
      await seed(writer)
      const before = await rows()
      const client = await raw.connect()
      try {
        await client.query('BEGIN')
        await client.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [DOC_ID])
        const writing = outcome(writer)
        await race.untilQueued(1)
        await client.query('COMMIT')

        expect(await writing).toBe('FINANCE_RECEIPT_DOCUMENT_NOT_FOUND')
        expect(await rows()).toEqual(before)
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    })
  })

  it('a permanent delete that stopped halfway: the document is refused, then the delete finishes', async () => {
    const attach = WRITERS.find((w) => w.name === 'attachOrReplaceReceipt')!
    await seed(attach, true)
    deleteOrThrow
      .mockReset()
      .mockRejectedValueOnce(new Error('storage down'))
      .mockResolvedValue(undefined)
    await expect(documents.hardDelete(admin, DOC_ID)).rejects.toMatchObject({
      response: { code: 'DOCUMENT_DELETE_STORAGE_FAILED', statusCode: 503 },
    })

    expect(await outcome(attach)).toBe('FINANCE_RECEIPT_DOCUMENT_NOT_FOUND')

    await documents.hardDelete(admin, DOC_ID)
    const left = await raw.query('SELECT id FROM documents WHERE id = $1', [DOC_ID])
    expect(left.rows).toEqual([])
  })

  describe.each(['receipt_document_id', 'invoice_document_id'])(
    'a transaction in the trash whose %s is deleted',
    (link) => {
      const attach = WRITERS.find((w) => w.name === 'attachOrReplaceReceipt')!

      const seedTrashed = async (documentDeleted: boolean) => {
        await seed(attach, documentDeleted)
        await raw.query(`UPDATE transactions SET ${link} = $1, deleted_at = now() WHERE id = $2`, [
          DOC_ID,
          TX_ID,
        ])
      }
      const code = (e: { response?: { code?: string } }) => e.response?.code ?? String(e)
      const restore = () =>
        services.finance.restoreTransaction(TX_ID, 'back again', admin).then(() => 'restored', code)
      const archive = () => documents.softDelete(admin, DOC_ID).then(() => 'archived', code)
      /** Whether the transaction and its document are live, and the journal of the row. */
      const state = async () =>
        (
          await raw.query<{ tx: boolean; doc: boolean; journal: string }>(
            `SELECT t.deleted_at IS NULL AS tx, d.deleted_at IS NULL AS doc,
                  (SELECT count(*) FROM transaction_audit_log WHERE target_id = t.id) AS journal
             FROM transactions t JOIN documents d ON d.id = t.${link}
            WHERE t.id = $1`,
            [TX_ID],
          )
        ).rows[0]

      beforeEach(() => raw.query('DELETE FROM transaction_audit_log WHERE target_id = $1', [TX_ID]))

      it('is not restored; after the document is restored it is', async () => {
        await seedTrashed(true)

        expect(await restore()).toBe('FINANCE_RESTORE_DOCUMENT_ARCHIVED')
        expect(await state()).toEqual({ tx: false, doc: false, journal: '0' })

        await documents.restore(admin, DOC_ID)
        expect(await restore()).toBe('restored')
        expect(await state()).toEqual({ tx: true, doc: true, journal: '1' })
      })

      it('the document is archived first: the restore waits for it, then refuses', async () => {
        await seedTrashed(false)
        const client = await raw.connect()
        try {
          await client.query('BEGIN')
          await client.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [DOC_ID])
          const restoring = restore()
          await race.untilQueued(1)
          await client.query('COMMIT')

          expect(await restoring).toBe('FINANCE_RESTORE_DOCUMENT_ARCHIVED')
          expect(await state()).toEqual({ tx: false, doc: false, journal: '0' })
        } finally {
          await client.query('ROLLBACK')
          client.release()
        }
      })

      it('the restore is first: the archive waits for it, then refuses', async () => {
        await seedTrashed(false)
        const client = await raw.connect()
        try {
          // Holds the restore at its journal entry (foreign key on the actor), after the check.
          await client.query('BEGIN')
          await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [ADMIN_ID])
          const restoring = restore()
          await race.untilQueued(1)
          const archiving = archive()
          await race.untilQueued(2)
          await client.query('COMMIT')

          expect(await restoring).toBe('restored')
          expect(await archiving).toBe('DOCUMENT_OWNED_BY_TRANSACTION')
          expect(await state()).toEqual({ tx: true, doc: true, journal: '1' })
        } finally {
          await client.query('ROLLBACK')
          client.release()
        }
      })
    },
  )

  it('the own receipt with its id in upper case stays linked and is not deleted', async () => {
    const attach = WRITERS.find((w) => w.name === 'attachOrReplaceReceipt')!
    await seed(attach)
    await raw.query('UPDATE transactions SET receipt_document_id = $1 WHERE id = $2', [
      DOC_ID,
      TX_ID,
    ])

    const body = attachReceiptSchema.parse({ receiptDocumentId: DOC_ID.toUpperCase() })
    await services.finance.attachOrReplaceReceipt(TX_ID, body, admin)

    expect((await rows()).map((r) => r.linked)).toEqual([true])
  })
})
