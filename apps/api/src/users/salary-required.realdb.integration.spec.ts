/**
 * Monthly salary required for JUNIOR / HR (owner decision) — layer 2 on real Postgres.
 *
 * `updateUserRow` refuses in two layers: a check against the row the caller read, and a
 * predicate inside the UPDATE that Postgres evaluates against the committed row. The unit specs
 * prove the check and the predicate's SQL text; only a real database proves the predicate holds
 * when the read is stale (a concurrent write landed between the read and this UPDATE). Each case
 * reads the row back: a refusal is only worth anything if nothing was written.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())` — SKIPPED without DATABASE_URL; a
 * set-but-unusable DATABASE_URL fails `beforeAll` loudly.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import * as schema from '../database/schema'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import type { EntitlementSnapshot } from './archived-entitlement'
import { updateUserRow } from './user-write.util'

// Fixed ids, namespaced to this spec (`5a1a…` = "salary").
const USER_ID = '5a1a0000-0000-4000-aa00-000000000001'
const ALL_IDS = [USER_ID]

let pool: Pool | undefined
let dbSvc: DatabaseService | undefined

const db = () => (dbSvc as DatabaseService).db

async function seed(role: 'SENIOR' | 'JUNIOR' | 'HR', monthlySalary: string | null) {
  await db().delete(users).where(inArray(users.id, ALL_IDS))
  await db()
    .insert(users)
    .values({
      id: USER_ID,
      email: 'salreq-user@test.spec',
      displayName: 'Salary Rule User',
      role,
      googleId: `g-${USER_ID}`,
      monthlySalary,
    })
}

async function stored() {
  const [row] = await db()
    .select({ role: users.role, monthlySalary: users.monthlySalary })
    .from(users)
    .where(eq(users.id, USER_ID))
  return row
}

/** What the caller read before a concurrent write changed the row. */
const stale = (role: string, monthlySalary: string | null) =>
  ({ archivedAt: null, role, monthlySalary }) as EntitlementSnapshot

async function attempt(existing: EntitlementSnapshot, set: Record<string, unknown>) {
  return updateUserRow(db(), USER_ID, existing, set).catch(
    (e: unknown) => e as { response?: { code?: string }; status?: number },
  )
}

describe.skipIf(!hasDatabaseUrl())('monthly salary required for JUNIOR / HR (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'users', column: 'monthly_salary' },
      { table: 'users', column: 'archived_at' },
    ])
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    dbSvc = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(dbSvc, { pool, db: drizzle(pool, { schema }) })
  })

  beforeEach(async () => {
    await db().delete(users).where(inArray(users.id, ALL_IDS))
  })

  afterAll(async () => {
    if (dbSvc) await db().delete(users).where(inArray(users.id, ALL_IDS))
    if (pool) await pool.end()
  })

  it('refuses a salary clear read as a SENIOR when the committed row is a paid HR', async () => {
    await seed('HR', '900.00')
    const err = await attempt(stale('SENIOR', '900.00'), { monthlySalary: null })
    expect(err).toMatchObject({ status: 400, response: { code: 'MONTHLY_SALARY_REQUIRED' } })
    expect(await stored()).toEqual({ role: 'HR', monthlySalary: '900.00' })
  })

  it('refuses a role change to HR read as paid when the committed salary was cleared', async () => {
    await seed('JUNIOR', null)
    const err = await attempt(stale('JUNIOR', '900.00'), { role: 'HR' })
    expect(err).toMatchObject({ status: 400, response: { code: 'MONTHLY_SALARY_REQUIRED' } })
    expect(await stored()).toEqual({ role: 'JUNIOR', monthlySalary: null })
  })

  it('lets a legacy HR without a salary resubmit its form unchanged', async () => {
    await seed('HR', null)
    const row = await attempt(stale('HR', null), {
      role: 'HR',
      monthlySalary: null,
      displayName: 'Renamed',
    })
    expect(row).toMatchObject({ id: USER_ID, role: 'HR', displayName: 'Renamed' })
    expect(await stored()).toEqual({ role: 'HR', monthlySalary: null })
  })

  it('writes a role change to JUNIOR when the committed row still holds a salary', async () => {
    await seed('SENIOR', '700.00')
    const row = await attempt(stale('SENIOR', '700.00'), { role: 'JUNIOR' })
    expect(row).toMatchObject({ id: USER_ID, role: 'JUNIOR' })
    expect(await stored()).toEqual({ role: 'JUNIOR', monthlySalary: '700.00' })
  })

  // QA-L-2: a legacy JUNIOR / HR without a salary may keep it missing, but not change it to
  // another missing value. `/users/:id/salary` and `PATCH /users/:id` both write through updateUserRow.
  it.each([
    ['NULL -> 0, caught by the pre-check', 'JUNIOR', null, null, '0'],
    ['NULL -> 0 read as 0.00, caught by the UPDATE WHERE', 'HR', null, '0.00', '0'],
    ['0.00 -> NULL, caught by the pre-check', 'JUNIOR', '0.00', '0.00', null],
  ] as const)('QA-L-2: refuses %s, row untouched', async (_l, role, committed, read, written) => {
    await seed(role, committed)
    const err = await attempt(stale(role, read), { monthlySalary: written })
    expect(err).toMatchObject({ status: 400, response: { code: 'MONTHLY_SALARY_REQUIRED' } })
    expect(await stored()).toEqual({ role, monthlySalary: committed })
  })
})
