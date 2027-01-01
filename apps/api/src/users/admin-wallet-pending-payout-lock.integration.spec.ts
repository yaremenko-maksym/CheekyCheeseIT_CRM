/**
 * PR #1689 fix round 1 (F3), REAL DB. A payout request snapshots the sole ADMIN's USDT wallet
 * (`payout_requests.contract_address`). While any request is PENDING, a change of that ADMIN's
 * wallet is refused with 409 `FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT` and the row does not move.
 * Controls that must stay open: the same wallet in another case, no PENDING request, a non-ADMIN.
 * The concurrency case proves the check runs after the users-row lock: a request committed by a
 * creator that holds `FOR SHARE` on the admin row (as `resolveSoleAdmin` does) is seen.
 *
 * RUN (never against crm_db):
 *   DATABASE_URL=postgresql://…@127.0.0.1:5432/crm_qa_x \
 *     pnpm --filter @crm/api exec vitest run admin-wallet-pending-payout-lock.integration
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { DatabaseService } from '../database/database.service'
import { payoutRequests, users } from '../database/schema'
import * as schema from '../database/schema'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { AdminUserUpdateService } from './admin-user-update.service'
import { AuditLogService } from './audit-log.service'

const ADMIN_ID = 'f3a10000-0000-4000-aa00-000000000001'
const SENIOR_ID = 'f3a10000-0000-4000-aa00-000000000002'
const ALL_USER_IDS = [ADMIN_ID, SENIOR_ID]
const ADMIN_ACTOR = { id: ADMIN_ID, role: 'ADMIN' } as const

const W1 = '0x1111111111111111111111111111111111111111'
const W2 = '0x2222222222222222222222222222222222222222'
const W1_UPPER = '0xABCDEFabcdef1111111111111111111111111111'

const LOCKED = {
  response: expect.objectContaining({
    code: 'FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT',
    statusCode: 409,
  }),
}

let pool: Pool | null = null
let dbSvc: DatabaseService
let svc: AdminUserUpdateService

async function walletOf(id: string): Promise<string | null> {
  const row = await dbSvc.db.query.users.findFirst({ where: eq(users.id, id) })
  if (!row) throw new Error(`[f3] user ${id} vanished — the fixture is wrong`)
  return row.walletUsdtErc20
}

async function addPayout(status: 'PENDING' | 'PAID'): Promise<void> {
  await dbSvc.db.insert(payoutRequests).values({
    seniorId: SENIOR_ID,
    incomeAmount: '100',
    payableAmount: '60',
    contractAddress: W1,
    status,
  })
}

async function wipe(): Promise<void> {
  await dbSvc.db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, ALL_USER_IDS))
  await dbSvc.db.delete(users).where(inArray(users.id, ALL_USER_IDS))
}

describe.skipIf(!hasDatabaseUrl())(
  'ADMIN wallet locked while a payout is PENDING (real DB)',
  () => {
    beforeAll(async () => {
      await assertRealDbSchema([
        { table: 'users', column: 'wallet_usdt_erc20' },
        { table: 'payout_requests', column: 'contract_address' },
      ])
      pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
      const db = drizzle(pool, { schema })
      dbSvc = Object.create(DatabaseService.prototype) as DatabaseService
      Object.assign(dbSvc, { pool, db })
      const findById = (id: string) => db.query.users.findFirst({ where: eq(users.id, id) })
      const findByEmail = (email: string) =>
        db.query.users.findFirst({ where: eq(users.email, email) })
      // Only the helpers an edit of the wallet reaches; the rest are never called here.
      const audit = new AuditLogService(dbSvc)
      svc = new AdminUserUpdateService(dbSvc, {
        findById,
        findByEmail,
        diff: audit.diff.bind(audit),
        recordAudit: audit.record.bind(audit),
      } as never)
    })

    beforeEach(async () => {
      await wipe()
      await dbSvc.db.insert(users).values([
        {
          id: ADMIN_ID,
          email: 'f3a1-admin@test.spec',
          displayName: 'F3 Admin',
          role: 'ADMIN',
          googleId: `g-${ADMIN_ID}`,
          paymentMethod: 'USDT_ERC20',
          walletUsdtErc20: W1,
        },
        {
          id: SENIOR_ID,
          email: 'f3a1-senior@test.spec',
          displayName: 'F3 Senior',
          role: 'SENIOR',
          googleId: `g-${SENIOR_ID}`,
          paymentMethod: 'USDT_ERC20',
          walletUsdtErc20: W1,
        },
      ])
    })

    afterAll(async () => {
      if (pool) {
        await wipe()
        await pool.end()
      }
    })

    it('updateRequisites to another wallet with a PENDING payout: 409, wallet unchanged', async () => {
      await addPayout('PENDING')
      await expect(
        svc.updateRequisites(
          ADMIN_ID,
          { paymentMethod: 'USDT_ERC20', walletUsdtErc20: W2 },
          ADMIN_ACTOR,
        ),
      ).rejects.toMatchObject(LOCKED)
      expect(await walletOf(ADMIN_ID)).toBe(W1)
    })

    it('updateRequisites switching to bank: 403 on the locked ADMIN row, wallet unchanged', async () => {
      await addPayout('PENDING')
      await expect(
        svc.updateRequisites(
          ADMIN_ID,
          { paymentMethod: 'BANK_UAH_FOP', bankUahIban: 'UA00' },
          ADMIN_ACTOR,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SENIOR_ADMIN_USDT_ONLY', statusCode: 403 }),
      })
      expect(await walletOf(ADMIN_ID)).toBe(W1)
    })

    it('adminUpdateUser changing the wallet with a PENDING payout: 409, wallet unchanged', async () => {
      await addPayout('PENDING')
      await expect(
        svc.adminUpdateUser(ADMIN_ID, { walletUsdtErc20: W2 }, ADMIN_ID, ADMIN_ACTOR),
      ).rejects.toMatchObject(LOCKED)
      expect(await walletOf(ADMIN_ID)).toBe(W1)
    })

    it('adminUpdateUser switching to bank with a PENDING payout: 409, wallet unchanged', async () => {
      await addPayout('PENDING')
      await expect(
        svc.adminUpdateUser(
          ADMIN_ID,
          { paymentMethod: 'BANK_UAH_FOP', bankUahIban: 'UA00' },
          ADMIN_ID,
          ADMIN_ACTOR,
        ),
      ).rejects.toMatchObject(LOCKED)
      expect(await walletOf(ADMIN_ID)).toBe(W1)
    })

    it('the same wallet in another case and with spaces is not a change: saved', async () => {
      await dbSvc.db.update(users).set({ walletUsdtErc20: W1_UPPER }).where(eq(users.id, ADMIN_ID))
      await addPayout('PENDING')
      const lower = ` ${W1_UPPER.toLowerCase()} `
      await svc.updateRequisites(
        ADMIN_ID,
        { paymentMethod: 'USDT_ERC20', walletUsdtErc20: lower },
        ADMIN_ACTOR,
      )
      expect(await walletOf(ADMIN_ID)).toBe(lower)
      await svc.adminUpdateUser(ADMIN_ID, { walletUsdtErc20: W1_UPPER }, ADMIN_ID, ADMIN_ACTOR)
      expect(await walletOf(ADMIN_ID)).toBe(W1_UPPER)
    })

    it('only PAID payouts: the wallet change is saved by both writers', async () => {
      // The guard counts every PENDING request; a row left by another spec voids this control.
      const foreignPending = await dbSvc.db
        .select({ id: payoutRequests.id })
        .from(payoutRequests)
        .where(eq(payoutRequests.status, 'PENDING'))
      expect(foreignPending, 'a foreign PENDING payout_requests row exists').toEqual([])
      await addPayout('PAID')
      await svc.updateRequisites(
        ADMIN_ID,
        { paymentMethod: 'USDT_ERC20', walletUsdtErc20: W2 },
        ADMIN_ACTOR,
      )
      expect(await walletOf(ADMIN_ID)).toBe(W2)
      await svc.adminUpdateUser(ADMIN_ID, { walletUsdtErc20: W1 }, ADMIN_ID, ADMIN_ACTOR)
      expect(await walletOf(ADMIN_ID)).toBe(W1)
    })

    it('a non-ADMIN changes the wallet while a payout is PENDING: saved by both writers', async () => {
      await addPayout('PENDING')
      await svc.updateRequisites(
        SENIOR_ID,
        { paymentMethod: 'USDT_ERC20', walletUsdtErc20: W2 },
        ADMIN_ACTOR,
      )
      expect(await walletOf(SENIOR_ID)).toBe(W2)
      await svc.adminUpdateUser(SENIOR_ID, { walletUsdtErc20: W1 }, ADMIN_ID, ADMIN_ACTOR)
      expect(await walletOf(SENIOR_ID)).toBe(W1)
    })

    it('a request committed by a FOR SHARE holder while the change waits is seen: 409', async () => {
      const creator = await pool!.connect()
      try {
        await creator.query('BEGIN')
        // What `resolveSoleAdmin` does before the request INSERT.
        await creator.query('SELECT id FROM users WHERE id = $1 FOR SHARE', [ADMIN_ID])
        await creator.query(
          `INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address, status)
         VALUES ($1, '100', '60', $2, 'PENDING')`,
          [SENIOR_ID, W1],
        )
        let settled = false
        const change = svc
          .updateRequisites(
            ADMIN_ID,
            { paymentMethod: 'USDT_ERC20', walletUsdtErc20: W2 },
            ADMIN_ACTOR,
          )
          .finally(() => {
            settled = true
          })
        change.catch(() => undefined)
        await new Promise((r) => setTimeout(r, 300))
        expect(settled).toBe(false)
        await creator.query('COMMIT')
        await expect(change).rejects.toMatchObject(LOCKED)
      } finally {
        creator.release()
      }
      expect(await walletOf(ADMIN_ID)).toBe(W1)
    })

    describe('a payment form and the `updatedAt` it was opened with', () => {
      const STALE = {
        status: 409,
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      }
      const opened = async () => {
        const row = await dbSvc.db.query.users.findFirst({ where: eq(users.id, SENIOR_ID) })
        return row!.updatedAt.toISOString()
      }
      const requisites = (walletUsdtErc20: string, expectedUpdatedAt: string) =>
        svc.updateRequisites(
          SENIOR_ID,
          { paymentMethod: 'USDT_ERC20', walletUsdtErc20, expectedUpdatedAt },
          ADMIN_ACTOR,
        )
      const adminEdit = (walletUsdtErc20: string, expectedUpdatedAt: string) =>
        svc.adminUpdateUser(
          SENIOR_ID,
          { walletUsdtErc20, expectedUpdatedAt },
          ADMIN_ID,
          ADMIN_ACTOR,
        )
      const DOORS = [
        ['updateRequisites', requisites],
        ['adminUpdateUser', adminEdit],
      ] as const

      it.each(DOORS)(
        '%s: opened before a newer change is 409, the newer stays',
        async (_n, save) => {
          const seen = await opened()
          await requisites(W2, seen)
          await expect(save(W1_UPPER, seen)).rejects.toMatchObject(STALE)
          expect(await walletOf(SENIOR_ID)).toBe(W2)
        },
      )

      it.each(DOORS)('%s: opened after the last change is saved', async (_n, save) => {
        await requisites(W2, await opened())
        await save(W1_UPPER, await opened())
        expect(await walletOf(SENIOR_ID)).toBe(W1_UPPER)
      })

      it.each(DOORS)('%s: two saves at one time, one is kept', async (_n, save) => {
        const seen = await opened()
        const settled = await Promise.allSettled([save(W2, seen), save(W1_UPPER, seen)])
        const refused = settled.filter((r) => r.status === 'rejected')
        expect(refused).toMatchObject([{ reason: STALE }])
      })
    })
  },
)
