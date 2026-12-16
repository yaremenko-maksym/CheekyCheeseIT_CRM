import { randomUUID } from 'crypto'
import { HttpException } from '@nestjs/common'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import * as schema from '../database/schema'
import { pendingObligations, projects, transactions, users } from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { bookAdminObligations } from './admin-obligations.util'

/**
 * Company-account removal S2, AC 6 (design note D7): `bookAdminObligations` books every new IOU
 * as the sole active ADMIN's debt, and refuses with 409 FINANCE_SOLE_ADMIN_REQUIRED (rolling back
 * the caller's whole write) when there is no single active ADMIN.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_s2_lb \
 *     pnpm --filter @crm/api exec vitest run src/finance/admin-obligations.integration.spec.ts
 */

const ADMIN_A = randomUUID()
const ADMIN_B = randomUUID()
const SENIOR = randomUUID()
const DROP = randomUUID()
const PROJECT_ID = randomUUID()
const USER_IDS = [ADMIN_A, ADMIN_B, SENIOR, DROP]

describe.skipIf(!hasDatabaseUrl())(
  'bookAdminObligations — sole ADMIN debtor (real Postgres)',
  () => {
    let pool: Pool
    let db: ReturnType<typeof drizzle<typeof schema>>
    let restore: (() => Promise<void>) | null = null

    // The caller's write (an income row) and the booking share one transaction, as in production.
    const declareIncome = () =>
      db.transaction(async (tx) => {
        await tx.insert(transactions).values({
          type: 'ADMIN_INCOME',
          status: 'PAID',
          amount: '1000',
          currency: 'USDT',
          projectId: PROJECT_ID,
          createdBy: ADMIN_A,
          periodMonth: '2026-12',
          txDate: new Date('2026-12-10'),
        })
        return bookAdminObligations(tx, {
          incomeAmount: 1000,
          projectId: PROJECT_ID,
          companyName: 'Sole Admin Booking Co',
          createdBy: ADMIN_A,
          periodMonth: '2026-12',
          txDate: new Date('2026-12-10'),
          manager: { managerId: null, managerSharePercent: null, managerSharePercentSource: null },
          senior: { id: SENIOR, role: 'SENIOR', shareSnapshot: { value: 40, source: 'PROJECT' } },
          drop: { id: DROP, shareSnapshot: { value: 10, source: 'PROJECT' } },
        })
      })

    const projectRows = () =>
      db.select().from(transactions).where(eq(transactions.projectId, PROJECT_ID))
    const projectObligations = async () => {
      const rows = await projectRows()
      if (rows.length === 0) return []
      return db
        .select()
        .from(pendingObligations)
        .where(
          inArray(
            pendingObligations.sourceTransactionId,
            rows.map((r) => r.id),
          ),
        )
    }

    async function expect409(p: Promise<unknown>): Promise<void> {
      const err = await p.then(
        () => null,
        (e: unknown) => e,
      )
      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'FINANCE_SOLE_ADMIN_REQUIRED',
      })
    }

    async function cleanupProjectRows(): Promise<void> {
      const rows = await projectRows()
      const ids = rows.map((r) => r.id)
      if (ids.length > 0) {
        await db
          .delete(pendingObligations)
          .where(inArray(pendingObligations.sourceTransactionId, ids))
        await db.delete(transactions).where(inArray(transactions.id, ids))
      }
    }

    beforeAll(async () => {
      pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 3 })
      const which = await pool.query<{ db: string }>('SELECT current_database() AS db')
      if (which.rows[0]?.db === 'crm_db') {
        await pool.end()
        throw new Error('[admin-obligations] REFUSING to run against the live crm_db')
      }
      db = drizzle(pool, { schema })
      const base = (id: string, label: string) => ({
        id,
        email: `ao-booking-${label}-${id}@test.spec`,
        displayName: `AO Booking Spec ${label}`,
      })
      await db.insert(users).values([
        { ...base(ADMIN_A, 'a'), role: 'ADMIN' },
        { ...base(ADMIN_B, 'b'), role: 'ADMIN' },
        { ...base(SENIOR, 'senior'), role: 'SENIOR' },
        { ...base(DROP, 'drop'), role: 'JUNIOR' },
      ])
      await db.insert(projects).values({
        id: PROJECT_ID,
        name: 'AO Booking Project',
        companyName: 'Sole Admin Booking Co',
        domain: 'fintech',
        startDate: new Date('2025-01-01'),
        seniorId: SENIOR,
        dropId: DROP,
        currency: 'USDT',
        rate: 1000,
        paymentType: 'USDT',
      })
    })

    afterEach(async () => {
      await cleanupProjectRows()
      if (restore) await restore()
      restore = null
    })

    afterAll(async () => {
      if (db) {
        await cleanupProjectRows()
        await db.delete(projects).where(eq(projects.id, PROJECT_ID))
        await db.delete(users).where(inArray(users.id, USER_IDS))
      }
      if (pool) await pool.end()
    })

    it('exactly one active ADMIN: both IOUs owed by that ADMIN; pending rows carry no sender, label or funding', async () => {
      restore = await isolateSoleAdmin(db, ADMIN_A)

      expect(await declareIncome()).toEqual({
        seniorAmount: 400,
        dropAmount: 100,
        retainedAmount: 0,
      })

      const obligations = await projectObligations()
      expect(obligations).toHaveLength(2)
      for (const o of obligations) {
        expect(o.debtorType).toBe('ADMIN')
        expect(o.debtorUserId).toBe(ADMIN_A)
        expect(o.status).toBe('PENDING')
      }
      const pending = (await projectRows()).filter((r) => r.type !== 'ADMIN_INCOME')
      expect(pending.map((r) => r.type).sort()).toEqual([
        'DROP_PENDING_PAYOUT',
        'SENIOR_PENDING_PAYOUT',
      ])
      for (const r of pending) {
        expect(r.senderId).toBeNull()
        expect(r.senderLabel).toBeNull()
        expect(r.fundingSource).toBeNull()
      }
    })

    it('two active ADMINs: 409, and the whole write rolls back (no income, no IOU, no obligation)', async () => {
      restore = await isolateSoleAdmin(db, ADMIN_A)
      await db.update(users).set({ archivedAt: null }).where(eq(users.id, ADMIN_B))
      try {
        await expect409(declareIncome())
        expect(await projectRows()).toEqual([])
      } finally {
        await db.update(users).set({ archivedAt: new Date() }).where(eq(users.id, ADMIN_B))
      }
    })

    it('no active ADMIN: 409, and the whole write rolls back', async () => {
      restore = await isolateSoleAdmin(db, ADMIN_A)
      await db.update(users).set({ archivedAt: new Date() }).where(eq(users.id, ADMIN_A))
      try {
        await expect409(declareIncome())
        expect(await projectRows()).toEqual([])
      } finally {
        await db.update(users).set({ archivedAt: null }).where(eq(users.id, ADMIN_A))
      }
    })
  },
)
