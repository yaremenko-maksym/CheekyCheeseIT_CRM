import { and, eq, inArray, isNotNull, notInArray, or } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MAKSYM_ID } from '@crm/shared'

import { projects, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { buildPartnerAccount, partnerAccountDeps } from './partner-account'
import { BalanceService } from './balance.service'
import { computeLegacyHolding } from './holding'
import { PartnerAccountsService } from './partner-accounts.service'
import { SummaryService } from './summary.service'
import type { TransactionType } from './profit-layer'

/**
 * Manager-role plan PR 9a (AC 2, AC 4) — real-DB integration: a former admin partner's account
 * across the cutoff. Every row is in exactly one of the two models by its stored `periodMonth`
 * (design §6.1): a November row moves only the legacy figure (even when booked in December), a
 * December row only `earned` / `in hand`. The owner's December rows never move the legacy figure.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/crm_qa_<name> \
 *     pnpm --filter @crm/api exec vitest run partner-account.cutoff.integration
 *
 * SEED: own rows in namespace 9a0c0f0f-9a9a-4a9a-8a00-<seq>. The legacy partner set of a shared
 * scratch DB holds every seeded ADMIN, so most cases pin the owner through `legacyPartners`; the
 * SO-5 case reads the real partner set inside a rolled-back transaction that hides the seeded
 * admins. Every other read is the real SQL.
 */

const NS = '9a0c0f0f-9a9a-4a9a-8a00-0000000000'
const id = (seq: string) => `${NS}${seq}`

const OWNER = id('01')
const PARTNER = id('02')
const HIRED = id('03')
const SENIOR = id('04')
const HR = id('05')
const SECOND_ADMIN = id('06')
const OWN_USER_IDS = [OWNER, PARTNER, HIRED, SENIOR, HR, SECOND_ADMIN]
const P1 = id('11')

type Row = typeof transactions.$inferInsert & { id: string; type: TransactionType }

const NOV = { periodMonth: '2026-11', txDate: new Date('2026-11-20T12:00:00Z') }
const DEC = { periodMonth: '2026-12', txDate: new Date('2026-12-10T12:00:00Z') }
const adminIncome = { seniorSharePercent: 0, dropSharePercent: 10 }

const row = (seq: string, extra: Partial<Row> & Pick<Row, 'type' | 'amount'>): Row => ({
  id: id(seq),
  status: 'PAID',
  currency: 'USD',
  createdBy: MAKSYM_ID,
  ...NOV,
  ...extra,
  // Booked on its business day: a November row entered in December is a late row (design §6.7).
  createdAt: extra.txDate ?? NOV.txDate,
})

const ROWS: Row[] = [
  // ── legacy (periodMonth 2026-11) ─────────────────────────────────────────────
  // owner HOLDING: +1000 + 600 (row 25) − 100 = 1500
  row('21', { type: 'ADMIN_INCOME', amount: '1000', receiverId: OWNER, projectId: P1 }),
  row('22', { type: 'EXPENSE', amount: '100', senderId: OWNER }),
  // partner HOLDING: +400 − 50 = 350. The 50 is a November HR salary paid on 5 December: it
  // still splits 50/50 (design §6.1) and is listed as a late legacy row.
  row('23', { type: 'PAYOUT_ADMIN', amount: '400', receiverId: PARTNER }),
  row('24', {
    type: 'SALARY',
    amount: '50',
    senderId: PARTNER,
    receiverId: HR,
    txDate: new Date('2026-12-05T12:00:00Z'),
  }),
  // A November income carrying the partner's manager snapshot: legacy only, never `earned`.
  row('25', {
    type: 'ADMIN_INCOME',
    amount: '600',
    receiverId: OWNER,
    projectId: P1,
    managerId: PARTNER,
    managerSharePercent: 50,
    ...adminIncome,
  }),
  // ── the new model (periodMonth 2026-12) ──────────────────────────────────────
  // earned 200 × 90% × 50% = 90; in hand +200 (he holds the cash).
  row('31', {
    type: 'ADMIN_INCOME',
    amount: '200',
    receiverId: PARTNER,
    projectId: P1,
    managerId: PARTNER,
    managerSharePercent: 50,
    ...adminIncome,
    ...DEC,
  }),
  // His December MANAGER_PAYOUT: cash he took, never an admin dividend.
  row('32', { type: 'MANAGER_PAYOUT', amount: '30', receiverId: PARTNER, ...DEC }),
  // CR-H-1: non-USD earned rows need their own day's rate, so the raw reader's `tx_date` is read.
  // The owner holds the cash: `in hand` of the partner does not move. 4100 UAH × 90% × 50% / 41 =
  // 45 USD; 410 EUR × 90% × 50% × 45 / 41 = 202.5 USD.
  row('35', {
    type: 'ADMIN_INCOME',
    amount: '4100',
    currency: 'UAH',
    receiverId: OWNER,
    projectId: P1,
    managerId: PARTNER,
    managerSharePercent: 50,
    ...adminIncome,
    ...DEC,
  }),
  row('36', {
    type: 'ADMIN_INCOME',
    amount: '410',
    currency: 'EUR',
    receiverId: OWNER,
    projectId: P1,
    managerId: PARTNER,
    managerSharePercent: 50,
    ...adminIncome,
    ...DEC,
  }),
  // The owner's own December rows: never the legacy figure.
  row('33', { type: 'ADMIN_INCOME', amount: '700', receiverId: OWNER, ...DEC }),
  row('34', { type: 'EXPENSE', amount: '40', senderId: OWNER, ...DEC }),
]
const ROW_IDS = ROWS.map((r) => r.id)

describe.skipIf(!hasDatabaseUrl())('partner account across the cutoff (PR 9a, real DB)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  const LIVE = { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-12-09', stale: false }
  const nbu = {
    getRates: () => Promise.resolve(LIVE),
    getRatesForDays: (days: readonly string[]) =>
      Promise.resolve(new Map(days.map((d) => [d, { ...LIVE, date: d }]))),
  }
  const rates = { nbu: nbu as never, live: LIVE as never }

  async function cleanup(): Promise<void> {
    await db.delete(transactions).where(inArray(transactions.id, ROW_IDS))
    await db.delete(projects).where(inArray(projects.id, [P1]))
    await db.delete(users).where(inArray(users.id, OWN_USER_IDS))
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema })
    await cleanup()
    const user = (uid: string, role: typeof users.$inferInsert.role, adminUntil?: string) => ({
      id: uid,
      email: `${uid}@cutoff.spec`,
      displayName: `Cutoff ${role}`,
      role,
      adminUntil: adminUntil ?? null,
    })
    await db
      .insert(users)
      .values([
        user(OWNER, 'ADMIN'),
        user(PARTNER, 'MANAGER', '2026-11-30'),
        user(HIRED, 'MANAGER'),
        user(SENIOR, 'SENIOR'),
        user(HR, 'HR'),
      ])
    await db.insert(projects).values({
      id: P1,
      name: 'Cutoff spec project',
      companyName: 'Cutoff Co',
      domain: 'Other',
      startDate: new Date('2026-01-01T00:00:00Z'),
      seniorId: SENIOR,
      rate: '1000',
      status: 'ACTIVE',
      managerId: PARTNER,
    } as typeof projects.$inferInsert)
    await db.insert(transactions).values(ROWS)
  })

  afterAll(async () => {
    if (db) await cleanup()
    await pool?.end()
  })

  const target = (uid: string, adminUntil: string | null) => ({
    id: uid,
    displayName: 'Cutoff MANAGER',
    role: 'MANAGER' as const,
    adminUntil,
    archivedAt: null,
  })
  const pinnedDeps = () => ({
    ...partnerAccountDeps(db as never, rates),
    legacyPartners: () =>
      Promise.resolve([
        { id: OWNER, role: 'ADMIN' as const, adminUntil: null },
        { id: PARTNER, role: 'MANAGER' as const, adminUntil: '2026-11-30' },
      ]),
  })

  it('counts every row once: November in the legacy figure, December in earned / in hand', async () => {
    const acc = await buildPartnerAccount(target(PARTNER, '2026-11-30'), pinnedDeps(), {
      includeLateRows: true,
    })
    // legacy = (1500 − 350) / 2; the owner's December 700 − 40 and row 31 are not in it.
    expect(acc.legacy).toBe(575)
    // earned: rows 31, 35 (UAH) and 36 (EUR); row 25 carries the snapshot but is November.
    expect(acc.earned).toBe(90 + 45 + 202.5)
    expect(acc.drilldown).toEqual([
      { projectId: P1, projectName: 'Cutoff spec project', periodMonth: '2026-12', earned: 337.5 },
    ])
    // in hand: December rows only — row 31 received, row 32 received.
    expect(acc.inHand).toBe(230)
    expect(acc.balance).toBe(575 + 337.5 - 230)
    expect(acc.negative).toBe(false)
    expect(acc.stale).toBe(false)
    // the late legacy row: November period, paid 5 December, −50 on the partner's legacy HOLDING
    expect(acc.lateLegacyRows).toEqual([
      expect.objectContaining({
        transactionId: id('24'),
        userId: PARTNER,
        periodMonth: '2026-11',
        txDate: '2026-12-05',
        usd: -50,
      }),
    ])
  })

  it('a manager hired after the cutoff has no legacy figure and never reads the partner set', async () => {
    const deps = {
      ...partnerAccountDeps(db as never, rates),
      legacyPartners: () => Promise.reject(new Error('legacy partners read for a hired manager')),
    }
    const acc = await buildPartnerAccount(target(HIRED, null), deps, { includeLateRows: true })
    expect(acc).toMatchObject({ legacy: 0, earned: 0, inHand: 0, balance: 0, lateLegacyRows: [] })
  })

  it('getTotalEarned for a MANAGER with adminUntil: legacy admin income + December MANAGER_PAYOUT', async () => {
    const svc = new BalanceService({ db } as never, nbu as never)
    const r = await svc.getTotalEarned(PARTNER)
    // PAYOUT_ADMIN 400 (2026-11) + MANAGER_PAYOUT 30 (2026-12); the December ADMIN_INCOME he
    // received (row 31) is company money he holds, not his pay.
    expect(r.role).toBe('MANAGER')
    expect(r.totalEarned).toBe(430)
    expect(r.breakdown).toMatchObject({ admin_income: 400, manager_payout: 30 })
  })

  // SO-5: the real `legacyPartners` query, no pinning. The scratch DB's seeded admins are hidden
  // inside a transaction that is always rolled back, so the partner set is exactly OWNER + PARTNER.
  it('the real partner set: the figure is correct; a second ADMIN degrades only that account', async () => {
    const ROLLBACK = new Error('rollback')
    await expect(
      db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ role: 'SENIOR', adminUntil: null })
          .where(
            and(
              or(eq(users.role, 'ADMIN'), isNotNull(users.adminUntil)),
              notInArray(users.id, [OWNER, PARTNER]),
            ),
          )
        const deps = partnerAccountDeps(tx as never, rates)
        const partnerIds = (await deps.legacyPartners()).map((p) => p.id).sort()
        expect(partnerIds).toEqual([OWNER, PARTNER].sort())
        const acc = await buildPartnerAccount(target(PARTNER, '2026-11-30'), deps, {
          includeLateRows: false,
        })
        expect(acc.legacy).toBe(575)
        expect(acc.legacyError).toBeUndefined()

        await tx.insert(users).values({
          id: SECOND_ADMIN,
          email: `${SECOND_ADMIN}@cutoff.spec`,
          displayName: 'Cutoff second ADMIN',
          role: 'ADMIN',
        })
        const svc = new PartnerAccountsService({ db: tx } as never, nbu as never)
        const list = await svc.list({ id: OWNER, role: 'ADMIN' } as never)
        const byId = new Map(list.accounts.map((a) => [a.userId, a]))
        expect(byId.get(PARTNER)).toMatchObject({
          legacy: null,
          balance: null,
          legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
          earned: 337.5,
          inHand: 230,
        })
        expect(byId.get(HIRED)).toMatchObject({ legacy: 0, balance: 0 })
        expect(byId.get(HIRED)?.legacyError).toBeUndefined()
        expect(list.owners.map((o) => o.userId).sort()).toEqual([OWNER, SECOND_ADMIN].sort())
        throw ROLLBACK
      }),
    ).rejects.toBe(ROLLBACK)
  })

  // SO-6: one definition of the legacy HOLDING. The admin balances of the summary and the
  // legacy figure's per-partner input must agree for every partner, on the same rates.
  it('summary adminBalances equal computeLegacyHolding for every partner', async () => {
    const summary = new SummaryService({ db } as never, nbu as never)
    const { adminBalances } = (await summary.getSummary({ id: OWNER, role: 'ADMIN' } as never)) as {
      adminBalances: { userId: string; balance: number }[]
    }
    expect(adminBalances.map((b) => b.userId)).toEqual(expect.arrayContaining([OWNER, PARTNER]))
    for (const b of adminBalances) {
      const legacy = await computeLegacyHolding(db as never, b.userId, rates)
      expect({ userId: b.userId, balance: b.balance }).toEqual({
        userId: b.userId,
        balance: legacy.usd,
      })
    }
  })
})
