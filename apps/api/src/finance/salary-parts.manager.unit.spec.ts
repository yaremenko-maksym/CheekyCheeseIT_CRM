/**
 * Manager-role plan PR 7b, QA-MED-1 + SR-M-4 / CR-M-6 / SO-1: `getSalaryParts` scopes a MANAGER
 * through his list's read predicate `managerReadScope(id, false)` itself (money scope + payable junior
 * salary + post-cutoff salaries he sent; legacy months and other managers' rows excluded; his archived
 * projects stay readable, #1615 g3), never through a hand-made copy. An ADMIN read is unscoped.
 * Split out of `salary-month-gap.unit.spec.ts`, which is already over the file-size limit.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { managerReadScope } from './manager-money-scope.util'

vi.mock('./junior-salary-attribution.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./junior-salary-attribution.util')>()),
  resolveJuniorSalaryAttribution: vi.fn().mockResolvedValue({
    managerId: null,
    managerSharePercent: null,
    managerSharePercentSource: null,
  }),
}))

const MONTH = '2099-12'
const QUERY = { receiverId: '11111111-1111-4111-8111-111111111111', month: MONTH }

function user(role: SessionUser['role']): SessionUser {
  const id = `${role.toLowerCase()}-1`
  return {
    id,
    role,
    displayName: `Test ${role}`,
    email: `${id}@test.com`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
  }
}

function capture(rows: unknown[] = []) {
  const cap: { where?: unknown } = {}
  const db = {
    db: {
      select: () => ({
        from: () => ({
          where: (w: unknown) => {
            cap.where = w
            return { orderBy: async () => rows }
          },
        }),
      }),
    },
  }
  return { cap, svc: makeTransactionsService({ db: db as never }) }
}

describe('getSalaryParts — a MANAGER reads only inside managerMoneyScope (SR-M-4)', () => {
  it('a MANAGER read filters by a sub-select carrying the whole money-scope predicate', async () => {
    const manager = capture()
    await manager.svc.getSalaryParts(user('MANAGER'), QUERY)
    const where = compileWhere(manager.cap.where)

    expect(where.sql).toContain(
      '"non_deleted_transactions"."id" in (select "id" from "transactions"',
    )
    // #1615 g3 (owner 2026-12-10): his archived projects stay readable, so the money-scope branch
    // has no archived clause; the only ones are the G4 junior branch's own (raw aliases ra/jp/ap).
    expect(where.sql.replace(/\b(ra|jp|ap)\.archived_at/g, '')).not.toContain('archived_at')
    expect(where.sql).toContain('"transactions"."manager_id" = ')
    expect(where.sql).toContain('"transactions"."period_month" > ')
    expect(where.params.slice(0, 3)).toEqual(['SALARY', QUERY.receiverId, MONTH])
    expect(where.params).toContain('manager-1')
    expect(where.params).toContain('2026-11')
  })

  // Fix round 1, SR-L-1: the parts list shows his junior's PENDING no-snapshot part his list and
  // pay already admit (`managerJuniorSalaryScope`), so the duplicate-part warning is not blind to it.
  it('a MANAGER read also admits his junior’s payable salary part (G4)', async () => {
    const manager = capture()
    await manager.svc.getSalaryParts(user('MANAGER'), QUERY)
    const where = compileWhere(manager.cap.where)

    expect(where.sql).toContain('"transactions"."manager_id" is null or')
    expect(where.sql).toContain('jm.left_at is null')
    expect(where.sql).toContain("ju.role = 'JUNIOR'")
    expect(where.params).toContain('PENDING')
  })

  // Final fix wave I2: a junior part with no snapshot that he already PAID (sender = him, post-cutoff)
  // is neither money scope (SALARY is not CASH) nor payable junior salary (not PENDING). It must still
  // be listed, or the duplicate-part warning goes blind to it and he pays the month twice. The filter
  // is therefore his list's own read predicate, `managerReadScope(id, false)`, not a narrower copy.
  it('a MANAGER read keeps a junior part he already PAID: the filter is managerReadScope(id, false)', async () => {
    const manager = capture()
    await manager.svc.getSalaryParts(user('MANAGER'), QUERY)
    const where = compileWhere(manager.cap.where)
    const scope = compileWhere(managerReadScope('manager-1', false))
    const unnumbered = (s: string) => s.replace(/\$\d+/g, '$?')

    expect(unnumbered(where.sql)).toContain(unnumbered(scope.sql))
    expect(where.params.slice(3)).toEqual(scope.params)
    expect(unnumbered(where.sql)).toContain(
      '"transactions"."type" = $? and "transactions"."sender_id" = $? and "transactions"."period_month" > $?',
    )
    // Not the former-partner variant: no unbounded pre-cutoff branch.
    expect(unnumbered(where.sql)).not.toContain('"transactions"."period_month" <= $?')
  })

  it('an ADMIN read carries no manager predicate', async () => {
    const admin = capture()
    await admin.svc.getSalaryParts(user('ADMIN'), QUERY)
    const where = compileWhere(admin.cap.where)

    expect(where.sql).not.toContain('manager_id')
    expect(where.sql).not.toContain('archived_at')
    expect(where.params).toEqual(['SALARY', QUERY.receiverId, MONTH])
  })
})

// SR-M-6 (fix round 4): `notes` is free text the MANAGER list and detail blank; this second surface
// blanks it too, while ADMIN keeps it.
describe('getSalaryParts — notes', () => {
  const part = {
    id: 'part-1',
    amount: '100.000000',
    currency: 'USD',
    status: 'PAID',
    salaryOrigin: 'MANUAL',
    txDate: new Date('2027-01-05T00:00:00.000Z'),
    notes: 'advance; withheld for someone',
  }

  it('a MANAGER gets notes: null on every part', async () => {
    const { svc } = capture([part])
    const res = await svc.getSalaryParts(user('MANAGER'), QUERY)
    expect(res.parts).toHaveLength(1)
    expect(res.parts[0]!.notes).toBeNull()
    expect(res.parts[0]!.amount).toBe(100)
  })

  it('an ADMIN keeps the note', async () => {
    const { svc } = capture([part])
    const res = await svc.getSalaryParts(user('ADMIN'), QUERY)
    expect(res.parts[0]!.notes).toBe('advance; withheld for someone')
  })
})
