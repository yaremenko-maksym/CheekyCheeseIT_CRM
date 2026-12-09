import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import * as schema from '../database/schema'
import { transactions, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { hasDatabaseUrl } from '../test/require-real-db'
import { computeInHand, computeLegacyHolding, type HoldingRates } from './holding'
import type { ExchangeRateResult } from './nbu-currency.service'

/**
 * Manager-role plan PR 7b part 2, AC 2, 3, 5 and 9 (`in hand`): every cash type moves `in hand`
 * once, with the right sign, on real Postgres. Rows are booked in the shape the PR 7b part 1
 * write paths store them (`## Write paths` of #1603); `MANAGER_PAYOUT` has no writer yet, so it
 * is booked as an ADMIN would pay it (receiver = the MANAGER).
 *
 * Every case runs in one transaction that is always rolled back, so nothing survives it and the
 * shared scratch DB stays clean. No NBU call: the per-day rate source is a stub.
 *
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b2 \
 *     pnpm --filter @crm/api test -- holding.integration
 */

const ADMIN = '7b200000-0000-4000-aa00-000000000001'
const MANAGER = '7b200000-0000-4000-aa00-000000000002'
const JUNIOR = '7b200000-0000-4000-aa00-000000000003'
const SENIOR = '7b200000-0000-4000-aa00-000000000004'
const ROLLBACK = new Error('rollback: this spec never commits')

const LIVE: ExchangeRateResult = {
  usdUah: '40',
  usdtUah: '40',
  eurUah: '44',
  date: 'live',
  stale: false,
}

let pool: Pool
let db: ReturnType<typeof drizzle<typeof schema>>

type TxInsert = typeof transactions.$inferInsert

function rates(byDay: Record<string, string> = {}): HoldingRates {
  return {
    nbu: {
      getRatesForDays: vi.fn((days: readonly string[], live: ExchangeRateResult) =>
        Promise.resolve(
          new Map(days.map((d) => [d, { ...live, usdUah: byDay[d] ?? live.usdUah, date: d }])),
        ),
      ),
    },
    live: LIVE,
  }
}

/** A PAID USD row of December 2026 booked by the ADMIN, unless overridden. */
function cash(over: Partial<TxInsert> & Pick<TxInsert, 'type'>): TxInsert {
  return {
    amount: '100',
    currency: 'USD',
    status: 'PAID',
    txDate: new Date('2026-12-04T00:00:00Z'),
    periodMonth: '2026-12',
    createdBy: ADMIN,
    ...over,
  }
}

/** Runs `body` inside one rolled-back transaction with the four users present. */
async function inRolledBackTx(body: (dbtx: DrizzleTx) => Promise<void>): Promise<void> {
  await db
    .transaction(async (dbtx: DrizzleTx) => {
      await dbtx.insert(users).values([
        { id: ADMIN, email: 'holding-admin@spec.test', displayName: 'Admin', role: 'ADMIN' },
        { id: MANAGER, email: 'holding-mgr@spec.test', displayName: 'Manager', role: 'MANAGER' },
        { id: JUNIOR, email: 'holding-jr@spec.test', displayName: 'Junior', role: 'JUNIOR' },
        { id: SENIOR, email: 'holding-sr@spec.test', displayName: 'Senior', role: 'SENIOR' },
      ])
      await body(dbtx)
      throw ROLLBACK
    })
    .catch((error: unknown) => {
      if (error !== ROLLBACK) throw error
    })
}

/** The change one booking makes to `in hand` of the MANAGER and of the ADMIN. */
async function inHandDelta(rows: TxInsert[]): Promise<{ manager: number; admin: number }> {
  let out = { manager: Number.NaN, admin: Number.NaN }
  await inRolledBackTx(async (dbtx) => {
    const before = {
      manager: (await computeInHand(dbtx, MANAGER, rates())).usd,
      admin: (await computeInHand(dbtx, ADMIN, rates())).usd,
    }
    await dbtx.insert(transactions).values(rows)
    out = {
      manager: (await computeInHand(dbtx, MANAGER, rates())).usd - before.manager,
      admin: (await computeInHand(dbtx, ADMIN, rates())).usd - before.admin,
    }
  })
  return out
}

describe.skipIf(!hasDatabaseUrl())('in hand: received / paid sets (real DB)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const { rows } = await pool.query<{ db: string }>('SELECT current_database() AS db')
    if (rows[0]?.db === 'crm_db') throw new Error('refusing to run against the live crm_db')
    db = drizzle(pool, { schema })
  })

  afterAll(async () => {
    await pool.end()
  })

  describe('received (AC 1, AC 2)', () => {
    it('client money he records himself (ADMIN_INCOME, receiver = him) raises it', async () => {
      const d = await inHandDelta([
        cash({ type: 'ADMIN_INCOME', receiverId: MANAGER, createdBy: MANAGER, managerId: MANAGER }),
      ])
      expect(d).toEqual({ manager: 100, admin: 0 })
    })

    it('ADMIN_INCOME routed to the company account moves nobody', async () => {
      const d = await inHandDelta([
        cash({ type: 'ADMIN_INCOME', receiverId: MANAGER, fundingSource: 'COMPANY_ACCOUNT' }),
      ])
      expect(d).toEqual({ manager: 0, admin: 0 })
    })

    it('an ADMIN -> MANAGER transfer raises his and lowers the ADMIN', async () => {
      const d = await inHandDelta([
        cash({ type: 'ADMIN_TRANSFER', senderId: ADMIN, receiverId: MANAGER }),
      ])
      expect(d).toEqual({ manager: 100, admin: -100 })
    })

    it('MANAGER_PAYOUT paid by an ADMIN personally raises his and lowers the ADMIN', async () => {
      const d = await inHandDelta([
        cash({ type: 'MANAGER_PAYOUT', senderId: ADMIN, receiverId: MANAGER }),
      ])
      expect(d).toEqual({ manager: 100, admin: -100 })
    })

    it('MANAGER_PAYOUT from the company account raises his only', async () => {
      const d = await inHandDelta([
        cash({ type: 'MANAGER_PAYOUT', receiverId: MANAGER, fundingSource: 'COMPANY_ACCOUNT' }),
      ])
      expect(d).toEqual({ manager: 100, admin: 0 })
    })

    it('a payout confirmed into his hands (PAYOUT_CONFIRMED, recipient = him) raises it', async () => {
      const d = await inHandDelta([
        cash({ type: 'PAYOUT_CONFIRMED', senderId: SENIOR, receiverId: MANAGER }),
      ])
      expect(d).toEqual({ manager: 100, admin: 0 })
    })
  })

  describe('paid (AC 1, AC 2, AC 3)', () => {
    it('a handover moves nothing until the receiving ADMIN confirms it, then moves both once', async () => {
      await inRolledBackTx(async (dbtx) => {
        const handover = cash({
          type: 'ADMIN_TRANSFER',
          status: 'PENDING',
          senderId: MANAGER,
          receiverId: ADMIN,
          createdBy: MANAGER,
        })
        const [row] = await dbtx.insert(transactions).values(handover).returning()
        expect((await computeInHand(dbtx, MANAGER, rates())).usd).toBe(0)
        expect((await computeInHand(dbtx, ADMIN, rates())).usd).toBe(0)
        // the confirm-handover flip (PENDING -> PAID by the receiving ADMIN)
        await dbtx.update(transactions).set({ status: 'PAID' }).where(eq(transactions.id, row!.id))
        expect((await computeInHand(dbtx, MANAGER, rates())).usd).toBe(-100)
        expect((await computeInHand(dbtx, ADMIN, rates())).usd).toBe(100)
      })
    })

    it('a salary he pays lowers it; a PENDING salary does not', async () => {
      // both rows are his (senderId = him): only the status can keep the PENDING one out
      const salary = {
        type: 'SALARY' as const,
        senderId: MANAGER,
        managerId: MANAGER,
        receiverId: JUNIOR,
        salaryMonth: '2026-12',
      }
      expect(await inHandDelta([cash({ ...salary, status: 'PENDING' })])).toEqual({
        manager: 0,
        admin: 0,
      })
      expect(await inHandDelta([cash(salary)])).toEqual({ manager: -100, admin: 0 })
    })

    it('a senior IOU he settles lowers it', async () => {
      const d = await inHandDelta([
        cash({ type: 'SENIOR_PENDING_PAYOUT', senderId: MANAGER, receiverId: SENIOR }),
      ])
      expect(d).toEqual({ manager: -100, admin: 0 })
    })

    it('a drop IOU he settles lowers it', async () => {
      const d = await inHandDelta([
        cash({ type: 'DROP_PENDING_PAYOUT', senderId: MANAGER, receiverId: SENIOR }),
      ])
      expect(d).toEqual({ manager: -100, admin: 0 })
    })

    it('a project cost paid from his own pocket lowers it by the full amount (AC 3)', async () => {
      const d = await inHandDelta([
        cash({
          type: 'EXPENSE',
          amount: '250.75',
          senderId: MANAGER,
          createdBy: MANAGER,
          managerId: MANAGER,
          expenseScope: 'PROJECT',
        }),
      ])
      expect(d).toEqual({ manager: -250.75, admin: 0 })
    })

    it('a soft-deleted row moves nothing', async () => {
      const d = await inHandDelta([
        cash({
          type: 'ADMIN_TRANSFER',
          senderId: ADMIN,
          receiverId: MANAGER,
          deletedAt: new Date(),
        }),
      ])
      expect(d).toEqual({ manager: 0, admin: 0 })
    })

    it('a paid IOU keeps its cash effect after its income is rejected and soft-deleted (Review Focus 3)', async () => {
      await inRolledBackTx(async (dbtx) => {
        const [income] = await dbtx
          .insert(transactions)
          .values(
            cash({
              type: 'SENIOR_INCOME',
              status: 'REJECTED',
              senderId: SENIOR,
              deletedAt: new Date(),
            }),
          )
          .returning()
        await dbtx.insert(transactions).values(
          cash({
            type: 'SENIOR_PENDING_PAYOUT',
            senderId: MANAGER,
            receiverId: SENIOR,
            sourceIncomeTransactionId: income!.id,
          }),
        )
        expect((await computeInHand(dbtx, MANAGER, rates())).usd).toBe(-100)
      })
    })
  })

  describe('the cutoff (AC 5)', () => {
    it("an ADMIN-era row (periodMonth '2026-11', December txDate) never moves in hand; it is legacy", async () => {
      await inRolledBackTx(async (dbtx) => {
        await dbtx.insert(transactions).values([
          cash({
            type: 'ADMIN_INCOME',
            receiverId: MANAGER,
            periodMonth: '2026-11',
            amount: '70',
          }),
          cash({
            type: 'SALARY',
            senderId: MANAGER,
            receiverId: JUNIOR,
            salaryMonth: '2026-11',
            periodMonth: '2026-11',
            amount: '20',
          }),
          cash({
            type: 'ADMIN_INCOME',
            receiverId: MANAGER,
            periodMonth: '2026-12',
            amount: '5',
          }),
        ])
        expect((await computeInHand(dbtx, MANAGER, rates())).usd).toBe(5)
        expect((await computeLegacyHolding(dbtx, MANAGER, rates())).usd).toBe(50)
      })
    })
  })

  describe("per-day NBU rate (AC 9, 'in hand' only)", () => {
    it("converts each UAH row at its own day's rate, in one batch", async () => {
      await inRolledBackTx(async (dbtx) => {
        await dbtx.insert(transactions).values([
          cash({
            type: 'ADMIN_INCOME',
            receiverId: MANAGER,
            currency: 'UAH',
            amount: '5000',
            txDate: new Date('2026-12-02T00:00:00Z'),
          }),
          cash({
            type: 'SALARY',
            senderId: MANAGER,
            receiverId: JUNIOR,
            salaryMonth: '2026-12',
            currency: 'UAH',
            amount: '2200',
            txDate: new Date('2026-12-07T00:00:00Z'),
          }),
        ])
        const r = rates({ '20261202': '50', '20261207': '44' })
        // 5000/50 - 2200/44 = 100 - 50 = 50; today's rate (40) would give 125 - 55 = 70
        expect(await computeInHand(dbtx, MANAGER, r)).toEqual({ usd: 50, stale: false })
        expect(r.nbu.getRatesForDays).toHaveBeenCalledTimes(1)
      })
    })
  })
})
