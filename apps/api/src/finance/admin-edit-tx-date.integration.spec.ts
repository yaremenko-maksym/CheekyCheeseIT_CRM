import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { outcomeOf, waitUntilBlockedBy } from './__test-helpers__/real-locks'
import {
  pendingObligations,
  projects,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { withPeriodMonth } from './period-month.util'

/**
 * PR #1213 (SPEC-M-1 / AC4) — the ADMIN business-date edit against real Postgres.
 *
 * What only a real database can show: `tx_date` as STORED, the two journal rows
 * committed (or rolled back) in the SAME transaction as the UPDATE, and that every
 * refusal leaves both the row and the journal untouched.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_<name> \
 *     pnpm --filter @crm/api exec vitest run src/finance/admin-edit-tx-date.integration.spec.ts
 */

const ADMIN: SessionUser = {
  id: 'fa5a1e00-0000-4000-bb00-000000000001',
  email: 'txd-admin@test.spec',
  displayName: 'TXD Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const SENIOR: SessionUser = {
  ...ADMIN,
  id: 'fa5a1e00-0000-4000-bb00-000000000002',
  email: 'txd-senior@test.spec',
  displayName: 'TXD Senior',
  role: 'SENIOR',
}
const HR: SessionUser = {
  ...ADMIN,
  id: 'fa5a1e00-0000-4000-bb00-000000000003',
  email: 'txd-hr@test.spec',
  displayName: 'TXD HR',
  role: 'HR',
  seniorSharePercent: 0,
}
/** Not a row in `users`: the journal's actor FK refuses it, which forces a mid-transaction failure. */
const GHOST_ADMIN: SessionUser = {
  ...ADMIN,
  id: 'fa5a1e00-0000-4000-bb00-0000000000ff',
  email: 'txd-ghost@test.spec',
}
const MANAGER: SessionUser = {
  ...HR,
  id: 'fa5a1e00-0000-4000-bb00-000000000004',
  email: 'txd-manager@test.spec',
  displayName: 'TXD Manager',
  role: 'MANAGER',
}
const PERSISTED = [ADMIN, SENIOR, HR, MANAGER]
const TEST_USER_IDS = [...PERSISTED, GHOST_ADMIN].map((u) => u.id)

const invoicesSpy = {
  autoCreateForPayout: vi.fn(() => Promise.resolve()),
  autoCreateForIncome: vi.fn(() => Promise.resolve()),
  autoCreateForSeniorPayout: vi.fn(() => Promise.resolve()),
  autoCreateForSalary: vi.fn(() => Promise.resolve()),
  voidAndReissueInvoiceForAmountEdit: vi.fn(() => Promise.resolve('REISSUED')),
  reissueSalaryInvoiceIfVoided: vi.fn(() => Promise.resolve('NOT_NEEDED')),
  canRepairSalaryInvoice: vi.fn(() => Promise.resolve(true)),
}

let _pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        _pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        const db = drizzle(_pool, { schema })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool: _pool, db })
        Object.defineProperty(instance, 'onModuleInit', {
          value: () => Promise.resolve(),
          writable: false,
          enumerable: false,
          configurable: true,
        })
        Object.defineProperty(instance, 'onModuleDestroy', {
          value: () => _pool?.end() ?? Promise.resolve(),
          writable: false,
          enumerable: false,
          configurable: true,
        })
        return instance
      },
    },
  ],
  exports: [DatabaseService],
})
class TestDatabaseModule {}

@Module({
  imports: [TestDatabaseModule],
  providers: [
    {
      provide: TransactionsService,
      useFactory: (db: DatabaseService) =>
        makeTransactionsService({ db, invoicesService: invoicesSpy as never }),
      inject: [DatabaseService],
    },
  ],
})
class TxDateEditTestModule {}

const HAS_DB_URL = !!process.env['DATABASE_URL']

/** `YYYY-MM-DD` of the UTC day `n` days ago (rows are stored at 12:00 UTC, the same Kyiv day). */
function dayAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
}
function noonUtc(day: string): Date {
  return new Date(`${day}T12:00:00.000Z`)
}

const STORED_DAY = dayAgo(10)
const IN_WINDOW_DAY = dayAgo(20)
const OUT_OF_WINDOW_DAY = dayAgo(60)
const TX_HASH = `0x${'ab'.repeat(32)}`

