import { eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MAKSYM_ID } from '@crm/shared'

import * as schema from '../database/schema'
import {
  payoutRequests,
  pendingObligations,
  projectMembers,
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
import { loadIous, runMigration } from './migrate-former-partner.runner'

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
const JUNIOR = id('06')
// An active MANAGER without a share of his own: the resolver passes his NULL percent through.
const NO_SHARE_MANAGER = id('07')
const [P1, P2, P3, P4] = [id('11'), id('12'), id('13'), id('14')]
// A project outside the migration: it keeps no manager.
const P5 = id('15')
// A project whose manager is not an active MANAGER: the run skips its manager snapshot.
const P6 = id('16')
// Managed by NO_SHARE_MANAGER, no override: every row of it resolves to an unknown cut.
const P7 = id('17')
const REQUEST = id('21')
const [REQ_AGREE, REQ_SHARE, REQ_MANAGER] = [id('22'), id('23'), id('24')]
const [REQ_UNKNOWN, REQ_DELETED, REQ_TWO] = [id('25'), id('26'), id('27')]

/**
 * The BALANCE_CHANGED seam: no real-DB write can land between the two balance reads (the run
 * holds the table locks), so the second read is shifted here instead. Zero drift by default.
 */
const balanceSeam = vi.hoisted(() => ({ drift: 0, reads: 0 }))
vi.mock('../finance/company-account-balance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../finance/company-account-balance')>()
  return {
    ...actual,
    computeCompanyAccountBalanceFromLedger: async (
      db: Parameters<typeof actual.computeCompanyAccountBalanceFromLedger>[0],
    ) => {
      const total = await actual.computeCompanyAccountBalanceFromLedger(db)
      return balanceSeam.reads++ === 1 ? total + balanceSeam.drift : total
    },
  }
})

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
const user = (uid: string, role: typeof users.$inferInsert.role) => ({
  id: uid,
  email: `${uid}@former-partner.spec`,
  displayName: `Former-partner spec ${role}`,
  role,
})

const project = (pid: string, dropId: string | null): typeof projects.$inferInsert => ({
  id: pid,
  name: 'Former-partner spec project',
  companyName: 'Spec Co',
  domain: 'Other',
  startDate: new Date('2026-01-01T00:00:00Z'),
  seniorId: SENIOR,
  dropId,
  rate: 1000,
  status: 'ACTIVE',
})

const payoutRequest = (rid: string, incomeAmount: string) => ({
  id: rid,
  seniorId: SENIOR,
  incomeAmount,
  payableAmount: incomeAmount,
  contractAddress: `0x${'0'.repeat(40)}`,
})

/** A December senior income in a payout request, with no IOU (so no IOU check applies). */
const decSeniorIncome = (seq: string, projectId: string, payoutRequestId: string) =>
  row(seq, {
    type: 'SENIOR_INCOME',
    amount: '100',
    receiverId: SENIOR,
    projectId,
    payoutRequestId,
    ...DEC,
  })

