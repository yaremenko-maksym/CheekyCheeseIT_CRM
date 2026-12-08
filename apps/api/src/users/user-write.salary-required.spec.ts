/**
 * Owner decision 2026-12-08: every JUNIOR and HR has a monthly salary. `updateUserRow` is the one
 * write path for role and salary (`changeRole`, `adminUpdateUser`, `changeSalary`), so the rule is
 * checked there in two layers, like the archival refusal: against the pre-read row, and again in the
 * statement against the committed row. The real-DB outcome is in
 * `salary-required.realdb.integration.spec.ts`; this pins the refusals, the predicates and the miss
 * split, which the mutation gate can see.
 */
import { describe, expect, it } from 'vitest'

import { PgDialect } from 'drizzle-orm/pg-core'

import { updateUserRow } from './user-write.util'

type Db = Parameters<typeof updateUserRow>[0]
type Existing = Parameters<typeof updateUserRow>[2]

function capture(rows: unknown[] = [{ id: 'u1' }]) {
  let where: unknown
  let updates = 0
  const db = {
    update: () => {
      updates += 1
      return {
        set: () => ({
          where: (c: unknown) => {
            where = c
            return { returning: async () => rows }
          },
        }),
      }
    },
  } as unknown as Db
  return { db, where: () => where, updates: () => updates }
}

const query = (condition: unknown) => new PgDialect().sqlToQuery(condition as never)

const row = (role: string, monthlySalary: string | null): Existing =>
  ({ archivedAt: null, role, monthlySalary }) as Existing

async function refusal(existing: Existing, set: Record<string, unknown>) {
  const { db, updates } = capture()
  const err = await updateUserRow(db, 'u1', existing, set).catch(
    (e: unknown) => e as { response?: { code?: string }; status?: number },
  )
  return { err, updates: updates() }
}

describe('updateUserRow — a JUNIOR / HR keeps a monthly salary', () => {
  it.each(['JUNIOR', 'HR'])(
    'refuses a role change to %s when no salary is stored',
    async (role) => {
      const { err, updates } = await refusal(row('SENIOR', null), { role })
      expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
      expect(err?.status).toBe(400)
      expect(updates).toBe(0)
    },
  )

  it('refuses a role change between JUNIOR and HR of a legacy user with no salary', async () => {
    const { err } = await refusal(row('JUNIOR', null), { role: 'HR' })
    expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
  })

  it('refuses a role change to JUNIOR that also clears the salary', async () => {
    const { err } = await refusal(row('SENIOR', '900.00'), { role: 'JUNIOR', monthlySalary: null })
    expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
  })

  it.each([null, '0', 0])('refuses setting a JUNIOR salary to %s', async (monthlySalary) => {
    const { err, updates } = await refusal(row('JUNIOR', '900.00'), { monthlySalary })
    expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
    expect(updates).toBe(0)
  })

  it('refuses clearing an HR salary on a whole-form resubmit with the same role', async () => {
    const { err } = await refusal(row('HR', '700'), { role: 'HR', monthlySalary: null, phone: 'x' })
    expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
  })

  it('allows a role change to HR when a salary is stored', async () => {
    const { err, updates } = await refusal(row('SENIOR', '800.00'), { role: 'HR' })
    expect(err).toEqual({ id: 'u1' })
    expect(updates).toBe(1)
  })

  it('allows a role change to JUNIOR that sets a salary in the same write', async () => {
    const { err } = await refusal(row('SENIOR', null), { role: 'JUNIOR', monthlySalary: '500' })
    expect(err).toEqual({ id: 'u1' })
  })

  it('allows a salary change of a JUNIOR to another positive amount', async () => {
    const { err } = await refusal(row('JUNIOR', '500'), { monthlySalary: '650' })
    expect(err).toEqual({ id: 'u1' })
  })

  it('allows clearing the salary of a SENIOR', async () => {
    const { err } = await refusal(row('SENIOR', '500'), { monthlySalary: null })
    expect(err).toEqual({ id: 'u1' })
  })

  it('allows an untouched-salary edit of a legacy JUNIOR with no salary', async () => {
    expect((await refusal(row('JUNIOR', null), { phone: '+380' })).err).toEqual({ id: 'u1' })
    // the edit form resubmits role and the (empty) salary unchanged
    const resubmit = { role: 'JUNIOR', monthlySalary: null, phone: '+380' }
    expect((await refusal(row('JUNIOR', null), resubmit)).err).toEqual({ id: 'u1' })
    expect((await refusal(row('HR', '0.00'), { monthlySalary: 0 })).err).toEqual({ id: 'u1' })
  })

  it.each([
    ['NULL -> 0', row('JUNIOR', null), { monthlySalary: '0' }],
    ['NULL -> 0 on a whole-form resubmit', row('HR', null), { role: 'HR', monthlySalary: '0' }],
    ['0.00 -> NULL', row('HR', '0.00'), { monthlySalary: null }],
  ])(
    'QA-L-2: refuses a legacy JUNIOR / HR salary write %s, row untouched',
    async (_n, existing, set) => {
      const { err, updates } = await refusal(existing, set)
      expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
      expect(err?.status).toBe(400)
      expect(updates).toBe(0)
    },
  )

  it('checks nothing for a write whose row snapshot carries no role (share writers)', async () => {
    const { err } = await refusal({ archivedAt: null } as Existing, { seniorSharePercent: 30 })
    expect(err).toEqual({ id: 'u1' })
  })
})

