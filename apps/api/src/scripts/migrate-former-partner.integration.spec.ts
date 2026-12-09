import { eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MAKSYM_ID } from '@crm/shared'

import * as schema from '../database/schema'
import {
  payoutRequests,
  pendingObligations,
  projects,
  transactions,
  users,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { computeLegacyHolding } from '../finance/holding'
import { buildPartnerAccount, legacyFigure, partnerAccountDeps } from '../finance/partner-account'
import type { TransactionType } from '../finance/profit-layer'
import { hasDatabaseUrl } from '../test/require-real-db'
import { MigrationAborted, type MigrationArgs } from './migrate-former-partner.cli'
import { runMigration } from './migrate-former-partner.runner'

/**
 * Manager-role plan PR 10 — real-DB integration: the former partner's migration over a
 * two-partner history across the cutoff (task AC 1-5).
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/crm_qa_<name> \
 *     pnpm --filter @crm/api exec vitest run migrate-former-partner.integration
 *
 * Every case runs inside one outer transaction that is always rolled back: its seed, the
 * neutralised partner set (any other ADMIN becomes SENIOR) and any other spec's December rows
 * (moved to November) never outlive the case. The migration nests as a savepoint.
 * SEED: own rows in namespace 0a10f0f0-1010-4a10-8a00-<seq>; no real ids, names or amounts.
 */

const NS = '0a10f0f0-1010-4a10-8a00-0000000000'
const id = (seq: string) => `${NS}${seq}`

const OWNER = id('01')
const PARTNER = id('02')
const SENIOR = id('03')
const DROP = id('04')
const SECOND_ADMIN = id('05')
const [P1, P2, P3, P4] = [id('11'), id('12'), id('13'), id('14')]
const REQUEST = id('21')

type Row = typeof transactions.$inferInsert & { id: string; type: TransactionType }

const NOV = { periodMonth: '2026-11', txDate: new Date('2026-11-20T12:00:00Z') }
const DEC = { periodMonth: '2026-12', txDate: new Date('2026-12-05T12:00:00Z') }

const row = (seq: string, extra: Partial<Row> & Pick<Row, 'type' | 'amount'>): Row => ({
  id: id(seq),
  status: 'PAID',
  currency: 'USD',
  createdBy: MAKSYM_ID,
  ...NOV,
  ...extra,
})

const ROWS: Row[] = [
  // ── legacy (periodMonth 2026-11): owner HOLDING 1000 − 100 = 900, partner HOLDING 400 ──
  row('31', {
    type: 'ADMIN_INCOME',
    amount: '1000',
    receiverId: OWNER,
    projectId: P1,
    seniorSharePercent: 0,
    dropSharePercent: 0,
  }),
  row('32', { type: 'EXPENSE', amount: '100', senderId: OWNER }),
  row('33', { type: 'PAYOUT_ADMIN', amount: '400', receiverId: PARTNER }),
  // A November senior income in the open payout request below: never snapshotted again.
  row('34', {
    type: 'SENIOR_INCOME',
    amount: '300',
    receiverId: SENIOR,
    projectId: P1,
    payoutRequestId: REQUEST,
    seniorSharePercent: 20,
    dropSharePercent: 10,
  }),
  // ── written in December, before the run, while the partner was ADMIN: no snapshots yet ──
  // He received the cash: senior 20 % (the project's senior), drop 10 % (the project's drop).
  row('41', { type: 'ADMIN_INCOME', amount: '200', receiverId: PARTNER, projectId: P1, ...DEC }),
  // A project expense: the manager snapshot only.
  row('42', {
    type: 'EXPENSE',
    amount: '40',
    senderId: OWNER,
    projectId: P2,
    expenseScope: 'PROJECT',
    ...DEC,
  }),
  // A senior income with a per-income drop IOU, in the same open payout request as row 34.
  row('43', {
    type: 'SENIOR_INCOME',
    amount: '1000',
    receiverId: SENIOR,
    projectId: P1,
    payoutRequestId: REQUEST,
    ...DEC,
  }),
  row('44', {
    type: 'DROP_PENDING_PAYOUT',
    amount: '100',
    status: 'PENDING',
    receiverId: DROP,
    projectId: P1,
    sourceIncomeTransactionId: id('43'),
    dropSharePercent: 10,
    ...DEC,
  }),
]
const DEC_INCOMES = [id('41'), id('43')]
const MY_ROW_IDS = ROWS.map((r) => r.id)

const ARGS: MigrationArgs = {
  userId: PARTNER,
  projectIds: [P1, P2, P3, P4],
  dryRun: false,
  detailsFile: '/unused-by-the-runner',
}

const ROLLBACK = new Error('rollback')

describe.skipIf(!hasDatabaseUrl())('former-partner migration (PR 10, real DB)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  const LIVE = { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-12-09', stale: false }
  const nbu = {
    getRates: () => Promise.resolve(LIVE),
    getRatesForDays: (days: readonly string[]) =>
      Promise.resolve(new Map(days.map((d) => [d, { ...LIVE, date: d }]))),
  }
  const rates = { nbu: nbu as never, live: LIVE as never }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema })
    const [{ name }] = (await db.execute<{ name: string }>(sql`SELECT current_database() AS name`))
      .rows as [{ name: string }]
    if (name === 'crm_db') throw new Error('refusing to run against the live database')
  })

  afterAll(async () => {
    await pool?.end()
  })

  /** Seeds the two-partner history inside `tx`, hides everything else, then runs `body`. */
  async function inSeededRollback(body: (tx: DrizzleTx) => Promise<void>): Promise<void> {
    await expect(
      db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ role: 'SENIOR', adminUntil: null })
          .where(or(eq(users.role, 'ADMIN'), isNotNull(users.adminUntil)))
        await tx
          .update(transactions)
          .set({ periodMonth: '2026-11' })
          .where(sql`${transactions.periodMonth} > '2026-11'`)
        const user = (uid: string, role: typeof users.$inferInsert.role) => ({
          id: uid,
          email: `${uid}@former-partner.spec`,
          displayName: `Former-partner spec ${role}`,
          role,
        })
        await tx
          .insert(users)
          .values([
            user(OWNER, 'ADMIN'),
            user(PARTNER, 'ADMIN'),
            { ...user(SENIOR, 'SENIOR'), seniorSharePercent: 20 },
            { ...user(DROP, 'DROP'), dropSharePercent: 10 },
          ])
        const project = (pid: string, dropId: string | null) =>
          ({
            id: pid,
            name: 'Former-partner spec project',
            companyName: 'Spec Co',
            domain: 'Other',
            startDate: new Date('2026-01-01T00:00:00Z'),
            seniorId: SENIOR,
            dropId,
            rate: '1000',
            status: 'ACTIVE',
          }) as typeof projects.$inferInsert
        await tx
          .insert(projects)
          .values([project(P1, DROP), project(P2, null), project(P3, null), project(P4, null)])
        await tx.insert(payoutRequests).values({
          id: REQUEST,
          seniorId: SENIOR,
          incomeAmount: '1300',
          payableAmount: '1040',
          contractAddress: `0x${'0'.repeat(40)}`,
        })
        await tx.insert(transactions).values(ROWS)
        await tx.insert(pendingObligations).values({
          creditorUserId: DROP,
          debtorType: 'COMPANY',
          sourceTransactionId: id('44'),
          amount: '100',
        })
        await body(tx)
        throw ROLLBACK
      }),
    ).rejects.toBe(ROLLBACK)
  }

  const snapshots = (tx: DrizzleTx) =>
    tx
      .select({
        id: transactions.id,
        managerId: transactions.managerId,
        managerSharePercent: transactions.managerSharePercent,
        seniorSharePercent: transactions.seniorSharePercent,
        dropSharePercent: transactions.dropSharePercent,
      })
      .from(transactions)
      .where(inArray(transactions.id, MY_ROW_IDS))
      .orderBy(transactions.id)

  const partnerState = async (tx: DrizzleTx) => {
    const [user] = await tx
      .select({
        role: users.role,
        adminUntil: users.adminUntil,
        managerSharePercent: users.managerSharePercent,
      })
      .from(users)
      .where(eq(users.id, PARTNER))
    const managed = await tx
      .select({
        id: projects.id,
        managerId: projects.managerId,
        override: projects.managerSharePercentOverride,
      })
      .from(projects)
      .where(inArray(projects.id, ARGS.projectIds as string[]))
      .orderBy(projects.id)
    return { user, managed }
  }

  it('migrates: legacy figure = pre-migration DEBT, balance = legacy + earned − in hand', async () => {
    await inSeededRollback(async (tx) => {
      const before = legacyFigure(
        await computeLegacyHolding(tx, OWNER, rates),
        await computeLegacyHolding(tx, PARTNER, rates),
      )
      expect(before.usd).toBe(250)

      const result = await runMigration(tx, ARGS)
      expect(result.counts).toEqual({
        userUpdated: 1,
        projectsUpdated: 4,
        // rows 41, 42, 43
        managerSnapshots: 3,
        // rows 41, 43 (row 42 is not an income)
        shareSnapshots: 2,
        // row 44 takes row 43's snapshot
        cashViaIncome: 1,
        cashViaBatch: 0,
        mixedPayoutRequests: 1,
        refusedRows: 0,
      })
      expect(result.details).toEqual([`mixed-payout-request id=${REQUEST}`])

      const state = await partnerState(tx)
      expect(state.user).toEqual({
        role: 'MANAGER',
        adminUntil: '2026-11-30',
        managerSharePercent: 50,
      })
      expect(state.managed.every((p) => p.managerId === PARTNER && p.override === 50)).toBe(true)

      const byId = new Map((await snapshots(tx)).map((r) => [r.id, r]))
      for (const income of DEC_INCOMES) {
        expect(byId.get(income)).toMatchObject({
          managerId: PARTNER,
          managerSharePercent: 50,
          seniorSharePercent: 20,
          dropSharePercent: 10,
        })
      }
      expect(byId.get(id('42'))).toMatchObject({ managerId: PARTNER, managerSharePercent: 50 })
      // §4.4a: the IOU carries its income's manager.
      expect(byId.get(id('44'))).toMatchObject({ managerId: PARTNER, managerSharePercent: 50 })
      // November rows are never touched.
      for (const seq of ['31', '32', '33', '34']) expect(byId.get(id(seq))?.managerId).toBeNull()

      const acc = await buildPartnerAccount(
        {
          id: PARTNER,
          displayName: 'Former-partner spec',
          role: 'MANAGER',
          adminUntil: '2026-11-30',
        },
        partnerAccountDeps(tx as never, rates),
        { includeLateRows: false },
      )
      expect(acc.legacyError).toBeUndefined()
      expect(acc.legacy).toBe(before.usd)
      // 200 × 70 % × 50 % + 1000 × 70 % × 50 % − 40 × 50 %
      expect(acc.earned).toBe(70 + 350 - 20)
      // the partner holds row 41's cash
      expect(acc.inHand).toBe(200)
      expect(acc.balance).toBe(acc.legacy + acc.earned - acc.inHand)
    })
  })

  it('is idempotent: a second run reports 0 and changes nothing', async () => {
    await inSeededRollback(async (tx) => {
      await runMigration(tx, ARGS)
      const first = await snapshots(tx)
      const again = await runMigration(tx, ARGS)
      expect(again.counts).toEqual({
        userUpdated: 0,
        projectsUpdated: 0,
        managerSnapshots: 0,
        shareSnapshots: 0,
        cashViaIncome: 0,
        cashViaBatch: 0,
        // a listing, not a write: the request is still open
        mixedPayoutRequests: 1,
        refusedRows: 0,
      })
      expect(await snapshots(tx)).toEqual(first)
    })
  })

  it('--dry-run reports the counts and leaves the database unchanged', async () => {
    await inSeededRollback(async (tx) => {
      const rowsBefore = await snapshots(tx)
      const stateBefore = await partnerState(tx)
      const result = await runMigration(tx, { ...ARGS, dryRun: true })
      expect(result.dryRun).toBe(true)
      expect(result.counts).toMatchObject({
        userUpdated: 1,
        projectsUpdated: 4,
        managerSnapshots: 3,
      })
      expect(await snapshots(tx)).toEqual(rowsBefore)
      expect(await partnerState(tx)).toEqual(stateBefore)
      expect(stateBefore.user?.role).toBe('ADMIN')
    })
  })

  it('a refused row aborts the whole run with nothing written', async () => {
    await inSeededRollback(async (tx) => {
      // A December income with no project: its cuts cannot be resolved (never read as 0).
      await tx
        .insert(transactions)
        .values(row('49', { type: 'ADMIN_INCOME', amount: '10', receiverId: OWNER, ...DEC }))
      const rowsBefore = await snapshots(tx)
      const stateBefore = await partnerState(tx)
      const error = await runMigration(tx, ARGS).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(MigrationAborted)
      expect(error).toMatchObject({
        reason: 'REFUSED',
        details: [`refused NO_PROJECT transaction=${id('49')}`],
      })
      expect(await snapshots(tx)).toEqual(rowsBefore)
      expect(await partnerState(tx)).toEqual(stateBefore)
    })
  })

  it('preflight refuses when the legacy owner is not exactly one other partner', async () => {
    await inSeededRollback(async (tx) => {
      await tx.insert(users).values({
        id: SECOND_ADMIN,
        email: `${SECOND_ADMIN}@former-partner.spec`,
        displayName: 'Former-partner spec second ADMIN',
        role: 'ADMIN',
      })
      const stateBefore = await partnerState(tx)
      await expect(runMigration(tx, ARGS)).rejects.toMatchObject({
        reason: 'PREFLIGHT',
        summary: 'LEGACY_OWNER_AMBIGUOUS',
      })
      expect(await partnerState(tx)).toEqual(stateBefore)
    })
  })
})