/** A December batch-sized cash row: its manager comes from its payout request's incomes. */
const decPayout = (seq: string, payoutRequestId: string) =>
  row(seq, { type: 'PAYOUT', amount: '80', receiverId: SENIOR, payoutRequestId, ...DEC })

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
        await tx
          .insert(users)
          .values([
            user(OWNER, 'ADMIN'),
            user(PARTNER, 'ADMIN'),
            { ...user(SENIOR, 'SENIOR'), seniorSharePercent: 20 },
            { ...user(DROP, 'DROP'), dropSharePercent: 10 },
          ])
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
        cashBatchShareConflicts: 0,
        cashBatchManagerConflicts: 0,
        managerUnknownCut: 0,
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
          archivedAt: null,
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
      expect(acc.balance).toBe(before.usd + acc.earned - acc.inHand)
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
        cashBatchShareConflicts: 0,
        cashBatchManagerConflicts: 0,
        managerUnknownCut: 0,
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

  const managerOf = async (tx: DrizzleTx, seq: string) => {
    const [found] = await tx
      .select({
        managerId: transactions.managerId,
        managerSharePercent: transactions.managerSharePercent,
        managerSharePercentSource: transactions.managerSharePercentSource,
      })
      .from(transactions)
      .where(eq(transactions.id, id(seq)))
    return found
  }

  it('stamps a batch cash row whose all-December incomes agree on one manager', async () => {
    await inSeededRollback(async (tx) => {
      await tx.insert(payoutRequests).values(payoutRequest(REQ_AGREE, '100'))
      await tx
        .insert(transactions)
        .values([decSeniorIncome('51', P1, REQ_AGREE), decPayout('52', REQ_AGREE)])
      const result = await runMigration(tx, ARGS)
      expect(result.counts).toMatchObject({
        cashViaBatch: 1,
        cashBatchShareConflicts: 0,
        cashBatchManagerConflicts: 0,
      })
      const income = await managerOf(tx, '51')
      expect(income).toMatchObject({ managerId: PARTNER, managerSharePercent: 50 })
      expect(await managerOf(tx, '52')).toEqual(income)
    })
  })

  it('a batch whose incomes disagree on the share is not stamped, but listed and counted', async () => {
    await inSeededRollback(async (tx) => {
      await tx.insert(payoutRequests).values(payoutRequest(REQ_SHARE, '200'))
      await tx.insert(transactions).values([
        decSeniorIncome('53', P1, REQ_SHARE),
        // the same manager, already snapshotted at another share
        {
          ...decSeniorIncome('54', P1, REQ_SHARE),
          managerId: PARTNER,
          managerSharePercent: 40,
          managerSharePercentSource: 'ADMIN',
        },
        decPayout('55', REQ_SHARE),
      ])
      const result = await runMigration(tx, ARGS)
      expect(result.counts).toMatchObject({
        cashViaBatch: 0,
        cashBatchShareConflicts: 1,
        cashBatchManagerConflicts: 0,
      })
      expect(result.details).toEqual([
        `mixed-payout-request id=${REQUEST}`,
        `batch-share-conflict ${REQ_SHARE}`,
      ])
      expect((await managerOf(tx, '55'))?.managerId).toBeNull()
    })
  })

  it('a batch whose incomes disagree on the manager is not stamped, but listed and counted', async () => {
    await inSeededRollback(async (tx) => {
      await tx.insert(projects).values(project(P5, DROP))
      await tx.insert(payoutRequests).values(payoutRequest(REQ_MANAGER, '200'))
      await tx.insert(transactions).values([
        // P1 gets the partner as manager; P5 keeps none
        decSeniorIncome('56', P1, REQ_MANAGER),
        decSeniorIncome('57', P5, REQ_MANAGER),
        decPayout('58', REQ_MANAGER),
        // a December payout of the mixed November/December request: no manager by design (§4.4a),
        // listed as mixed only, never as a manager conflict
        decPayout('59', REQUEST),
      ])
      const result = await runMigration(tx, ARGS)
      expect(result.counts).toMatchObject({
        cashViaBatch: 0,
        cashBatchShareConflicts: 0,
        cashBatchManagerConflicts: 1,
        mixedPayoutRequests: 1,
      })
      expect(result.details).toEqual([
        `mixed-payout-request id=${REQUEST}`,
        `batch-manager-conflict ${REQ_MANAGER}`,
      ])
      expect((await managerOf(tx, '58'))?.managerId).toBeNull()
      expect((await managerOf(tx, '59'))?.managerId).toBeNull()
    })
  })

  it('a December junior SALARY takes the manager of the project the junior works on', async () => {
    await inSeededRollback(async (tx) => {
      await tx.insert(users).values(user(JUNIOR, 'JUNIOR'))
      await tx
        .insert(projectMembers)
        .values({ projectId: P1, userId: JUNIOR, joinedAt: new Date('2026-10-01T00:00:00Z') })
      await tx.insert(transactions).values(
        row('60', {
          type: 'SALARY',
          amount: '10',
          receiverId: JUNIOR,
          salaryMonth: '2026-12',
          ...DEC,
        }),
      )
      const result = await runMigration(tx, ARGS)
      // rows 41, 42, 43 and the salary
      expect(result.counts.managerSnapshots).toBe(4)
      expect(await managerOf(tx, '60')).toMatchObject({
        managerId: PARTNER,
        managerSharePercent: 50,
      })
    })
  })

  it('an IOU already stamped with another manager aborts with CASH_MISMATCH, nothing written', async () => {
    await inSeededRollback(async (tx) => {
      await tx
        .update(transactions)
        .set({ managerId: OWNER, managerSharePercent: 10, managerSharePercentSource: 'ADMIN' })
        .where(eq(transactions.id, id('44')))
      const rowsBefore = await snapshots(tx)
      const stateBefore = await partnerState(tx)
      const error = await runMigration(tx, ARGS).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(MigrationAborted)
      expect(error).toMatchObject({
        reason: 'CASH_MISMATCH',
        details: [`cash-mismatch transaction=${id('44')}`],
      })
      expect(await snapshots(tx)).toEqual(rowsBefore)
      expect(await partnerState(tx)).toEqual(stateBefore)
    })
  })

  it('a company-account balance change inside the run aborts with BALANCE_CHANGED', async () => {
    await inSeededRollback(async (tx) => {
      const rowsBefore = await snapshots(tx)
      const stateBefore = await partnerState(tx)
      balanceSeam.reads = 0
      balanceSeam.drift = 1
      const error = await runMigration(tx, ARGS)
        .catch((e: unknown) => e)
        .finally(() => {
          balanceSeam.drift = 0
        })
      expect(balanceSeam.reads).toBe(2)
      expect(error).toBeInstanceOf(MigrationAborted)
      expect(error).toMatchObject({ reason: 'BALANCE_CHANGED' })
      expect(await snapshots(tx)).toEqual(rowsBefore)
      expect(await partnerState(tx)).toEqual(stateBefore)
    })
  })

  it('a manager with a NULL percent is written as the API writes it, counted and listed', async () => {
    await inSeededRollback(async (tx) => {
      await tx
        .insert(users)
        .values({ ...user(NO_SHARE_MANAGER, 'MANAGER'), managerSharePercent: null })
      await tx.insert(projects).values({ ...project(P7, DROP), managerId: NO_SHARE_MANAGER })
      await tx.insert(payoutRequests).values(payoutRequest(REQ_UNKNOWN, '100'))
      await tx.insert(transactions).values([
        row('71', {
          type: 'SENIOR_INCOME',
          amount: '100',
          receiverId: SENIOR,
          projectId: P7,
          ...DEC,
        }),
        row('72', {
          type: 'DROP_PENDING_PAYOUT',
          amount: '10',
          status: 'PENDING',
          receiverId: DROP,
          projectId: P7,
          sourceIncomeTransactionId: id('71'),
          dropSharePercent: 10,
          ...DEC,
        }),
        decSeniorIncome('73', P7, REQ_UNKNOWN),
        decPayout('74', REQ_UNKNOWN),
      ])
      await tx.insert(pendingObligations).values({
        creditorUserId: DROP,
        debtorType: 'COMPANY',
        sourceTransactionId: id('72'),
        amount: '10',
      })
      const result = await runMigration(tx, ARGS)
      expect(result.counts).toMatchObject({
        managerSnapshots: 5,
        cashViaIncome: 2,
        cashViaBatch: 1,
        managerUnknownCut: 4,
      })
      // the resolver's rows (71, 73), then the IOU copied from 71, then the batch row
      expect(result.details).toEqual([
        `mixed-payout-request id=${REQUEST}`,
        ...['71', '73', '72', '74'].map((seq) => `manager-unknown-cut ${id(seq)}`),
      ])
      const unknown = { managerId: NO_SHARE_MANAGER, managerSharePercent: null }
      for (const seq of ['71', '72', '73', '74'])
        expect(await managerOf(tx, seq)).toMatchObject(unknown)
      expect((await runMigration(tx, ARGS)).counts.managerUnknownCut).toBe(0)
    })
  })

  it('an IOU that disagrees with its income cut aborts with REFUSED, nothing written', async () => {
    await inSeededRollback(async (tx) => {
      // the batched loader (CR-L-5) returns the agreeing IOU: an empty one would pass every check
      expect((await loadIous(tx, [id('43')])).get(id('43'))).toMatchObject([
        { kind: 'DROP', percent: 10 },
      ])
      await tx
        .update(transactions)
        .set({ amount: '90' })
        .where(eq(transactions.id, id('44')))
      const rowsBefore = await snapshots(tx)
      const stateBefore = await partnerState(tx)
      const error = await runMigration(tx, ARGS).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(MigrationAborted)
      expect(error).toMatchObject({
        reason: 'REFUSED',
        details: [`refused IOU_DISAGREES_DROP transaction=${id('43')}`],
      })
      expect(await snapshots(tx)).toEqual(rowsBefore)
      expect(await partnerState(tx)).toEqual(stateBefore)
    })
  })

  it('batch guards: a soft-deleted income of another manager is ignored; two managers conflict', async () => {
    await inSeededRollback(async (tx) => {
      await tx
        .insert(payoutRequests)
        .values([payoutRequest(REQ_DELETED, '200'), payoutRequest(REQ_TWO, '200')])
      const otherManager = {
        managerId: OWNER,
        managerSharePercent: 10,
        managerSharePercentSource: 'ADMIN',
      } as const
      await tx
        .insert(transactions)
        .values([
          decSeniorIncome('75', P1, REQ_DELETED),
          { ...decSeniorIncome('76', P1, REQ_DELETED), ...otherManager, deletedAt: DEC.txDate },
          decPayout('77', REQ_DELETED),
          decSeniorIncome('78', P1, REQ_TWO),
          { ...decSeniorIncome('79', P1, REQ_TWO), ...otherManager },
          decPayout('80', REQ_TWO),
        ])
      const result = await runMigration(tx, ARGS)
      expect(result.counts).toMatchObject({ cashViaBatch: 1, cashBatchManagerConflicts: 1 })
      expect(result.details).toEqual([
        `mixed-payout-request id=${REQUEST}`,
        `batch-manager-conflict ${REQ_TWO}`,
      ])
      expect((await managerOf(tx, '77'))?.managerId).toBe(PARTNER)
      expect((await managerOf(tx, '80'))?.managerId).toBeNull()
    })
  })

  /** One numbered section of the private review SQL, its psql variables bound to this spec's ids. */
  function reviewSection(n: number): string {
    const text = readFileSync(
      join(
        __dirname,
        '../../drizzle/manual-private/2026-12-09_former_partner_migration_review.sql',
      ),
      'utf8',
    )
    const start = text.indexOf(`\n-- ${n}. `)
    const next = text.indexOf(`\n-- ${n + 1}. `)
    const body = text.slice(start, next === -1 ? text.indexOf('\nROLLBACK;') : next)
    const vars: Record<string, string> = { user_id: PARTNER, p1: P1, p2: P2, p3: P3, p4: P4 }
    return body.replace(/:'(\w+)'/g, (_, name: string) => `'${vars[name]}'`)
  }

  async function reviewRows(tx: DrizzleTx, n: number): Promise<Record<string, unknown>[]> {
    return (await tx.execute<Record<string, unknown>>(sql.raw(reviewSection(n)))).rows
  }

  it('the review SQL lists every row the run fills before it and no straggler after it', async () => {
    await inSeededRollback(async (tx) => {
      await tx
        .insert(projects)
        .values([project(P5, DROP), { ...project(P6, DROP), managerId: SENIOR }])
      await tx
        .insert(payoutRequests)
        .values([
          payoutRequest(REQ_AGREE, '100'),
          payoutRequest(REQ_SHARE, '200'),
          payoutRequest(REQ_MANAGER, '200'),
        ])
      await tx.insert(transactions).values([
        decSeniorIncome('51', P1, REQ_AGREE),
        decPayout('52', REQ_AGREE),
        decSeniorIncome('53', P1, REQ_SHARE),
        {
          ...decSeniorIncome('54', P1, REQ_SHARE),
          managerId: PARTNER,
          managerSharePercent: 40,
          managerSharePercentSource: 'ADMIN',
        },
        decPayout('55', REQ_SHARE),
        decSeniorIncome('56', P1, REQ_MANAGER),
        decSeniorIncome('57', P5, REQ_MANAGER),
        decPayout('58', REQ_MANAGER),
        // a December income on a project without a manager: the run fills its cut, never a manager
        row('61', {
          type: 'SENIOR_INCOME',
          amount: '100',
          receiverId: SENIOR,
          projectId: P5,
          ...DEC,
        }),
        // a December income on a project whose manager is a SENIOR: the run skips its manager
        row('62', {
          type: 'SENIOR_INCOME',
          amount: '100',
          receiverId: SENIOR,
          projectId: P6,
          ...DEC,
        }),
      ])
      const state = async () =>
        new Map(
          (
            await tx.execute<{ id: string; state: string }>(
              sql`SELECT t.id, row_to_json(t)::text AS state FROM transactions t
                   WHERE t.period_month > '2026-11'`,
            )
          ).rows.map((r) => [r.id, r.state]),
        )
      const before = await state()
      const listed = new Set((await reviewRows(tx, 3)).map((r) => r['id']))

      await runMigration(tx, ARGS)

      const after = await state()
      const filled = [...after.keys()].filter((key) => after.get(key) !== before.get(key))
      expect(filled.length).toBeGreaterThan(0)
      expect(filled.filter((key) => !listed.has(key))).toEqual([])
      expect(await reviewRows(tx, 4)).toEqual([])
      const handSettled = (await reviewRows(tx, 6)).map((r) => [r['kind'], r['id']])
      expect(handSettled).toEqual([
        ['manager', REQ_MANAGER],
        ['mixed', REQUEST],
        ['share', REQ_SHARE],
      ])
    })
  })
})