describe.skipIf(!HAS_DB_URL)(
  'admin edit of a transaction business date (real DB) — PR #1213',
  () => {
    let svc: TransactionsService
    let dbSvc: DatabaseService

    async function cleanup() {
      const db = dbSvc.db
      const rows = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(inArray(transactions.createdBy, TEST_USER_IDS))
      const ids = rows.map((r) => r.id)
      if (ids.length > 0) {
        await db.delete(transactionAuditLog).where(inArray(transactionAuditLog.targetId, ids))
      }
      await db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
    }

    beforeAll(async () => {
      const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
      try {
        const which = await probe.query('SELECT current_database() AS db')
        if (which.rows[0]?.db === 'crm_db') {
          throw new Error('[admin-edit-tx-date] REFUSING to run against the live crm_db')
        }
      } finally {
        await probe.end()
      }

      const moduleRef = await Test.createTestingModule({
        imports: [TxDateEditTestModule],
      }).compile()
      await moduleRef.init()
      svc = moduleRef.get(TransactionsService)
      dbSvc = moduleRef.get(DatabaseService)

      await cleanup()
      await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      await dbSvc.db
        .insert(users)
        .values(
          PERSISTED.map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            role: u.role,
            googleId: `test-google-${u.id}`,
          })),
        )
        .onConflictDoNothing()
    }, 30_000)

    beforeEach(async () => {
      await cleanup()
    })

    afterAll(async () => {
      try {
        await cleanup()
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } catch {
        // non-fatal
      }
      await _pool?.end()
    }, 15_000)

    async function seedExpense(
      over: Partial<typeof transactions.$inferInsert> = {},
    ): Promise<string> {
      const [r] = await dbSvc.db
        .insert(transactions)
        .values(
          withPeriodMonth({
            type: 'EXPENSE',
            status: 'PAID',
            amount: '100.000000',
            currency: 'USD',
            txDate: noonUtc(STORED_DAY),
            createdBy: ADMIN.id,
            ...over,
          }),
        )
        .returning({ id: transactions.id })
      return r!.id
    }

    const row = (id: string) =>
      dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, id) })
    const journal = (id: string, action: string) =>
      dbSvc.db.query.transactionAuditLog.findMany({
        where: and(eq(transactionAuditLog.targetId, id), eq(transactionAuditLog.action, action)),
      })
    const allJournal = (id: string) =>
      dbSvc.db.query.transactionAuditLog.findMany({ where: eq(transactionAuditLog.targetId, id) })
    const storedDay = async (id: string) => (await row(id))!.txDate!.toISOString().slice(0, 10)

    it('non-ADMIN roles get 403 and the row and journal are untouched', async () => {
      const id = await seedExpense()
      for (const who of [SENIOR, HR]) {
        await expect(
          svc.adminUpdateTransaction(id, { txDate: IN_WINDOW_DAY }, who),
        ).rejects.toMatchObject({ status: 403 })
      }
      expect(await storedDay(id)).toBe(STORED_DAY)
      expect(await allJournal(id)).toHaveLength(0)
    })

    it('ADMIN moves the date of a PAID row inside the window: only tx_date changes, one AMOUNT_OR_RECEIVER_CHANGE row with before/after, no backdate row', async () => {
      const id = await seedExpense()
      const before = (await row(id))!

      await svc.adminUpdateTransaction(id, { txDate: IN_WINDOW_DAY }, ADMIN)

      const after = (await row(id))!
      expect(after.txDate!.toISOString().slice(0, 10)).toBe(IN_WINDOW_DAY)
      expect(after).toMatchObject({
        status: 'PAID',
        amount: before.amount,
        currency: before.currency,
        txHash: null,
        settledAmount: null,
      })
      const changes = await journal(id, 'AMOUNT_OR_RECEIVER_CHANGE')
      expect(changes).toHaveLength(1)
      expect(changes[0]!.actorId).toBe(ADMIN.id)
      expect(changes[0]!.metadata).toEqual({ txDate: { before: STORED_DAY, after: IN_WINDOW_DAY } })
      expect(await journal(id, 'TX_DATE_BACKDATED')).toHaveLength(0)
    })

    it('re-sending the stored day is not a change: nothing is journalled', async () => {
      const id = await seedExpense()
      await svc.adminUpdateTransaction(id, { txDate: STORED_DAY, notes: 'notes only' }, ADMIN)
      expect(await storedDay(id)).toBe(STORED_DAY)
      expect(await allJournal(id)).toHaveLength(0)
    })

    it('beyond 31 days without a reason is refused with the edit-screen code; nothing is written', async () => {
      const id = await seedExpense()
      await expect(
        svc.adminUpdateTransaction(id, { txDate: OUT_OF_WINDOW_DAY }, ADMIN),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FINANCE_TX_DATE_EDIT_REASON_REQUIRED' }),
      })
      expect(await storedDay(id)).toBe(STORED_DAY)
      expect(await allJournal(id)).toHaveLength(0)
    })

    it('beyond 31 days WITH a reason: tx_date moves and both journal rows are committed together', async () => {
      const id = await seedExpense()
      await svc.adminUpdateTransaction(
        id,
        { txDate: OUT_OF_WINDOW_DAY, backdateReason: 'late receipt from the vendor' },
        ADMIN,
      )
      expect(await storedDay(id)).toBe(OUT_OF_WINDOW_DAY)
      const changes = await journal(id, 'AMOUNT_OR_RECEIVER_CHANGE')
      expect(changes.map((c) => c.metadata)).toEqual([
        { txDate: { before: STORED_DAY, after: OUT_OF_WINDOW_DAY } },
      ])
      const backdated = await journal(id, 'TX_DATE_BACKDATED')
      expect(backdated).toHaveLength(1)
      expect(backdated[0]!.actorId).toBe(ADMIN.id)
      expect(backdated[0]!.metadata).toEqual({
        txDate: OUT_OF_WINDOW_DAY,
        backdateReason: 'late receipt from the vendor',
      })
    })

    it('atomicity: when a journal insert fails inside the transaction the UPDATE rolls back too', async () => {
      const id = await seedExpense()
      // GHOST_ADMIN is not in `users`: the journal's actor FK rejects the audit row
      // AFTER the UPDATE has run, so the row only stays unmoved if both share one transaction.
      await expect(
        svc.adminUpdateTransaction(id, { txDate: IN_WINDOW_DAY }, GHOST_ADMIN),
      ).rejects.toThrow()
      expect(await storedDay(id)).toBe(STORED_DAY)
      expect(await allJournal(id)).toHaveLength(0)
    })

    describe('locked rows refuse the date change with FINANCE_TX_DATE_LOCKED_ROW and write nothing', () => {
      const cases: Array<[string, Partial<typeof transactions.$inferInsert>]> = [
        ['a row with a claimed tx_hash', { txHash: TX_HASH }],
        ['a COMPANY_ACCOUNT-funded row', { fundingSource: 'COMPANY_ACCOUNT' }],
        ['a row that already has settlements', { settledAmount: '40.000000' }],
      ]
      it.each(cases)('%s', async (_name, over) => {
        const id = await seedExpense(over)
        await expect(
          svc.adminUpdateTransaction(id, { txDate: IN_WINDOW_DAY }, ADMIN),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_DATE_LOCKED_ROW' }),
        })
        expect(await storedDay(id)).toBe(STORED_DAY)
        expect(await allJournal(id)).toHaveLength(0)
      })

      it('a metadata-only edit of a locked row still succeeds (the lock is date-only)', async () => {
        const id = await seedExpense({ txHash: TX_HASH })
        await svc.adminUpdateTransaction(id, { txDate: STORED_DAY, notes: 'still editable' }, ADMIN)
        expect((await row(id))!.notes).toBe('still editable')
        expect(await storedDay(id)).toBe(STORED_DAY)
      })
    })

    describe('isDateLocked on the read DTO (UX-M-2) — the same rule the guard applies', () => {
      it.each([
        ['a claimed tx_hash', { txHash: TX_HASH }],
        ['COMPANY_ACCOUNT funding', { fundingSource: 'COMPANY_ACCOUNT' as const }],
        ['settlements', { settledAmount: '40.000000' }],
      ])(
        'a row locked by %s reads true for ADMIN, false for its SENIOR party, and the guard still refuses',
        async (_n, over) => {
          const id = await seedExpense({ receiverId: SENIOR.id, ...over })
          expect((await svc.findOne(id, ADMIN)).isDateLocked).toBe(true)
          expect((await svc.findOne(id, SENIOR)).isDateLocked).toBe(false)
          await expect(
            svc.adminUpdateTransaction(id, { txDate: IN_WINDOW_DAY }, ADMIN),
          ).rejects.toMatchObject({
            response: expect.objectContaining({ code: 'FINANCE_TX_DATE_LOCKED_ROW' }),
          })
        },
      )

      it('an unlocked row reads false for ADMIN, and the date move it promises succeeds', async () => {
        const id = await seedExpense({ receiverId: SENIOR.id })
        expect((await svc.findOne(id, ADMIN)).isDateLocked).toBe(false)
        const edited = await svc.adminUpdateTransaction(id, { txDate: IN_WINDOW_DAY }, ADMIN)
        expect(edited.isDateLocked).toBe(false)
        expect(await storedDay(id)).toBe(IN_WINDOW_DAY)
      })
    })

    it('a request that claims a tx_hash AND moves the date is refused as locked; neither lands', async () => {
      // Only a COMPANY_ACCOUNT ADMIN_INCOME row consumes a transfer, so only it can claim a
      // hash; its stored funding source trips the same code first, so this pins the combined
      // outcome (refused, neither the claim nor the date lands) rather than which guard fired.
      const id = await seedExpense({
        type: 'ADMIN_INCOME',
        receiverId: ADMIN.id,
        fundingSource: 'COMPANY_ACCOUNT',
      })
      await expect(
        svc.adminUpdateTransaction(
          id,
          { txDate: IN_WINDOW_DAY, receiptExternalUrl: `https://etherscan.io/tx/${TX_HASH}` },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FINANCE_TX_DATE_LOCKED_ROW' }),
      })
      const after = (await row(id))!
      expect(after.txHash).toBeNull()
      expect(after.receiptExternalUrl).toBeNull()
      expect(await storedDay(id)).toBe(STORED_DAY)
      expect(await allJournal(id)).toHaveLength(0)
    })

    // CD-2 of #1990: the second edit reads the row before the first commits and writes after it.
    describe('two ADMIN edits of one row at the same moment', () => {
      type Edit = Parameters<TransactionsService['adminUpdateTransaction']>[1]

      /** Both edits read the row while a rival holds it, then commit in this order. */
      async function editAtOnce(id: string, first: Edit, second: Edit): Promise<unknown> {
        const rival = await _pool!.connect()
        try {
          await rival.query('BEGIN')
          await rival.query('SELECT 1 FROM transactions WHERE id = $1 FOR UPDATE', [id])
          const firstRun = outcomeOf(svc.adminUpdateTransaction(id, first, ADMIN))
          await waitUntilBlockedBy(_pool!, rival)
          const secondRun = outcomeOf(svc.adminUpdateTransaction(id, second, ADMIN))
          await waitUntilBlockedBy(_pool!, rival, 2)
          await rival.query('ROLLBACK')
          expect(await firstRun).toBeNull()
          return await secondRun
        } finally {
          // Destroyed, not reused: a failed step must not hand an open transaction to the pool.
          rival.release(true)
        }
      }
      const changesOf = async (id: string) =>
        (await journal(id, 'AMOUNT_OR_RECEIVER_CHANGE')).map((entry) => entry.metadata)
      const backdateReason = 'the day on the bank statement'

      it('the second journals the row the first left as its `before`', async () => {
        const id = await seedExpense({
          status: 'PENDING',
          receiverLabel: 'stored',
          salaryMonth: '2026-08',
        })
        const second = await editAtOnce(
          id,
          { txDate: dayAgo(12), category: 'first', salaryMonth: '2026-09' },
          { txDate: dayAgo(14), category: 'second', salaryMonth: '2026-10' },
        )
        expect(second).toBeNull()
        const changes = await changesOf(id)
        expect(changes).toHaveLength(2)
        expect(changes).toContainEqual({
          txDate: { before: STORED_DAY, after: dayAgo(12) },
          receiverLabel: { before: 'stored', after: 'first' },
          salaryMonth: { before: '2026-08', after: '2026-09' },
        })
        expect(changes).toContainEqual({
          txDate: { before: dayAgo(12), after: dayAgo(14) },
          receiverLabel: { before: 'first', after: 'second' },
          salaryMonth: { before: '2026-09', after: '2026-10' },
        })
      })

      it('a value the second only re-sends does not undo the first', async () => {
        const id = await seedExpense({
          status: 'PENDING',
          receiverLabel: 'stored',
          salaryMonth: '2026-08',
        })
        const second = await editAtOnce(
          id,
          { category: 'first', salaryMonth: '2026-09' },
          { txDate: dayAgo(14), category: 'stored', salaryMonth: '2026-08' },
        )
        expect(second).toBeNull()
        expect(await row(id)).toMatchObject({ receiverLabel: 'first', salaryMonth: '2026-09' })
        expect(await storedDay(id)).toBe(dayAgo(14))
        expect(await changesOf(id)).toContainEqual({
          txDate: { before: STORED_DAY, after: dayAgo(14) },
        })
      })

      it('a note the second only re-sends does not undo the note of the first', async () => {
        const id = await seedExpense({ notes: 'stored' })
        const second = await editAtOnce(
          id,
          { notes: 'first' },
          { txDate: dayAgo(14), notes: 'stored' },
        )
        expect(second).toBeNull()
        expect((await row(id))!.notes).toBe('first')
        expect(await storedDay(id)).toBe(dayAgo(14))
      })

      it('a SALARY month the first moved refuses the second month edit, which writes nothing', async () => {
        const id = await seedExpense({
          type: 'SALARY',
          status: 'PENDING',
          receiverId: HR.id,
          salaryMonth: '2026-08',
        })
        const second = await editAtOnce(
          id,
          { salaryMonth: '2026-09' },
          { salaryMonth: '2026-10', notes: 'second' },
        )
        expect(second).toMatchObject({
          status: 400,
          response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
        })
        expect(await row(id)).toMatchObject({ salaryMonth: '2026-09', notes: null })
        expect(await changesOf(id)).toEqual([
          { salaryMonth: { before: '2026-08', after: '2026-09' } },
        ])
      })

      it('the values the first already stored are not journaled again by the second', async () => {
        const id = await seedExpense({
          status: 'PENDING',
          receiverLabel: 'stored',
          salaryMonth: '2026-08',
        })
        const edit = {
          txDate: OUT_OF_WINDOW_DAY,
          backdateReason,
          category: 'same',
          salaryMonth: '2026-09',
        }
        expect(await editAtOnce(id, edit, { ...edit, notes: 'second' })).toBeNull()
        expect(await row(id)).toMatchObject({
          receiverLabel: 'same',
          salaryMonth: '2026-09',
          notes: 'second',
        })
        expect(await storedDay(id)).toBe(OUT_OF_WINDOW_DAY)
        expect(await changesOf(id)).toEqual([
          {
            txDate: { before: STORED_DAY, after: OUT_OF_WINDOW_DAY },
            receiverLabel: { before: 'stored', after: 'same' },
            salaryMonth: { before: '2026-08', after: '2026-09' },
          },
        ])
        expect(await journal(id, 'TX_DATE_BACKDATED')).toHaveLength(1)
      })

      it('a PROJECT expense the first moved across the cutoff moves back with its manager share', async () => {
        const projectId = 'fa5a1e00-0000-4000-bb00-000000000010'
        await dbSvc.db.insert(projects).values({
          id: projectId,
          name: 'TXD Project',
          companyName: 'TXD Corp',
          domain: 'fintech',
          startDate: new Date('2025-01-01'),
          currency: 'USDT',
          rate: 1000,
          status: 'ACTIVE',
          paymentType: 'FOP',
          seniorId: SENIOR.id,
          managerId: MANAGER.id,
          managerSharePercentOverride: 40,
        })
        try {
          const id = await seedExpense({
            projectId,
            expenseScope: 'PROJECT',
            txDate: noonUtc('2026-11-20'),
          })
          // The second has read the row and waits to open its transaction. The project's percent
          // changes after the first commits, so the stored one tells which edit wrote it.
          const open = dbSvc.db.transaction.bind(dbSvc.db)
          let firstDone!: () => void
          const afterFirst = new Promise<void>((resolve) => (firstDone = resolve))
          const opened = vi.spyOn(dbSvc.db, 'transaction').mockImplementationOnce(async (run) => {
            await afterFirst
            return open(run)
          })
          const second = outcomeOf(
            svc.adminUpdateTransaction(id, { txDate: '2026-11-25', backdateReason }, ADMIN),
          )
          await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
          opened.mockRestore()
          await svc.adminUpdateTransaction(id, { txDate: '2026-12-05', backdateReason }, ADMIN)
          expect(await row(id)).toMatchObject({ periodMonth: '2026-12', managerSharePercent: 40 })
          await dbSvc.db
            .update(projects)
            .set({ managerSharePercentOverride: 35 })
            .where(eq(projects.id, projectId))
          firstDone()
          expect(await second).toBeNull()
          expect(await row(id)).toMatchObject({
            periodMonth: '2026-11',
            managerId: MANAGER.id,
            managerSharePercent: 35,
          })
        } finally {
          await cleanup()
          await dbSvc.db.delete(projects).where(eq(projects.id, projectId))
        }
      })

      it('the period follows the date the second writes, when the first crossed the cutoff', async () => {
        const id = await seedExpense({ txDate: noonUtc('2026-11-20') })
        const second = await editAtOnce(
          id,
          { txDate: '2026-12-05', backdateReason },
          { txDate: '2026-11-25', backdateReason },
        )
        expect(second).toBeNull()
        expect(await storedDay(id)).toBe('2026-11-25')
        expect((await row(id))!.periodMonth).toBe('2026-11')
      })

      it('an income the first moved across the cutoff refuses the second, which would move it back', async () => {
        const id = await seedExpense({
          type: 'ADMIN_INCOME',
          receiverId: ADMIN.id,
          txDate: noonUtc('2026-11-20'),
        })
        const second = await editAtOnce(
          id,
          { txDate: '2026-12-05', backdateReason },
          { txDate: '2026-11-25', backdateReason },
        )
        expect(second).toMatchObject({
          status: 400,
          response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
        })
        expect(await storedDay(id)).toBe('2026-12-05')
        expect((await row(id))!.periodMonth).toBe('2026-12')
        expect(await changesOf(id)).toHaveLength(1)
      })

      it('an IOU settled after the first moved its income does not refuse an edit that moves nothing', async () => {
        const id = await seedExpense({
          type: 'ADMIN_INCOME',
          receiverId: ADMIN.id,
          txDate: noonUtc('2026-11-20'),
        })
        const iouId = await seedExpense({
          type: 'SENIOR_PENDING_PAYOUT',
          status: 'PENDING_PAYMENT',
          receiverId: SENIOR.id,
          sourceIncomeTransactionId: id,
          txDate: noonUtc('2026-11-20'),
        })
        const [obligation] = await dbSvc.db
          .insert(pendingObligations)
          .values({
            creditorUserId: SENIOR.id,
            debtorType: 'COMPANY',
            sourceTransactionId: iouId,
            amount: '100.000000',
          })
          .returning({ id: pendingObligations.id })
        const rival = await _pool!.connect()
        try {
          await rival.query('BEGIN')
          await rival.query('SELECT 1 FROM pending_obligations WHERE id = $1 FOR UPDATE', [
            obligation!.id,
          ])
          const second = outcomeOf(
            svc.adminUpdateTransaction(
              id,
              { txDate: '2026-12-05', backdateReason, notes: 'second' },
              ADMIN,
            ),
          )
          await waitUntilBlockedBy(_pool!, rival)
          // The first edit and the settle, as the second finds them once it has the IOU locks.
          await rival.query(
            "UPDATE transactions SET tx_date = '2026-12-05T00:00:00Z', period_month = '2026-12' WHERE id = $1",
            [id],
          )
          await rival.query("UPDATE pending_obligations SET status = 'PAID' WHERE id = $1", [
            obligation!.id,
          ])
          await rival.query('COMMIT')
          expect(await second).toBeNull()
          expect(await row(id)).toMatchObject({ periodMonth: '2026-12', notes: 'second' })
          expect(await allJournal(id)).toEqual([])
        } finally {
          rival.release(true)
          await dbSvc.db
            .delete(pendingObligations)
            .where(eq(pendingObligations.sourceTransactionId, iouId))
        }
      })
    })
  },
)