describe('updateUserRow — the salary rule is re-checked in the statement', () => {
  it('a role write to JUNIOR without a salary requires the committed row to keep the role or have a salary', async () => {
    const { db, where } = capture()
    await updateUserRow(db, 'u1', row('SENIOR', '900'), { role: 'JUNIOR' })
    const q = query(where())
    expect(q.sql).toContain('"role" = $')
    expect(q.sql).toContain('"monthly_salary" > $')
    expect(q.sql).toContain(' or ')
    expect(q.params).toContain('JUNIOR')
    expect(q.params).toContain('0')
  })

  it('a resubmit that keeps an HR without a salary requires the committed row to still be one', async () => {
    const { db, where } = capture()
    await updateUserRow(db, 'u1', row('HR', null), { role: 'HR', monthlySalary: null })
    const q = query(where())
    expect(q.sql).toContain('"role" = $')
    // QA-L-2: the committed salary must still be exactly the one written (NULL), not merely "missing".
    expect(q.sql).toMatch(/"monthly_salary" is not distinct from \$\d+::numeric/)
    expect(q.sql).not.toContain(' or ')
    expect(q.params).toContain('HR')
    expect(q.params).toContain(null)
  })

  it('a salary clear without a role requires the committed row not to be a JUNIOR / HR with a salary', async () => {
    const { db, where } = capture()
    await updateUserRow(db, 'u1', row('SENIOR', '500'), { monthlySalary: null })
    const q = query(where())
    expect(q.sql).toContain('"role" not in (')
    expect(q.sql).toMatch(/"monthly_salary" is not distinct from \$\d+::numeric/)
    expect(q.params).toEqual(expect.arrayContaining(['JUNIOR', 'HR']))
  })

  it('a stored 0 kept as 0 requires the committed salary to still be that written 0, not NULL', async () => {
    const { db, where } = capture()
    await updateUserRow(db, 'u1', row('HR', '0.00'), { monthlySalary: '0' })
    const q = query(where())
    expect(q.sql).toMatch(/"monthly_salary" is not distinct from \$\d+::numeric/)
    expect(q.params).toContain('0')
    expect(q.params).not.toContain(null)
  })

  it.each([
    ['a role write to a role without the rule', row('JUNIOR', '500'), { role: 'SENIOR' }],
    ['a role write that brings a salary', row('SENIOR', null), { role: 'HR', monthlySalary: '1' }],
    ['a salary write with a positive amount', row('JUNIOR', '1'), { monthlySalary: '2' }],
    ['a write touching neither', row('JUNIOR', null), { phone: '+380' }],
  ])('attaches no salary predicate to %s', async (_name, existing, set) => {
    const { db, where } = capture()
    await updateUserRow(db, 'u1', existing, set)
    const sqlText = query(where()).sql
    expect(sqlText).not.toContain('monthly_salary')
    expect(sqlText).not.toContain('"role"')
  })

  function missed(current: {
    archivedAt: Date | null
    role: string
    monthlySalary: string | null
  }) {
    return {
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
      select: () => ({ from: () => ({ where: async () => [current] }) }),
    } as unknown as Db
  }

  const missErr = (current: Parameters<typeof missed>[0], existing: Existing, set: object) =>
    updateUserRow(missed(current), 'u1', existing, { ...set }).catch(
      (e: unknown) => e as { response?: { code?: string }; status?: number },
    )

  it('reads a miss on a row whose salary was cleared since the read as a 400', async () => {
    const current = { archivedAt: null, role: 'SENIOR', monthlySalary: null }
    const err = await missErr(current, row('SENIOR', '900'), { role: 'JUNIOR' })
    expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
    expect(err?.status).toBe(400)
  })

  it('reads a miss on a row that became a paid JUNIOR since the read as a 400', async () => {
    const current = { archivedAt: null, role: 'JUNIOR', monthlySalary: '900' }
    const err = await missErr(current, row('SENIOR', '900'), { monthlySalary: null })
    expect(err?.response?.code).toBe('MONTHLY_SALARY_REQUIRED')
  })

  it('reads a miss on a row that still satisfies the rule as a 404', async () => {
    const current = { archivedAt: null, role: 'SENIOR', monthlySalary: '900' }
    const err = await missErr(current, row('SENIOR', '900'), { role: 'JUNIOR' })
    expect(err?.response?.code).toBe('USER_NOT_FOUND')
    expect(err?.status).toBe(404)
  })

  it('keeps an archival miss as the archived-entitlement refusal', async () => {
    const current = { archivedAt: new Date(), role: 'SENIOR', monthlySalary: null }
    const err = await missErr(current, row('SENIOR', '900'), { role: 'JUNIOR' })
    expect(err?.response?.code).toBe('ENTITLEMENT_TARGET_ARCHIVED')
  })
})
