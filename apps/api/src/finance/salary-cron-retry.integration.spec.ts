import { randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAKSYM_ID, type SessionUser } from '@crm/shared'

import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  notifications,
  projectMembers,
  projects,
  salaryMonthInitializations,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import type { InvoicesService } from '../invoices/invoices.service'
import { NotificationsService } from '../notifications/notifications.service'
import { makeTelemetryErrorsStub } from '../telemetry/__test-helpers__/telemetry-errors-stub'
import { hasDatabaseUrl } from '../test/require-real-db'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { SalaryCronService } from './salary-cron.service'
import { SalaryService } from './salary.service'
import { TransactionLifecycleService } from './transaction-lifecycle.service'
import type { TransactionsService } from './transactions.service'

/**
 * The monthly salary cron retries itself on the 1st (real PostgreSQL, scratch only).
 *
 * Every test calls the real `SalaryCronService` handlers with the clock on 2098-04-01, so the
 * cron targets MONTH. The far-future months are this spec's own: the cron is company-wide and
 * the cleanup removes every salary of those months.
 */
const CRON_DAY = new Date(2098, 3, 1)
const MONTH = '2098-03'
const MOVE_MONTH = '2098-02'
const ADMIN_KEY = `SALARY_ACCRUAL_FAILED:${MONTH}`
const HR_ID = 'fc610000-0000-4000-aa00-000000000001'
const HR_2_ID = 'fc610000-0000-4000-aa00-000000000002'
const JUNIOR_ID = 'fc610000-0000-4000-aa00-000000000003'
const JUNIOR_NO_SALARY_ID = 'fc610000-0000-4000-aa00-000000000004'
const PROJECT_ID = 'fc610000-0000-4000-aa00-000000000005'
/** Its account is created on the cron day, after MONTH ended. */
const HR_LATE_ID = 'fc610000-0000-4000-aa00-000000000006'
const USER_IDS = [HR_ID, HR_2_ID, JUNIOR_ID, JUNIOR_NO_SALARY_ID, HR_LATE_ID]
const RECEIVER_IDS = [HR_ID, HR_2_ID, JUNIOR_ID]
const ADMIN_ACTOR: SessionUser = {
  id: MAKSYM_ID,
  email: 'cron-retry-admin@test.spec',
  displayName: 'Cron Retry Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  locale: 'uk',
  legalFullName: null,
}

