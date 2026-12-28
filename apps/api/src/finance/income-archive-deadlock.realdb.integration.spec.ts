/**
 * An income declared for a project against a person archive, on real Postgres. Both take the locks in
 * one order: the `users` rows first, then the project. So an income waits for an archive before it
 * holds anything the archive needs, and what the caller was allowed before the transaction is checked
 * again on the locked rows:
 *
 *  - the archive rolls back: the income is booked once, in one transaction;
 *  - the archive commits: an income of the archived person is refused and nothing is written;
 *  - the project leaves ACTIVE meanwhile: the income is refused and nothing is written;
 *  - the project is archived meanwhile: a senior's and a drop's income is refused, an ADMIN's is booked;
 *  - the payment type changes meanwhile, or an ADMIN's own project gets a drop or another senior: his
 *    income is refused and nothing is written;
 *  - the project gets another senior or drop meanwhile: his own income is refused, and a USDT income
 *    books the shares and the debts of the new person.
 *
 * The share percentages are read after those locks: the income books the ones committed while it waited,
 * and reads them again on the attempt after a deadlock.
 *
 * No archive takes the two rows the other way round, so the deadlock cases use a rival that does: they
 * prove the retry on a real 40P01, whatever order the database checks the foreign keys of an insert in.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())`; a set-but-unusable DATABASE_URL fails
 * `beforeAll` loudly.
 */
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import type { PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import {
  consumedTxHashes,
  jobDirtyWork,
  pendingObligations,
  projectAuditLog,
  projects,
  transactions,
  userAuditLog,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { AuditLogService } from '../users/audit-log.service'
import { UserArchiveService } from '../users/user-archive.service'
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
const MANAGER = { ...person(4, 'MANAGER'), seniorSharePercent: 26 }
/** Who replaces the senior or the drop of a project: 33% as a senior, 12% as a drop. */
const NEXT_SENIOR = { ...person(5, 'SENIOR'), seniorSharePercent: 33 }
const NEXT_DROP = person(6, 'DROP')
const PEOPLE = [ADMIN, SENIOR, DROP, MANAGER, NEXT_SENIOR, NEXT_DROP]
const USER_IDS = PEOPLE.map((p) => p.id)

const P_USDT = id(11)
const P_FOP = id(12)
const P_ADMIN = id(13)
const P_MANAGER = id(14)
const P_MANAGED = id(15)
const P_OWNED = id(16)
const PROJECTS = [
  { id: P_USDT, paymentType: 'USDT', seniorId: SENIOR.id, dropId: DROP.id },
  { id: P_FOP, paymentType: 'FOP', seniorId: SENIOR.id, dropId: DROP.id },
  { id: P_ADMIN, paymentType: 'FOP', seniorId: ADMIN.id, managerId: MANAGER.id },
  { id: P_MANAGER, paymentType: 'FOP', seniorId: MANAGER.id, managerId: MANAGER.id },
  { id: P_MANAGED, paymentType: 'USDT', seniorId: SENIOR.id, managerId: MANAGER.id },
  {
    id: P_OWNED,
    paymentType: 'FOP',
    seniorId: MANAGER.id,
    managerId: MANAGER.id,
    dropId: DROP.id,
  },
] as const
const PROJECT_IDS = PROJECTS.map((p) => p.id)

/** Each income route, and a person whose archive it has to wait for. */
const INCOMES = [
  ['createSeniorIncome', 'SENIOR_INCOME', P_FOP, SENIOR, SENIOR],
  ['createDropIncome', 'DROP_INCOME', P_FOP, DROP, DROP],
  ['createAdminIncome', 'ADMIN_INCOME', P_ADMIN, ADMIN, MANAGER],
  ['declareUsdtProjectIncome', 'ADMIN_INCOME', P_USDT, ADMIN, SENIOR],
  ['declareUsdtProjectIncome', 'ADMIN_INCOME', P_USDT, ADMIN, DROP],
] as const
type Route = (typeof INCOMES)[number][0]

/** Each route that books the shares of the senior and the drop, and a person whose percent changes. */
const SHARED_INCOMES = [
  ['createSeniorIncome', 'SENIOR_INCOME', P_FOP, SENIOR, SENIOR],
  ['createDropIncome', 'DROP_INCOME', P_FOP, DROP, DROP],
  ['declareUsdtProjectIncome', 'ADMIN_INCOME', P_USDT, ADMIN, SENIOR],
  ['declareUsdtProjectIncome', 'ADMIN_INCOME', P_USDT, ADMIN, DROP],
] as const

describe.skipIf(!hasDatabaseUrl())('project income against a person archive (real DB)', () => {
  let pool: Pool
  let dbSvc: DatabaseService
  let svc: ReturnType<typeof makeTransactionsService>
  let restoreSoleAdmin: (() => Promise<void>) | undefined

  const databaseService = (client: Pool | PoolClient) =>
    Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, {
      pool,
      db: drizzle(client, { schema }),
    })

  async function clearProjects() {
    const { db } = dbSvc
    const mine = db
      .select({ id: transactions.id })
      .from(transactions)
      .where(inArray(transactions.projectId, PROJECT_IDS))
    await db.delete(consumedTxHashes).where(inArray(consumedTxHashes.referenceId, mine))
    await db.delete(pendingObligations).where(inArray(pendingObligations.creditorUserId, USER_IDS))
    await db.delete(transactions).where(inArray(transactions.projectId, PROJECT_IDS))
    await db.delete(projectAuditLog).where(inArray(projectAuditLog.targetId, PROJECT_IDS))
    await db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
  }

  async function clean() {
    const { db } = dbSvc
    await clearProjects()
    await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, USER_IDS))
    await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, USER_IDS))
    await db.delete(users).where(inArray(users.id, USER_IDS))
  }

  const declare = (
    route: Route,
    projectId: string,
    caller: SessionUser,
    hash = `0x${randomUUID().replaceAll('-', '').padEnd(64, 'a')}`,
    namedReceiverId?: string,
    idempotencyKey: string = randomUUID(),
  ): Promise<unknown> => {
    const common = { idempotencyKey, projectId, amount: 1000 }
    return route === 'declareUsdtProjectIncome'
      ? svc.declareUsdtProjectIncome(
          {
            ...common,
            receiverId: namedReceiverId ?? caller.id,
            receiptExternalUrl: `https://etherscan.io/tx/${hash}`,
          },
          caller,
        )
      : svc[route](
          {
            ...common,
            ...(namedReceiverId && { receiverId: namedReceiverId }),
            currency: 'EUR',
            receiptExternalUrl: `https://example.com/receipt/${hash}`,
          },
          caller,
        )
  }

  const rowsOn = (projectId: string) =>
    dbSvc.db
      .select({ id: transactions.id, type: transactions.type, receiverId: transactions.receiverId })
      .from(transactions)
      .where(eq(transactions.projectId, projectId))

  const obligations = () =>
    dbSvc.db
      .select({ creditor: pendingObligations.creditorUserId })
      .from(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, USER_IDS))

  const claimsOf = (hash: string) =>
    dbSvc.db
      .select({ referenceId: consumedTxHashes.referenceId })
      .from(consumedTxHashes)
      .where(eq(consumedTxHashes.txHash, hash))

  async function expectBookedOnce(type: string, projectId: string, receiverId: string) {
    const booked = (await rowsOn(projectId)).filter((r) => r.type === type)
    expect(booked.map((r) => r.receiverId)).toEqual([receiverId])
  }

  async function expectNothingWritten(projectId: string, hash: string) {
    expect(await rowsOn(projectId)).toEqual([])
    expect(await obligations()).toEqual([])
    expect(await claimsOf(hash)).toEqual([])
  }

  /** New defaults for one person: 33% as a senior, 12% as a drop (26% and 5% before). */
  const changePercents = (client: PoolClient, target: SessionUser) =>
    client.query(
      'UPDATE users SET senior_share_percent = 33, drop_share_percent = 12 WHERE id = $1',
      [target.id],
    )

  async function expectShares(
    type: string,
    projectId: string,
    shares: { senior: number; drop: number; source: 'USER_DEFAULT' | 'PROJECT' },
  ) {
    const rows = await dbSvc.db
      .select()
      .from(transactions)
      .where(eq(transactions.projectId, projectId))
    expect(rows.filter((row) => row.type === type)).toMatchObject([
      {
        seniorSharePercent: shares.senior,
        seniorSharePercentSource: shares.source,
        dropSharePercent: shares.drop,
        dropSharePercentSource: shares.source,
      },
    ])
    if (type !== 'ADMIN_INCOME') return
    // The amounts owed out of the 1000 follow the same percentages.
    const owed = rows
      .filter((row) => row.type !== type)
      .map((row) => [row.type, Number(row.amount)])
    expect(owed.sort()).toEqual([
      ['DROP_PENDING_PAYOUT', shares.drop * 10],
      ['SENIOR_PENDING_PAYOUT', shares.senior * 10],
    ])
  }

  /** The real archive of `target`, held open after its last statement until the income waits for it. */
  async function whileArchiving(target: SessionUser, income: () => Promise<unknown>) {
    const client = await pool.connect()
    const db = databaseService(client)
    const audit = new AuditLogService(db)
    let written!: () => void
    let commit!: () => void
    const allWritten = new Promise<void>((resolve) => (written = resolve))
    const mayCommit = new Promise<void>((resolve) => (commit = resolve))
    const archive = new UserArchiveService(
      db,
      new TeamAuditLogService(db),
      new ProjectAuditLogService(db),
      {
        record: async (...args: Parameters<AuditLogService['record']>) => {
          await audit.record(...args)
          written()
          await mayCommit
        },
      } as never,
      {} as never, // TeamsService: only a drop with a team of his own needs it
      { cancelShareProposalsInTx: async () => undefined } as never, // no proposals in these fixtures
    )
    const archiving = archive.archive(target.id, ADMIN.id, ADMIN)
    try {
      await Promise.race([allWritten, archiving])
      const running = outcomeOf(income())
      await waitUntilBlockedBy(pool, client)
      commit()
      await archiving
      return await running
    } finally {
      commit()
      await outcomeOf(archiving)
      client.release(true)
    }
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'transactions', column: 'source_income_transaction_id' }])
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    dbSvc = databaseService(pool)
    svc = makeTransactionsService({ db: dbSvc })
    await clean()
    await dbSvc.db.insert(users).values(
      PEOPLE.map((u) => ({
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        role: u.role,
        seniorSharePercent: u.seniorSharePercent,
        dropSharePercent: u === NEXT_DROP ? 12 : 5,
        managerSharePercent: 15,
      })),
    )
    restoreSoleAdmin = await isolateSoleAdmin(dbSvc.db, ADMIN.id)
  })

  beforeEach(async () => {
    await clearProjects()
    await dbSvc.db.update(users).set({ archivedAt: null }).where(inArray(users.id, USER_IDS))
    await dbSvc.db
      .update(users)
      .set({ seniorSharePercent: 26, dropSharePercent: 5 })
      .where(inArray(users.id, [SENIOR.id, DROP.id]))
    await dbSvc.db.insert(projects).values(
      PROJECTS.map((p) => ({
        ...p,
        name: `Income Archive ${p.id.slice(-2)}`,
        companyName: 'Income Archive Corp',
        domain: 'fintech',
        startDate: new Date('2025-01-01'),
        currency: 'USDT' as const,
        rate: 1000,
        status: 'ACTIVE' as const,
      })),
    )
  })

  afterAll(async () => {
    await restoreSoleAdmin?.()
    if (dbSvc) await clean()
    await pool?.end()
  })

  it.for(INCOMES)(
    '%s waits for an archive that rolls back → it is booked once (%s, %s)',
    { timeout: 30_000 },
    async ([route, type, projectId, caller, archived]) => {
      const transactionSpy = vi.spyOn(dbSvc.db, 'transaction')
      const archive = await pool.connect()
      try {
        await archive.query('BEGIN')
        await archive.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [archived.id])
        const running = outcomeOf(declare(route, projectId, caller))
        await waitUntilBlockedBy(pool, archive)
        // Granted at once: the waiting income holds no project. NOWAIT fails if it does.
        await archive.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE NOWAIT', [projectId])
        await archive.query('ROLLBACK')
        expect(await running).toBeNull()
        expect(transactionSpy).toHaveBeenCalledTimes(1)
      } finally {
        archive.release(true)
        transactionSpy.mockRestore()
      }
      await expectBookedOnce(type, projectId, caller.id)
    },
  )

  it.for([
    ['createSeniorIncome', P_FOP, SENIOR, 'FINANCE_INCOME_RECEIVER_ARCHIVED'],
    ['createDropIncome', P_FOP, DROP, 'FINANCE_INCOME_RECEIVER_ARCHIVED'],
    ['createAdminIncome', P_MANAGER, MANAGER, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'],
    ['declareUsdtProjectIncome', P_MANAGED, MANAGER, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'],
  ] as const)(
    '%s waits for an archive of the caller that commits → 403, nothing is written',
    { timeout: 30_000 },
    async ([route, projectId, caller, code]) => {
      const hash = `0x${randomUUID().replaceAll('-', '').padEnd(64, 'b')}`
      const refusal = await whileArchiving(caller, () => declare(route, projectId, caller, hash))
      expect(refusal).toMatchObject({ status: 403, response: { code } })
      await expectNothingWritten(projectId, hash)
    },
  )

  it.for([
    ['createSeniorIncome', P_FOP, SENIOR],
    ['createDropIncome', P_FOP, DROP],
    ['createAdminIncome', P_ADMIN, ADMIN],
    ['declareUsdtProjectIncome', P_USDT, ADMIN],
  ] as const)(
    '%s waits for a project that leaves ACTIVE → 400 PROJECT_NOT_ACTIVE, nothing is written',
    { timeout: 30_000 },
    async ([route, projectId, caller]) => {
      const hash = `0x${randomUUID().replaceAll('-', '').padEnd(64, 'c')}`
      const rival = await pool.connect()
      try {
        await rival.query('BEGIN')
        await rival.query(`UPDATE projects SET status = 'REJECTED' WHERE id = $1`, [projectId])
        const running = outcomeOf(declare(route, projectId, caller, hash))
        await waitUntilBlockedBy(pool, rival)
        await rival.query('COMMIT')
        expect(await running).toMatchObject({
          status: 400,
          response: { code: 'PROJECT_NOT_ACTIVE' },
        })
      } finally {
        rival.release(true)
      }
      await expectNothingWritten(projectId, hash)
    },
  )

  /**
   * `income` runs while a rival holds an uncommitted change of the project; the rival commits once the
   * income waits: for the project itself, or first for the declaring person's row.
   */
  async function whileProjectChanges(
    projectId: string,
    set: string,
    values: unknown[],
    income: () => Promise<unknown>,
    waitsFirstFor?: SessionUser,
  ) {
    const rival = await pool.connect()
    try {
      await rival.query('BEGIN')
      if (waitsFirstFor) {
        await rival.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [waitsFirstFor.id])
      }
      await rival.query(`UPDATE projects SET ${set} WHERE id = $1`, [projectId, ...values])
      const running = outcomeOf(income())
      await waitUntilBlockedBy(pool, rival)
      await rival.query('COMMIT')
      return await running
    } finally {
      rival.release(true)
    }
  }

  it.for([
    ['createSeniorIncome', P_FOP, SENIOR],
    ['createDropIncome', P_FOP, DROP],
  ] as const)(
    '%s waits for an archive of the project → 400 PROJECT_NOT_ACTIVE, nothing is written',
    { timeout: 30_000 },
    async ([route, projectId, caller]) => {
      const refusal = await whileProjectChanges(projectId, 'archived_at = now()', [], () =>
        declare(route, projectId, caller),
      )
      expect(refusal).toMatchObject({ status: 400, response: { code: 'PROJECT_NOT_ACTIVE' } })
      expect(await rowsOn(projectId)).toEqual([])
    },
  )

  it.for([
    ['createAdminIncome', P_ADMIN],
    ['declareUsdtProjectIncome', P_USDT],
  ] as const)(
    '%s of an ADMIN waits for an archive of the project → it is booked once',
    { timeout: 30_000 },
    async ([route, projectId]) => {
      const outcome = await whileProjectChanges(projectId, 'archived_at = now()', [], () =>
        declare(route, projectId, ADMIN),
      )
      expect(outcome).toBeNull()
      await expectBookedOnce('ADMIN_INCOME', projectId, ADMIN.id)
    },
  )

  // Without a named receiver: `createAdminIncome` as sent, `declareUsdtProjectIncome` of a MANAGER to himself.
  it.for([
    ['createAdminIncome', P_ADMIN, ADMIN, undefined, 'USDT'],
    ['createAdminIncome', P_ADMIN, ADMIN, ADMIN.id, 'USDT'],
    ['declareUsdtProjectIncome', P_MANAGED, MANAGER, undefined, 'FOP'],
    ['declareUsdtProjectIncome', P_USDT, ADMIN, ADMIN.id, 'FOP'],
  ] as const)(
    '%s waits for a change of the payment type → 400, nothing is written (%#)',
    { timeout: 30_000 },
    async ([route, projectId, caller, namedReceiverId, paymentType]) => {
      const hash = `0x${randomUUID().replaceAll('-', '').padEnd(64, 'e')}`
      const refusal = await whileProjectChanges(projectId, 'payment_type = $2', [paymentType], () =>
        declare(route, projectId, caller, hash, namedReceiverId),
      )
      const code =
        route === 'createAdminIncome'
          ? 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE'
          : 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH'
      expect(refusal).toMatchObject({ status: 400, response: { code } })
      await expectNothingWritten(projectId, hash)
    },
  )

  it.for([
    ['createSeniorIncome', 'SENIOR_INCOME', P_FOP, SENIOR, 'archived_at = now()'],
    ['createDropIncome', 'DROP_INCOME', P_FOP, DROP, 'archived_at = now()'],
    ['createAdminIncome', 'ADMIN_INCOME', P_ADMIN, ADMIN, `payment_type = 'USDT'`],
    ['declareUsdtProjectIncome', 'ADMIN_INCOME', P_USDT, ADMIN, `payment_type = 'FOP'`],
  ] as const)(
    '%s: a duplicate refused behind the lock answers with the income the first submit committed',
    { timeout: 30_000 },
    async ([route, type, projectId, caller, set]) => {
      const hash = `0x${randomUUID().replaceAll('-', '').padEnd(64, 'f')}`
      const key = randomUUID()
      // The first submit's income. It gets the key only while the duplicate waits, as if it had
      // committed then; without its claim, which would stop the duplicate before the lock.
      await declare(route, projectId, caller, hash)
      const first = (await rowsOn(projectId)).find((r) => r.type === type)!
      await dbSvc.db.delete(consumedTxHashes).where(eq(consumedTxHashes.referenceId, first.id))
      const rival = await pool.connect()
      try {
        await rival.query('BEGIN')
        await rival.query(`UPDATE projects SET ${set} WHERE id = $1`, [projectId])
        const duplicate = declare(route, projectId, caller, hash, undefined, key)
        const refusal = outcomeOf(duplicate)
        await waitUntilBlockedBy(pool, rival)
        await dbSvc.db
          .update(transactions)
          .set({ idempotencyKey: key })
          .where(eq(transactions.id, first.id))
        await rival.query('COMMIT')
        expect(await refusal).toBeNull()
        expect(await duplicate).toMatchObject({ id: first.id })
      } finally {
        rival.release(true)
      }
      await expectBookedOnce(type, projectId, caller.id)
    },
  )

  it.for([
    ['drop_id', NEXT_DROP, 400, 'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN'],
    ['senior_id', NEXT_SENIOR, 403, 'FINANCE_INCOME_OWN_PROJECTS_ONLY'],
  ] as const)(
    'createAdminIncome waits for a new %s of the project → refused, nothing is written',
    { timeout: 30_000 },
    async ([column, next, status, code]) => {
      const refusal = await whileProjectChanges(P_ADMIN, `${column} = $2`, [next.id], () =>
        declare('createAdminIncome', P_ADMIN, ADMIN),
      )
      expect(refusal).toMatchObject({ status, response: { code } })
      expect(await rowsOn(P_ADMIN)).toEqual([])
    },
  )

  it.for([
    [
      'createSeniorIncome',
      'the project',
      SENIOR,
      'senior_id = $2, senior_share_percent_override = 41',
      NEXT_SENIOR,
      'FINANCE_INCOME_OWN_PROJECTS_ONLY',
    ],
    [
      'createSeniorIncome',
      'his own row',
      SENIOR,
      'senior_id = $2, senior_share_percent_override = 41',
      NEXT_SENIOR,
      'FINANCE_INCOME_OWN_PROJECTS_ONLY',
    ],
    [
      'createDropIncome',
      'the project',
      DROP,
      'drop_id = $2, drop_share_percent_override = 30',
      NEXT_DROP,
      'FINANCE_NOT_YOUR_DROP_PROJECT',
    ],
    [
      'createDropIncome',
      'his own row',
      DROP,
      'drop_id = $2, drop_share_percent_override = 30',
      NEXT_DROP,
      'FINANCE_NOT_YOUR_DROP_PROJECT',
    ],
  ] as const)(
    '%s: the project gets another person while the income waits for %s → 403, nothing is written',
    { timeout: 30_000 },
    async ([route, waitsFor, caller, set, next, code]) => {
      const refusal = await whileProjectChanges(
        P_FOP,
        set,
        [next.id],
        () => declare(route, P_FOP, caller),
        waitsFor === 'his own row' ? caller : undefined,
      )
      expect(refusal).toMatchObject({ status: 403, response: { code } })
      expect(await rowsOn(P_FOP)).toEqual([])
    },
  )

  it.for([
    ['manager_id = NULL', null, null, 26],
    ['manager_share_percent_override = 20', MANAGER.id, 20, 0],
  ] as const)(
    'createDropIncome waits for a change of the manager (%s) → the manager and the senior share agree',
    { timeout: 30_000 },
    async ([set, managerId, managerSharePercent, seniorSharePercent]) => {
      const outcome = await whileProjectChanges(P_OWNED, set, [], () =>
        declare('createDropIncome', P_OWNED, DROP),
      )
      expect(outcome).toBeNull()
      const rows = await dbSvc.db
        .select()
        .from(transactions)
        .where(eq(transactions.projectId, P_OWNED))
      expect(rows).toMatchObject([{ managerId, managerSharePercent, seniorSharePercent }])
    },
  )

  it.for([
    ['senior_id', NEXT_SENIOR, { senior: 33, drop: 5 }, [NEXT_SENIOR.id, DROP.id]],
    ['drop_id', NEXT_DROP, { senior: 26, drop: 12 }, [SENIOR.id, NEXT_DROP.id]],
  ] as const)(
    'declareUsdtProjectIncome waits for a new %s → the debts and the shares are of the new person',
    { timeout: 30_000 },
    async ([column, next, shares, [senior, drop]]) => {
      const outcome = await whileProjectChanges(P_USDT, `${column} = $2`, [next.id], () =>
        declare('declareUsdtProjectIncome', P_USDT, ADMIN),
      )
      expect(outcome).toBeNull()
      await expectShares('ADMIN_INCOME', P_USDT, { ...shares, source: 'USER_DEFAULT' })
      expect((await rowsOn(P_USDT)).map((r) => [r.type, r.receiverId]).sort()).toEqual([
        ['ADMIN_INCOME', ADMIN.id],
        ['DROP_PENDING_PAYOUT', drop],
        ['SENIOR_PENDING_PAYOUT', senior],
      ])
      expect((await obligations()).map((o) => o.creditor).sort()).toEqual([senior, drop].sort())
    },
  )

  it.for(INCOMES)(
    '%s is the victim of a real deadlock → it runs again and is booked once (%s, %s)',
    { timeout: 30_000 },
    async ([route, type, projectId, caller, lockedPerson]) => {
      const hash = `0x${randomUUID().replaceAll('-', '').padEnd(64, 'd')}`
      await runIntoDeadlock(
        { pool, db: dbSvc.db },
        {
          lockedFirst: { table: 'users', id: lockedPerson.id },
          lockedSecond: { table: 'projects', id: projectId },
        },
        () => declare(route, projectId, caller, hash),
      )
      await expectBookedOnce(type, projectId, caller.id)
      if (route !== 'declareUsdtProjectIncome') return

      const rows = await rowsOn(projectId)
      expect(rows.map((r) => [r.type, r.receiverId]).sort()).toEqual([
        ['ADMIN_INCOME', ADMIN.id],
        ['DROP_PENDING_PAYOUT', DROP.id],
        ['SENIOR_PENDING_PAYOUT', SENIOR.id],
      ])
      expect((await obligations()).map((o) => o.creditor).sort()).toEqual([SENIOR.id, DROP.id])
      const income = rows.find((r) => r.type === 'ADMIN_INCOME')!
      expect(await claimsOf(hash)).toEqual([{ referenceId: income.id }])
    },
  )

  it.for(
    SHARED_INCOMES.flatMap((income) => [
      [...income, 'percent'] as const,
      [...income, 'project overrides'] as const,
    ]),
  )(
    '%s waits for a row of its people → it books the shares committed meanwhile (%#)',
    { timeout: 30_000 },
    async ([route, type, projectId, caller, changed, what]) => {
      const rival = await pool.connect()
      try {
        await rival.query('BEGIN')
        await changePercents(rival, changed)
        if (what === 'project overrides') {
          await rival.query(
            `UPDATE projects SET senior_share_percent_override = 41, drop_share_percent_override = 7
             WHERE id = $1`,
            [projectId],
          )
        }
        const running = outcomeOf(declare(route, projectId, caller))
        await waitUntilBlockedBy(pool, rival)
        await rival.query('COMMIT')
        expect(await running).toBeNull()
      } finally {
        rival.release(true)
      }
      await expectShares(
        type,
        projectId,
        what === 'project overrides'
          ? { senior: 41, drop: 7, source: 'PROJECT' }
          : {
              senior: changed === SENIOR ? 33 : 26,
              drop: changed === DROP ? 12 : 5,
              source: 'USER_DEFAULT',
            },
      )
    },
  )

  it.for(SHARED_INCOMES)(
    '%s runs again after a real deadlock → it books the percent committed since (%#)',
    { timeout: 30_000 },
    async ([route, type, projectId, caller, changed]) => {
      await runIntoDeadlock(
        { pool, db: dbSvc.db },
        {
          lockedFirst: { table: 'users', id: changed.id },
          lockedSecond: { table: 'projects', id: projectId },
        },
        () => declare(route, projectId, caller),
        (rival) => changePercents(rival, changed),
      )
      await expectShares(type, projectId, {
        senior: changed === SENIOR ? 33 : 26,
        drop: changed === DROP ? 12 : 5,
        source: 'USER_DEFAULT',
      })
    },
  )
})
