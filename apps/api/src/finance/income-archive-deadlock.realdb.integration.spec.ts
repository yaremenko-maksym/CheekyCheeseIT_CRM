/**
 * An income declared for a project against a person archive, on real Postgres. The archive locks the
 * person's `users` row first, then projects of theirs `FOR UPDATE`: those whose pending share proposal
 * it cancels, and for a drop every live one. Its plain `UPDATE projects` does not conflict with the
 * `KEY SHARE` of a foreign key, only with the `FOR SHARE` an income with a named receiver takes.
 *
 *  - `declareUsdtProjectIncome` holds the project when it books the obligation, whose foreign key
 *    needs the creditor's `users` row: the orders cross.
 *  - `createSeniorIncome` / `createDropIncome` take both rows through the foreign keys of one insert.
 *    Postgres checks those in trigger-name order, and the names hold OIDs: each database has its own
 *    order, so the orders can cross here too. The run annotates which order it met.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())`; a set-but-unusable DATABASE_URL fails
 * `beforeAll` loudly.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import {
  consumedTxHashes,
  pendingObligations,
  projects,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { outcomeOf, runIntoDeadlock, waitUntilBlockedBy } from './__test-helpers__/real-locks'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'

const id = (n: number) => `1dc00000-0000-4000-aa00-${String(n).padStart(12, '0')}`
const person = (n: number, role: SessionUser['role']): SessionUser => ({
  id: id(n),
  email: `income-archive-${n}@test.spec`,
  displayName: `Income Archive ${n}`,
  avatarUrl: null,
  role,
  seniorSharePercent: role === 'SENIOR' ? 26 : 0,
  legalFullName: null,
  locale: 'uk',
})
const ADMIN = person(1, 'ADMIN')
const SENIOR = person(2, 'SENIOR')
const DROP = person(3, 'DROP')
const USER_IDS = [ADMIN.id, SENIOR.id, DROP.id]
const P_USDT = id(11)
const P_FOP = id(12)
const PROJECT_IDS = [P_USDT, P_FOP]

describe.skipIf(!hasDatabaseUrl())('project income against a person archive (real DB)', () => {
  let pool: Pool
  let dbSvc: DatabaseService
  let svc: ReturnType<typeof makeTransactionsService>
  let restoreSoleAdmin: (() => Promise<void>) | undefined

  async function clearMoney() {
    const mine = dbSvc.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(inArray(transactions.projectId, PROJECT_IDS))
    await dbSvc.db.delete(consumedTxHashes).where(inArray(consumedTxHashes.referenceId, mine))
    await dbSvc.db
      .delete(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, USER_IDS))
    await dbSvc.db.delete(transactions).where(inArray(transactions.projectId, PROJECT_IDS))
  }

  async function clean() {
    await clearMoney()
    await dbSvc.db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
    await dbSvc.db.delete(users).where(inArray(users.id, USER_IDS))
  }

  const rowsOn = (projectId: string) =>
    dbSvc.db
      .select({ id: transactions.id, type: transactions.type, receiverId: transactions.receiverId })
      .from(transactions)
      .where(eq(transactions.projectId, projectId))

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'transactions', column: 'source_income_transaction_id' }])
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const db = drizzle(pool, { schema })
    dbSvc = Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, { pool, db })
    svc = makeTransactionsService({ db: dbSvc })
    await clean()
    await db.insert(users).values(
      [ADMIN, SENIOR, DROP].map((u) => ({
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        role: u.role,
        seniorSharePercent: u.seniorSharePercent,
        dropSharePercent: 5,
      })),
    )
    await db.insert(projects).values(
      ([P_USDT, P_FOP] as const).map((projectId) => ({
        id: projectId,
        name: `Income Archive ${projectId.slice(-2)}`,
        companyName: 'Income Archive Corp',
        domain: 'fintech',
        startDate: new Date('2025-01-01'),
        seniorId: SENIOR.id,
        dropId: DROP.id,
        currency: 'USDT' as const,
        rate: 1000,
        paymentType: projectId === P_USDT ? ('USDT' as const) : ('FOP' as const),
        status: 'ACTIVE' as const,
      })),
    )
    restoreSoleAdmin = await isolateSoleAdmin(db, ADMIN.id)
  })

  beforeEach(clearMoney)

  afterAll(async () => {
    await restoreSoleAdmin?.()
    if (dbSvc) await clean()
    await pool?.end()
  })

  it.each([
    ['senior', SENIOR],
    ['drop', DROP],
  ])(
    'declareUsdtProjectIncome is the victim of a real deadlock over the %s → it is booked once',
    async (_who, creditor) => {
      const hash = `0x${randomUUID().replaceAll('-', '').padEnd(64, 'a')}`
      const idempotencyKey = randomUUID()
      await runIntoDeadlock(
        { pool, db: dbSvc.db },
        {
          lockedFirst: { table: 'projects', id: P_USDT },
          lockedSecond: { table: 'users', id: creditor.id },
        },
        () =>
          svc.declareUsdtProjectIncome(
            {
              idempotencyKey,
              projectId: P_USDT,
              amount: 1000,
              receiverId: ADMIN.id,
              receiptExternalUrl: `https://etherscan.io/tx/${hash}`,
            },
            ADMIN,
          ),
      )

      const rows = await rowsOn(P_USDT)
      expect(rows.map((r) => [r.type, r.receiverId]).sort()).toEqual([
        ['ADMIN_INCOME', ADMIN.id],
        ['DROP_PENDING_PAYOUT', DROP.id],
        ['SENIOR_PENDING_PAYOUT', SENIOR.id],
      ])
      const income = rows.find((r) => r.type === 'ADMIN_INCOME')!
      const obligations = await dbSvc.db
        .select({ creditor: pendingObligations.creditorUserId })
        .from(pendingObligations)
        .where(inArray(pendingObligations.creditorUserId, USER_IDS))
      expect(obligations.map((o) => o.creditor).sort()).toEqual([SENIOR.id, DROP.id].sort())
      const claims = await dbSvc.db
        .select({ referenceId: consumedTxHashes.referenceId })
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.txHash, hash))
      expect(claims).toEqual([{ referenceId: income.id }])
    },
    30_000,
  )

  it.for([
    ['createSeniorIncome', 'SENIOR_INCOME', SENIOR],
    ['createDropIncome', 'DROP_INCOME', DROP],
  ] as const)(
    '%s against an archive of the caller → it is booked once, whichever row it locks first',
    { timeout: 30_000 },
    async ([method, type, caller], { annotate }) => {
      const transactionSpy = vi.spyOn(dbSvc.db, 'transaction')
      const archive = await pool.connect()
      try {
        await archive.query('BEGIN')
        // If the orders cross, the income is the one Postgres kills.
        await archive.query(`SET LOCAL deadlock_timeout = '20s'`)
        await archive.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [caller.id])
        const running = outcomeOf(
          svc[method](
            {
              idempotencyKey: randomUUID(),
              projectId: P_FOP,
              amount: 1000,
              currency: 'EUR',
              receiptExternalUrl: `https://example.com/receipt/${randomUUID()}`,
            },
            caller,
          ),
        )
        // In either order the income waits for the archive: this throws if it never does.
        await waitUntilBlockedBy(pool, archive)
        await archive.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [P_FOP])
        await archive.query('ROLLBACK')
        expect(await running).toBeNull()
        const crossed = isDeadlock(await outcomeOf(transactionSpy.mock.results[0]!.value))
        await annotate(
          crossed
            ? 'project checked first: the first attempt died of a deadlock and was retried'
            : 'users checked first: the income only waited, no deadlock on this database',
        )
        expect(transactionSpy).toHaveBeenCalledTimes(crossed ? 2 : 1)
      } finally {
        archive.release(true)
        transactionSpy.mockRestore()
      }
      const booked = await dbSvc.db
        .select({ receiverId: transactions.receiverId })
        .from(transactions)
        .where(and(eq(transactions.projectId, P_FOP), eq(transactions.type, type)))
      expect(booked).toEqual([{ receiverId: caller.id }])
    },
  )
})
