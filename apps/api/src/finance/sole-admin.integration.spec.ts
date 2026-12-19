import { randomUUID } from 'crypto'
import { HttpException } from '@nestjs/common'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import * as schema from '../database/schema'
import { users } from '../database/schema'
import { activeAdminIds } from '../common/active-admins'
import { hasDatabaseUrl } from '../test/require-real-db'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { resolveSoleAdmin } from './sole-admin'

/**
 * company-account removal S2, AC 6 (design note D3 + D11): `resolveSoleAdmin` against real rows,
 * and the `isolateSoleAdmin` fixture other integration specs use to control the ADMIN set.
 *
 * Run against a scratch DB:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_s2_l0 \
 *     pnpm --filter @crm/api exec vitest run src/finance/sole-admin.integration.spec.ts
 */

const ADMIN_A = randomUUID()
const ADMIN_B = randomUUID()
const ARCHIVED_ADMIN = randomUUID()
const SENIOR = randomUUID()
const ALL_IDS = [ADMIN_A, ADMIN_B, ARCHIVED_ADMIN, SENIOR]
const WALLET_A = '0x5013ad0000000000000000000000000000000a01'

describe.skipIf(!hasDatabaseUrl())('resolveSoleAdmin / isolateSoleAdmin — real Postgres', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  let restore: (() => Promise<void>) | null = null

  const resolve = () => db.transaction((tx) => resolveSoleAdmin(tx))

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

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 3 })
    const which = await pool.query<{ db: string }>('SELECT current_database() AS db')
    if (which.rows[0]?.db === 'crm_db') {
      await pool.end()
      throw new Error('[sole-admin] REFUSING to run against the live crm_db')
    }
    db = drizzle(pool, { schema })
    const base = (id: string, label: string) => ({
      id,
      email: `sole-admin-${label}-${id}@test.spec`,
      displayName: `Sole Admin Spec ${label}`,
    })
    await db.insert(users).values([
      { ...base(ADMIN_A, 'a'), role: 'ADMIN', walletUsdtErc20: WALLET_A },
      { ...base(ADMIN_B, 'b'), role: 'ADMIN' },
      { ...base(ARCHIVED_ADMIN, 'archived'), role: 'ADMIN', archivedAt: new Date('2026-01-01') },
      { ...base(SENIOR, 'senior'), role: 'SENIOR' },
    ])
  })

  afterEach(async () => {
    if (restore) await restore()
    restore = null
  })

  afterAll(async () => {
    if (db) await db.delete(users).where(inArray(users.id, ALL_IDS))
    if (pool) await pool.end()
  })

  it('exactly one active ADMIN: returns its id and wallet; archived ADMIN and SENIOR are ignored', async () => {
    restore = await isolateSoleAdmin(db, ADMIN_A)
    expect(await resolve()).toEqual({ id: ADMIN_A, walletUsdtErc20: WALLET_A })
  })

  it('no active ADMIN (all archived): 409 FINANCE_SOLE_ADMIN_REQUIRED', async () => {
    restore = await isolateSoleAdmin(db, ADMIN_A)
    await db.update(users).set({ archivedAt: new Date() }).where(eq(users.id, ADMIN_A))
    try {
      expect(await activeAdminIds(db)).toEqual([])
      await expect409(resolve())
    } finally {
      await db.update(users).set({ archivedAt: null }).where(eq(users.id, ADMIN_A))
    }
  })

  it('two active ADMINs: 409 FINANCE_SOLE_ADMIN_REQUIRED, no fallback to the first', async () => {
    restore = await isolateSoleAdmin(db, ADMIN_A)
    // B was archived by the fixture; restore() clears it again, so un-archiving here is safe.
    await db.update(users).set({ archivedAt: null }).where(eq(users.id, ADMIN_B))
    expect((await activeAdminIds(db)).sort()).toEqual([ADMIN_A, ADMIN_B].sort())
    await expect409(resolve())
  })

  it('isolateSoleAdmin archives every other active ADMIN; restore() reactivates exactly those', async () => {
    const before = (await activeAdminIds(db)).sort()
    expect(before).toEqual(expect.arrayContaining([ADMIN_A, ADMIN_B]))
    expect(before).not.toContain(ARCHIVED_ADMIN)

    const undo = await isolateSoleAdmin(db, ADMIN_A)
    expect(await activeAdminIds(db)).toEqual([ADMIN_A])

    await undo()
    expect((await activeAdminIds(db)).sort()).toEqual(before)
    const [archived] = await db
      .select({ archivedAt: users.archivedAt })
      .from(users)
      .where(eq(users.id, ARCHIVED_ADMIN))
    expect(archived?.archivedAt).not.toBeNull()
  })

  it('holds the admin row FOR SHARE until commit: a concurrent UPDATE of that row waits', async () => {
    restore = await isolateSoleAdmin(db, ADMIN_A)
    const other = await pool.connect()
    try {
      await db.transaction(async (tx) => {
        await resolveSoleAdmin(tx)
        await other.query(`SET lock_timeout = '300ms'`)
        const blocked = await other
          .query(`UPDATE users SET wallet_usdt_erc20 = wallet_usdt_erc20 WHERE id = $1`, [ADMIN_A])
          .then(
            () => null,
            (e: { code?: string }) => e.code,
          )
        expect(blocked).toBe('55P03') // lock_not_available
      })
      // After commit the same UPDATE goes through.
      const ok = await other.query(
        `UPDATE users SET wallet_usdt_erc20 = wallet_usdt_erc20 WHERE id = $1`,
        [ADMIN_A],
      )
      expect(ok.rowCount).toBe(1)
    } finally {
      await other.query(`RESET lock_timeout`)
      other.release()
    }
  })
})
