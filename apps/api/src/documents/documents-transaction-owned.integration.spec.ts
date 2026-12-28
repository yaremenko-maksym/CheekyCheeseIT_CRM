/**
 * A document that a transaction points at (its receipt or its invoice) cannot be deleted. REAL DB.
 *
 * 1. The delete is refused for every role while a live transaction points at the document.
 * 2. The permanent delete is refused while any transaction points at it, also a deleted one: an ADMIN
 *    can restore that transaction, nobody can restore the file.
 * 3. The document row is locked before the check, so a transaction that takes the document at the
 *    same moment is seen; the transaction row is never waited for, so voiding an invoice (which locks
 *    the transaction first, the document second) cannot deadlock with a delete.
 * 4. The same for an earlier receipt that only the journal of the transaction still names.
 * 5. The list marks a deleted document whose permanent delete would be refused, and no other.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_test@127.0.0.1:55494/crm_test_x \
 *     pnpm --filter @crm/api exec vitest run documents-transaction-owned.integration.spec
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { DocumentsService } from './documents.service'

const APP_NAME = 'documents-transaction-owned-spec'
const ADMIN_ID = '18182000-0000-4000-aa00-000000000001'
const SENIOR_ID = '18182000-0000-4000-aa00-000000000002'
const DOC_ID = '18182000-0000-4000-bb00-000000000001'
const TX_ID = '18182000-0000-4000-cc00-000000000001'

const admin = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const owner = { id: SENIOR_ID, role: 'SENIOR' } as SessionUser

const KINDS = [
  { category: 'RECEIPT', link: 'receipt_document_id' },
  { category: 'INVOICE', link: 'invoice_document_id' },
] as const

const refused = {
  response: expect.objectContaining({ code: 'DOCUMENT_OWNED_BY_TRANSACTION', statusCode: 409 }),
}

describe.skipIf(!hasDatabaseUrl())('a document owned by a transaction (real DB)', () => {
  let raw: Pool
  let pool: Pool
  let service: DocumentsService
  let race: ReturnType<typeof lockRace>
  const s3 = { deleteOrThrow: vi.fn() }

  const clean = async () => {
    await raw.query('DELETE FROM transaction_audit_log WHERE target_id = $1', [TX_ID])
    await raw.query('DELETE FROM transactions WHERE id = $1', [TX_ID])
    await raw.query('DELETE FROM documents WHERE id = $1', [DOC_ID])
    await raw.query('DELETE FROM users WHERE id = ANY($1)', [[ADMIN_ID, SENIOR_ID]])
  }
  const seed = async (
    kind: (typeof KINDS)[number],
    state: { documentDeleted?: boolean; transactionDeleted?: boolean; linked?: boolean } = {},
  ) => {
    const { documentDeleted = false, transactionDeleted = false, linked = true } = state
    await raw.query(
      `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by, deleted_at)
       VALUES ($1, $2, $3, 'file.pdf', $4, 10, 'application/pdf', $2, $5)`,
      [DOC_ID, SENIOR_ID, kind.category, `spec/${DOC_ID}.pdf`, documentDeleted ? new Date() : null],
    )
    await raw.query(
      `INSERT INTO transactions (id, type, amount, tx_date, period_month, created_by, deleted_at, ${kind.link})
       VALUES ($1, 'SENIOR_INCOME', 100, now(), '2026-12', $2, $3, $4)`,
      [TX_ID, ADMIN_ID, transactionDeleted ? new Date() : null, linked ? DOC_ID : null],
    )
  }
  const listedAsHeld = async () => {
    const listed = await service.list(admin, { includeDeleted: true, ownerId: SENIOR_ID })
    return listed.find((d) => d.id === DOC_ID)?.heldByTransaction
  }
  const document = async () => {
    const { rows } = await raw.query<{ deleted: boolean }>(
      'SELECT deleted_at IS NOT NULL AS deleted FROM documents WHERE id = $1',
      [DOC_ID],
    )
    return rows[0] === undefined ? 'gone' : rows[0].deleted ? 'deleted' : 'active'
  }
  const linkOf = async (kind: (typeof KINDS)[number]) => {
    const { rows } = await raw.query<{ link: string | null }>(
      `SELECT ${kind.link} AS link FROM transactions WHERE id = $1`,
      [TX_ID],
    )
    return rows[0]!.link
  }

  beforeAll(async () => {
    const connectionString = process.env['DATABASE_URL']
    raw = new Pool({ connectionString, max: 4 })
    pool = new Pool({ connectionString, max: 4, application_name: APP_NAME })
    const db = { db: drizzle(pool, { schema }) } as unknown as DatabaseService
    await assertRealDbSchema(KINDS.map(({ link }) => ({ table: 'transactions', column: link })))
    race = lockRace(raw, APP_NAME)
    service = new DocumentsService(db, s3 as never, {} as never, {} as never)
  })

  beforeEach(async () => {
    s3.deleteOrThrow.mockReset().mockResolvedValue(undefined)
    await clean()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role)
       VALUES ($1, 'tx-owned-admin@spec.test', 'Spec Admin', 'ADMIN'),
              ($2, 'tx-owned-senior@spec.test', 'Spec Senior', 'SENIOR')`,
      [ADMIN_ID, SENIOR_ID],
    )
  })

  afterAll(async () => {
    if (!raw) return
    await clean()
    await pool.end()
    await raw.end()
  })

  describe.each(KINDS)('$category', (kind) => {
    it.each([
      ['the owner', owner],
      ['an ADMIN', admin],
    ])('a live transaction points at it: %s cannot delete it', async (_who, actor) => {
      await seed(kind)

      await expect(service.softDelete(actor, DOC_ID)).rejects.toMatchObject(refused)

      expect(await document()).toBe('active')
    })

    it('a live transaction points at an already deleted one: no permanent delete, a restore works', async () => {
      await seed(kind, { documentDeleted: true })

      expect(await listedAsHeld()).toBe(true)
      await expect(service.hardDelete(admin, DOC_ID)).rejects.toMatchObject(refused)
      expect(s3.deleteOrThrow).not.toHaveBeenCalled()
      expect(await linkOf(kind)).toBe(DOC_ID)

      await service.restore(admin, DOC_ID)
      expect(await document()).toBe('active')
    })

    it('a deleted transaction points at it: it can be deleted, but not permanently', async () => {
      await seed(kind, { transactionDeleted: true })

      await service.softDelete(owner, DOC_ID)
      expect(await document()).toBe('deleted')

      expect(await listedAsHeld()).toBe(true)
      await expect(service.hardDelete(admin, DOC_ID)).rejects.toMatchObject(refused)
      expect(s3.deleteOrThrow).not.toHaveBeenCalled()
      expect(await linkOf(kind)).toBe(DOC_ID)
    })

    it('no transaction points at it: both deletes work as before', async () => {
      await seed(kind, { linked: false })

      await service.softDelete(owner, DOC_ID)
      expect(await document()).toBe('deleted')

      expect(await listedAsHeld()).toBeUndefined()
      await service.hardDelete(admin, DOC_ID)
      expect(await document()).toBe('gone')
      expect(s3.deleteOrThrow).toHaveBeenCalledTimes(1)
    })

    it('the storage fails: the row stays, the lock is free, a second try works', async () => {
      await seed(kind, { documentDeleted: true, linked: false })
      s3.deleteOrThrow.mockRejectedValueOnce(new Error('storage down'))

      await expect(service.hardDelete(admin, DOC_ID)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'DOCUMENT_DELETE_STORAGE_FAILED' }),
      })
      expect(await document()).toBe('deleted')

      await service.hardDelete(admin, DOC_ID)
      expect(await document()).toBe('gone')
    })

    it('the thumbnail cannot be removed: 503, the file is not touched, the row stays', async () => {
      await seed(kind, { documentDeleted: true, linked: false })
      await raw.query('UPDATE documents SET thumbnail_s3_key = $1 WHERE id = $2', [
        'spec/thumb.jpg',
        DOC_ID,
      ])
      s3.deleteOrThrow.mockRejectedValueOnce(new Error('storage down'))

      await expect(service.hardDelete(admin, DOC_ID)).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'DOCUMENT_DELETE_STORAGE_FAILED',
          statusCode: 503,
        }),
      })

      expect(s3.deleteOrThrow.mock.calls.map(([key]) => key)).toEqual(['spec/thumb.jpg'])
      expect(await document()).toBe('deleted')
    })

    it('a transaction takes it at the same moment: the delete waits, then refuses', async () => {
      await seed(kind, { linked: false })
      const client = await raw.connect()
      try {
        await client.query('BEGIN')
        await client.query(`UPDATE transactions SET ${kind.link} = $1 WHERE id = $2`, [
          DOC_ID,
          TX_ID,
        ])
        const deletion = service.softDelete(owner, DOC_ID).then(
          () => 'deleted',
          (e: { response?: { code?: string } }) => e.response?.code,
        )
        await race.untilQueued(1)
        await client.query('COMMIT')

        expect(await deletion).toBe('DOCUMENT_OWNED_BY_TRANSACTION')
        expect(await document()).toBe('active')
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    })

    it('a transaction takes it during the permanent delete: it waits and fails, no link to a lost file', async () => {
      await seed(kind, { documentDeleted: true, linked: false })
      let removeFile = () => {}
      const removing = new Promise<void>((started) => {
        s3.deleteOrThrow.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              removeFile = resolve
              started()
            }),
        )
      })
      const deletion = service.hardDelete(admin, DOC_ID)
      await removing
      const binding = pool
        .query(`UPDATE transactions SET ${kind.link} = $1 WHERE id = $2`, [DOC_ID, TX_ID])
        .then(
          () => 'bound',
          (e: { code?: string }) => e.code,
        )
      try {
        await race.untilQueued(1)
      } finally {
        removeFile()
      }

      await deletion
      expect(await binding).toBe('23503')
      expect(await document()).toBe('gone')
      expect(await linkOf(kind)).toBeNull()
    })

    it('a session holds the transaction row and then takes the document: no wait, no deadlock', async () => {
      await seed(kind)
      const client = await raw.connect()
      try {
        await client.query('BEGIN')
        await client.query(`SET LOCAL lock_timeout = '5s'`)
        await client.query('SELECT id FROM transactions WHERE id = $1 FOR UPDATE', [TX_ID])

        await expect(service.softDelete(owner, DOC_ID)).rejects.toMatchObject(refused)

        await client.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [DOC_ID])
        await client.query(`UPDATE transactions SET ${kind.link} = NULL WHERE id = $1`, [TX_ID])
        await client.query('COMMIT')
        expect(await document()).toBe('deleted')
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    })
  })

  describe.each([
    ['a receipt that was replaced', { oldDocId: DOC_ID }],
    [
      'the receipt of a payment that was reopened',
      { before: { receiptDocumentId: DOC_ID }, after: {} },
    ],
  ])('%s', (_name, metadata) => {
    const [RECEIPT] = KINDS
    const journal = (entry: object) =>
      raw.query(
        `INSERT INTO transaction_audit_log (target_id, action, metadata) VALUES ($1, 'REPLACE', $2)`,
        [TX_ID, entry],
      )

    it('the transaction is live: no delete, by the owner or permanently', async () => {
      await seed(RECEIPT, { linked: false })
      await journal(metadata)

      await expect(service.softDelete(owner, DOC_ID)).rejects.toMatchObject(refused)
      // The journal keeps ids as text: a request with the id in upper case is the same document.
      await expect(service.softDelete(admin, DOC_ID.toUpperCase())).rejects.toMatchObject(refused)
      expect(await document()).toBe('active')

      await raw.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [DOC_ID])
      await expect(service.hardDelete(admin, DOC_ID)).rejects.toMatchObject(refused)
      await expect(service.hardDelete(admin, DOC_ID.toUpperCase())).rejects.toMatchObject(refused)
      expect(s3.deleteOrThrow).not.toHaveBeenCalled()
    })

    it('the transaction is deleted: it can be deleted, but not permanently', async () => {
      await seed(RECEIPT, { linked: false, transactionDeleted: true })
      await journal(metadata)

      await service.softDelete(owner, DOC_ID)
      expect(await document()).toBe('deleted')
      expect(await listedAsHeld()).toBe(true)
      await expect(service.hardDelete(admin, DOC_ID)).rejects.toMatchObject(refused)
    })
  })

  it('the journal names it only as the new receipt of a row that has another one now: it can be deleted', async () => {
    await seed(KINDS[0], { linked: false })
    await raw.query(
      `INSERT INTO transaction_audit_log (target_id, action, metadata) VALUES ($1, 'ATTACH', $2)`,
      [TX_ID, { oldDocId: null, newDocId: DOC_ID }],
    )

    await service.softDelete(owner, DOC_ID)
    expect(await document()).toBe('deleted')
  })
})