describe.skipIf(!hasDatabaseUrl())('salary cron: retry on the 1st (real DB)', () => {
  let pool: Pool
  let db: DatabaseService['db']
  let svc: TransactionsService
  let salaryService: SalaryService
  let cron: SalaryCronService
  let errorSpy: ReturnType<typeof vi.spyOn>
  let realNotifications: NotificationsService
  /** The real service behind a spy, so that a test can make one delivery fail. */
  const notificationCreate = vi.fn((input: Parameters<NotificationsService['create']>[0]) =>
    realNotifications.create(input),
  )

  async function dropFault(): Promise<void> {
    await db.execute(sql`DROP TRIGGER IF EXISTS trg_salary_retry_fault ON transactions`)
    await db.execute(sql`DROP FUNCTION IF EXISTS salary_retry_fault_fn()`)
    await db.execute(sql`DROP SEQUENCE IF EXISTS salary_retry_fault_seq`)
  }

  /** Makes the first `times` salary inserts of HR_ID fail. A sequence survives the rollback. */
  async function failInsertsOfHr(times: number): Promise<void> {
    await db.execute(sql`CREATE SEQUENCE salary_retry_fault_seq`)
    await db.execute(
      sql.raw(`
        CREATE FUNCTION salary_retry_fault_fn() RETURNS trigger AS $fn$
        BEGIN
          IF NEW.receiver_id = '${HR_ID}' AND nextval('salary_retry_fault_seq') <= ${times} THEN
            RAISE EXCEPTION 'injected salary insert failure';
          END IF;
          RETURN NEW;
        END
        $fn$ LANGUAGE plpgsql`),
    )
    await db.execute(sql`
      CREATE TRIGGER trg_salary_retry_fault BEFORE INSERT ON transactions
        FOR EACH ROW EXECUTE FUNCTION salary_retry_fault_fn()`)
  }

  async function cleanup(): Promise<void> {
    const months = [MONTH, MOVE_MONTH]
    await db
      .delete(transactionAuditLog)
      .where(
        inArray(
          transactionAuditLog.targetId,
          db
            .select({ id: transactions.id })
            .from(transactions)
            .where(inArray(transactions.salaryMonth, months)),
        ),
      )
    await db
      .delete(salaryMonthInitializations)
      .where(inArray(salaryMonthInitializations.salaryMonth, months))
    await db.delete(transactions).where(inArray(transactions.salaryMonth, months))
    await db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
    await db.delete(notifications).where(eq(notifications.dedupeKey, ADMIN_KEY))
  }

  const notified = (userId: string) =>
    db.$count(
      notifications,
      and(eq(notifications.userId, userId), eq(notifications.type, 'TRANSACTION_ADDED')),
    )

  function salaries(receiverId: string, month = MONTH) {
    return db
      .select({ id: transactions.id, origin: transactions.salaryOrigin })
      .from(transactions)
      .where(
        and(
          eq(transactions.type, 'SALARY'),
          eq(transactions.receiverId, receiverId),
          eq(transactions.salaryMonth, month),
        ),
      )
  }

  async function markers(receiverId: string): Promise<number> {
    return db.$count(
      salaryMonthInitializations,
      and(
        eq(salaryMonthInitializations.receiverId, receiverId),
        eq(salaryMonthInitializations.salaryMonth, MONTH),
      ),
    )
  }

  /** `created_at` is the database clock: put the cron's rows on the cron day. */
  async function stampCreatedOnCronDay(): Promise<void> {
    await db
      .update(transactions)
      .set({ createdAt: new Date(2098, 3, 1, 0, 0, 5) })
      .where(eq(transactions.salaryMonth, MONTH))
  }

  async function moveHrSalary(): Promise<void> {
    const [row] = await salaries(HR_ID)
    await svc.adminUpdateTransaction(row!.id, { salaryMonth: MOVE_MONTH }, ADMIN_ACTOR)
  }

  const errorText = () => errorSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('\n')
  const lastAttemptErrors = () =>
    errorText()
      .split('\n')
      .filter((line) => line.includes('after the last attempt'))

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 10 })
    db = drizzle(pool, { schema }) as unknown as DatabaseService['db']
    const dbService = { db, pool } as unknown as DatabaseService
    salaryService = new SalaryService(dbService)
    realNotifications = new NotificationsService(dbService, makeTelemetryErrorsStub())
    const invoicesService = {
      autoCreateForSalary: () => Promise.resolve(),
    } as unknown as InvoicesService
    const lifecycleService = new TransactionLifecycleService(
      { create: notificationCreate } as unknown as NotificationsService,
      dbService,
      invoicesService,
    )
    svc = makeTransactionsService({
      db: dbService,
      salaryService,
      invoicesService,
      lifecycleService,
    })
    cron = new SalaryCronService(svc, salaryService, lifecycleService)

    await dropFault()
    await cleanup()
    await db.delete(projects).where(eq(projects.id, PROJECT_ID))
    await db.delete(users).where(inArray(users.id, USER_IDS))
    await db
      .insert(users)
      .values({
        id: MAKSYM_ID,
        email: ADMIN_ACTOR.email,
        displayName: ADMIN_ACTOR.displayName,
        role: 'ADMIN',
        googleId: `test-google-${MAKSYM_ID}`,
      })
      .onConflictDoUpdate({ target: users.id, set: { role: 'ADMIN', archivedAt: null } })
    const person = (id: string, role: 'HR' | 'JUNIOR', monthlySalary: string | null) => ({
      id,
      role,
      monthlySalary,
      email: `${id}@test.spec`,
      displayName: `Cron Retry ${role}`,
      googleId: `test-google-${id}`,
    })
    await db
      .insert(users)
      .values([
        person(HR_ID, 'HR', '1500'),
        person(HR_2_ID, 'HR', '1600'),
        person(JUNIOR_ID, 'JUNIOR', '900'),
        person(JUNIOR_NO_SALARY_ID, 'JUNIOR', null),
      ])
    await db.insert(users).values({ ...person(HR_LATE_ID, 'HR', '1700'), createdAt: CRON_DAY })
    await db.insert(projects).values({
      id: PROJECT_ID,
      name: 'Cron Retry Project',
      companyName: 'Cron Retry Co',
      domain: 'AI',
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      seniorId: MAKSYM_ID,
      rate: 50,
      status: 'ACTIVE',
    })
    await db
      .insert(projectMembers)
      .values([JUNIOR_ID, JUNIOR_NO_SALARY_ID].map((userId) => ({ projectId: PROJECT_ID, userId })))
  }, 60_000)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: CRON_DAY })
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    notificationCreate.mockClear()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await dropFault()
    await cleanup()
  })

  afterAll(async () => {
    await db.delete(projects).where(eq(projects.id, PROJECT_ID))
    await db.delete(users).where(inArray(users.id, USER_IDS))
    await pool.end()
  })

  it('an insert that fails once is created by the next tick, one salary and one notification each', async () => {
    await failInsertsOfHr(1)

    await cron.handleMonthlySalaries()
    expect(await salaries(HR_ID)).toHaveLength(0)
    expect(await salaries(HR_2_ID)).toHaveLength(1)
    expect(await salaries(JUNIOR_ID)).toHaveLength(1)

    await cron.handleMonthlySalaries()
    await cron.handleLastAttempt()

    for (const id of RECEIVER_IDS) {
      expect(await salaries(id)).toHaveLength(1)
      expect(await markers(id)).toBe(1)
      expect(notificationCreate.mock.calls.filter(([input]) => input.userId === id)).toHaveLength(1)
    }
    expect(lastAttemptErrors()).toEqual([])
  }, 60_000)

  it('a notification lost after its salary was created is written later, once', async () => {
    notificationCreate.mockRejectedValueOnce(new Error('connection terminated'))

    await cron.handleMonthlySalaries()
    const counts = async () => Promise.all(RECEIVER_IDS.map(notified))
    // The sweep at the end of the same tick already repeats it.
    expect(await counts()).toEqual([1, 1, 1])
    for (const id of RECEIVER_IDS) expect(await salaries(id)).toHaveLength(1)

    await db.delete(notifications).where(eq(notifications.userId, HR_ID))
    await cron.handleMonthlySalaries()
    await cron.handleLastAttempt()
    expect(await counts()).toEqual([1, 1, 1])
    for (const id of RECEIVER_IDS) expect(await salaries(id)).toHaveLength(1)
  }, 60_000)

  it('an account created after the month gets no salary for it and is not reported as failed', async () => {
    await cron.handleMonthlySalaries()
    await cron.handleLastAttempt()

    expect(await salaries(HR_LATE_ID)).toHaveLength(0)
    expect(await salaries(HR_ID)).toHaveLength(1)
    expect(lastAttemptErrors()).toEqual([])
    expect(await db.$count(notifications, eq(notifications.dedupeKey, ADMIN_KEY))).toBe(0)
  }, 60_000)

  it('a salary changed or a person archived after the list was read counts as it is now', async () => {
    const listHr = salaryService.resolveHrAccountantSalaryReceivers.bind(salaryService)
    const listJuniors = salaryService.resolveJuniorSalaryPopulation.bind(salaryService)
    const set = (id: string, change: Partial<typeof users.$inferInsert>) =>
      db.update(users).set(change).where(eq(users.id, id))
    vi.spyOn(salaryService, 'resolveHrAccountantSalaryReceivers').mockImplementation(
      async (month, one) => {
        const list = await listHr(month, one)
        if (!one) {
          await set(HR_ID, { monthlySalary: '1550' })
          await set(HR_2_ID, { archivedAt: new Date() })
        }
        return list
      },
    )
    vi.spyOn(salaryService, 'resolveJuniorSalaryPopulation').mockImplementation(
      async (month, one) => {
        const list = await listJuniors(month, one)
        if (!one) await set(JUNIOR_ID, { monthlySalary: '950' })
        return list
      },
    )
    try {
      await svc.createMonthlySalaries(MONTH)

      const booked = await db
        .select({ receiverId: transactions.receiverId, amount: transactions.amount })
        .from(transactions)
        .where(
          and(eq(transactions.salaryMonth, MONTH), inArray(transactions.receiverId, RECEIVER_IDS)),
        )
      const amounts = Object.fromEntries(booked.map((r) => [r.receiverId, Number(r.amount)]))
      expect(amounts).toEqual({ [HR_ID]: 1550, [JUNIOR_ID]: 950 })
      // The month of the archived person stays open: nobody holds its marker.
      expect(await markers(HR_2_ID)).toBe(0)
    } finally {
      await set(HR_ID, { monthlySalary: '1500' })
      await set(HR_2_ID, { archivedAt: null })
      await set(JUNIOR_ID, { monthlySalary: '900' })
    }
  }, 60_000)

  it('a first run that fails as a whole is recovered by the next tick', async () => {
    vi.spyOn(salaryService, 'resolveHrAccountantSalaryReceivers').mockRejectedValueOnce(
      new Error('connection terminated'),
    )

    await cron.handleMonthlySalaries()
    for (const id of RECEIVER_IDS) expect(await salaries(id)).toHaveLength(0)

    await cron.handleMonthlySalaries()
    for (const id of RECEIVER_IDS) expect(await salaries(id)).toHaveLength(1)
  }, 60_000)

  it('a salary an ADMIN moved to another month is not created again by a later tick', async () => {
    await cron.handleMonthlySalaries()
    await stampCreatedOnCronDay()
    await moveHrSalary()
    notificationCreate.mockClear()

    await cron.handleMonthlySalaries()
    await cron.handleLastAttempt()

    expect(await salaries(HR_ID)).toHaveLength(0)
    expect(await salaries(HR_ID, MOVE_MONTH)).toHaveLength(1)
    expect(await salaries(HR_2_ID)).toHaveLength(1)
    expect(notificationCreate).not.toHaveBeenCalled()
    expect(lastAttemptErrors()).toEqual([])

    // The month stays open: only a deliberate ADMIN backfill fills it.
    expect(await markers(HR_ID)).toBe(0)
    await svc.backfillSalaryMonth(ADMIN_ACTOR, MONTH)
    expect(await salaries(HR_ID)).toHaveLength(1)
  }, 60_000)

  it('the same holds when the target month already had a salary (the moved row is ADJUSTED)', async () => {
    await svc.createMonthlySalaries(MOVE_MONTH)
    await cron.handleMonthlySalaries()
    await stampCreatedOnCronDay()
    await moveHrSalary()

    await cron.handleMonthlySalaries()

    expect(await salaries(HR_ID)).toHaveLength(0)
    expect((await salaries(HR_ID, MOVE_MONTH)).map((r) => r.origin).sort()).toEqual([
      'ADJUSTED',
      'CRON',
    ])
  }, 60_000)

  it('a tick waits for an edit that is still moving the salary, then creates nothing', async () => {
    await cron.handleMonthlySalaries()
    await stampCreatedOnCronDay()
    const [row] = await salaries(HR_ID)

    // The three writes of the edit, held open: the marker is deleted but not committed yet.
    let commit!: () => void
    const held = new Promise<void>((resolve) => (commit = resolve))
    let deleted!: () => void
    const markerDeleted = new Promise<void>((resolve) => (deleted = resolve))
    const edit = db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({ salaryMonth: MOVE_MONTH })
        .where(eq(transactions.id, row!.id))
      await tx
        .delete(salaryMonthInitializations)
        .where(
          and(
            eq(salaryMonthInitializations.receiverId, HR_ID),
            eq(salaryMonthInitializations.salaryMonth, MONTH),
          ),
        )
      await tx.insert(transactionAuditLog).values({
        actorId: MAKSYM_ID,
        targetId: row!.id,
        action: 'AMOUNT_OR_RECEIVER_CHANGE',
        metadata: { salaryMonth: { before: MONTH, after: MOVE_MONTH } },
      })
      deleted()
      await held
    })
    await markerDeleted

    const tick = cron.handleMonthlySalaries()
    await vi.waitFor(async () => {
      const waiting = await pool.query(
        `SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE 'insert into "salary_month_initializations"%'`,
      )
      expect(waiting.rowCount).toBe(1)
    }, 10_000)
    commit()
    await Promise.all([edit, tick])

    expect(await salaries(HR_ID)).toHaveLength(0)
  }, 60_000)

  it('a MANUAL part moved away still lets a later tick create the automatic salary', async () => {
    const manual = await svc.createSalary(
      {
        receiverId: HR_ID,
        amount: 111,
        currency: 'USD',
        salaryMonth: MONTH,
        idempotencyKey: randomUUID(),
      },
      ADMIN_ACTOR,
    )
    await cron.handleMonthlySalaries()
    expect((await salaries(HR_ID)).map((r) => r.id)).toEqual([manual.id])
    await stampCreatedOnCronDay()
    await moveHrSalary()

    await cron.handleMonthlySalaries()

    expect((await salaries(HR_ID)).map((r) => r.origin)).toEqual(['CRON'])
  }, 60_000)

  it('a receiver who still fails is logged once after the last attempt, ids only', async () => {
    await failInsertsOfHr(1000)

    for (let tick = 0; tick < 3; tick++) await cron.handleMonthlySalaries()
    expect(lastAttemptErrors()).toEqual([])
    await cron.handleLastAttempt()

    expect(await salaries(HR_ID)).toHaveLength(0)
    const lines = lastAttemptErrors()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(HR_ID)
    expect(lines[0]).not.toContain(HR_2_ID)
    // A retry never fixes a junior without an amount: the gap report lists them.
    expect(lines[0]).not.toContain(JUNIOR_NO_SALARY_ID)
    expect(errorText()).not.toContain('@test.spec')

    // The ADMIN is told once, even when the last attempt runs again.
    await cron.handleLastAttempt()
    const told = await db
      .select({ type: notifications.type, data: notifications.data, link: notifications.link })
      .from(notifications)
      .where(and(eq(notifications.userId, MAKSYM_ID), eq(notifications.dedupeKey, ADMIN_KEY)))
    expect(told).toEqual([
      { type: 'SALARY_ACCRUAL_FAILED', data: { month: MONTH, count: 1 }, link: '/finance' },
    ])
  }, 60_000)
})
