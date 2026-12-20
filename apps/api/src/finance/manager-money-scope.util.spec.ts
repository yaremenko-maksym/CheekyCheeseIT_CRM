/**
 * Manager-role plan PR 7a (AC 4, AC 5): the MANAGER money read predicate, pinned as SQL text and
 * bound parameters. The real rows are proven by `manager-money-read.rbac.integration.spec.ts`;
 * this spec is what the mutation gate can see (`mutation-gate-integration-specs.md`).
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { describe, expect, it, vi } from 'vitest'
import type * as schema from '../database/schema'
import { users } from '../database/schema'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import {
  MANAGER_PARTY_READ_TYPES,
  MANAGER_READ_EXPENSE_SCOPES,
  MANAGER_SNAPSHOT_READ_TYPES,
  isFormerPartner,
  managerMoneyScope,
  managerPayableSalaryScope,
  managerReadScope,
  managerSnapshotScope,
  managerWriteScope,
  projectNotArchived,
} from './manager-money-scope.util'

const MGR = 'mgr-1'

// Former partner history (design 2026-12-12 §5.1): read-only, never used by a write path.
describe('managerReadScope', () => {
  it('a manager who was never a partner reads his write scope (the salaries he may pay included) and the salaries he paid', () => {
    const write = compileWhere(managerWriteScope(MGR))
    const { sql, params } = compileWhere(managerReadScope(MGR, false))
    expect(sql).toContain(write.sql)
    expect(sql).toContain(`"transactions"."sender_id" = $`)
    expect(params.slice(0, write.params.length)).toEqual(write.params)
    expect(sql).not.toContain('"transactions"."period_month" <=')
  })

  it('a former partner also reads every row up to the cutoff, OR-ed to his own read scope', () => {
    const own = compileWhere(managerReadScope(MGR, false))
    const { sql, params } = compileWhere(managerReadScope(MGR, true))
    expect(params).toEqual([...own.params, '2026-11'])
    expect(sql).toContain(`(${own.sql} or "transactions"."period_month" <= $${params.length})`)
  })

  it('the paid branch is a post-cutoff SALARY he sent, never another type', () => {
    const { sql } = compileWhere(managerReadScope(MGR, false))
    expect(sql).toMatch(
      /"transactions"\."type" = \$\d+ and "transactions"\."sender_id" = \$\d+ and "transactions"\."period_month" > \$\d+/,
    )
  })

  it.each([false, true])(
    'D-READ: a post-cutoff SALARY whose PAY audit entry names him as the paying manager (formerPartner %s)',
    (formerPartner) => {
      const { sql, params } = compileWhere(managerReadScope(MGR, formerPartner))
      const match = sql.match(
        /"transactions"\."type" = \$(\d+) and "transactions"\."period_month" > \$(\d+) and exists \(select 1 from "transaction_audit_log" pm where pm\.target_id = "transactions"\."id" and pm\.action = 'PAY' and pm\.metadata->>'payingManagerId' = \$(\d+)\)/,
      )
      expect(match).not.toBeNull()
      const [, type, period, manager] = match!.map(Number)
      expect(params[type! - 1]).toBe('SALARY')
      expect(params[period! - 1]).toBe('2026-11')
      expect(params[manager! - 1]).toBe(MGR)
    },
  )
})

// Owner 2026-12-20: the whole rule as one text, so no clause can go missing from the pay claim.
describe('managerPayableSalaryScope', () => {
  // Compiled inside the test: a describe-level call runs at collection, outside per-test coverage.
  it('a PENDING, not deleted, post-cutoff SALARY to a live receiver other than him, of his snapshot or to a JUNIOR / HR, on a live project', () => {
    const { sql, params } = compileWhere(managerPayableSalaryScope(MGR))
    expect(sql).toBe(
      '("transactions"."type" = $1 and "transactions"."status" = $2 and "transactions"."deleted_at" is null' +
        ' and "transactions"."period_month" > $3 and "transactions"."receiver_id" <> $4' +
        ' and not exists (select 1 from "users" ra where ra.id = "transactions"."receiver_id" and ra.archived_at is not null)' +
        ' and ("transactions"."manager_id" = $5 or exists (select 1 from "users" re where re.id = "transactions"."receiver_id" and re.role in ($6, $7)))' +
        ` and ${compileWhere(projectNotArchived()).sql})`,
    )
    expect(params).toEqual(['SALARY', 'PENDING', '2026-11', MGR, MGR, 'JUNIOR', 'HR'])
  })
})

describe('managerWriteScope', () => {
  it('is his money scope or the salaries he may pay', () => {
    const { sql, params } = compileWhere(managerWriteScope(MGR))
    const money = compileWhere(managerMoneyScope(MGR))
    const payable = compileWhere(managerPayableSalaryScope(MGR))
    expect(params).toEqual([...money.params, ...payable.params])
    expect(sql.startsWith(`(${money.sql} or `)).toBe(true)
    expect(sql).toContain('re.role in (')
  })
})

describe('isFormerPartner', () => {
  function stubDb(rows: unknown[]) {
    const wheres: unknown[] = []
    const from = vi.fn(() => ({
      where: (where: unknown) => {
        wheres.push(where)
        return { limit: async () => rows }
      },
    }))
    const select = vi.fn((_shape: Record<string, unknown>) => ({ from }))
    return {
      db: { select } as unknown as NodePgDatabase<typeof schema>,
      select,
      from,
      wheres,
    }
  }

  it('true only when the MANAGER row carries admin_until', async () => {
    const { db, select, from, wheres } = stubDb([{ adminUntil: '2026-11-30' }])
    expect(await isFormerPartner(db, MGR)).toBe(true)
    expect(Object.keys(select.mock.calls[0]![0])).toEqual(['adminUntil'])
    expect(from).toHaveBeenCalledWith(users)
    const { sql, params } = compileWhere(wheres[0])
    expect(sql).toMatch(/"users"\."id" = \$1 and "users"\."role" = \$2/)
    expect(params).toEqual([MGR, 'MANAGER'])
  })

  it.each([[[{ adminUntil: null }]], [[]], [[{}]]])('false for %j (fails closed)', async (rows) => {
    expect(await isFormerPartner(stubDb(rows).db, MGR)).toBe(false)
  })
})

describe('managerMoneyScope', () => {
  // Compiled inside each test: a describe-level call runs at collection, outside per-test coverage.
  const compiled = () => compileWhere(managerMoneyScope(MGR))

  it('binds the cutoff, his id for the snapshot and both party columns, and the type lists', () => {
    expect(compiled().params).toEqual([
      '2026-11',
      MGR,
      ...MANAGER_SNAPSHOT_READ_TYPES,
      'EXPENSE',
      ...MANAGER_READ_EXPENSE_SCOPES,
      MGR,
      MGR,
      ...MANAGER_PARTY_READ_TYPES,
    ])
  })

  // #1615 g3 (owner 2026-12-10, supersedes owner Q1): his archived project's rows are readable;
  // the write paths add `projectNotArchived()` themselves (manager-cash-write.policy).
  it('keeps only rows after the cutoff, archived projects included', () => {
    const { sql } = compiled()
    expect(sql).toMatch(/"period_month" > \$1/)
    expect(sql).not.toContain('archived_at')
  })

  it('reads a row by its manager snapshot, never by the project he manages now', () => {
    const { sql } = compiled()
    expect(sql).toMatch(/"manager_id" = \$2/)
    expect(sql).not.toMatch(/"projects"\."manager_id"/)
  })

  it('an EXPENSE only with a project or settlement scope', () => {
    const { sql } = compiled()
    expect(sql).toMatch(/"type" <> \$\d+ or "transactions"\."expense_scope" in/)
  })

  it('his own rows by sender or receiver', () => {
    const { sql } = compiled()
    expect(sql).toMatch(/"sender_id" = \$\d+ or "transactions"\."receiver_id" = \$\d+/)
  })
})

describe('projectNotArchived', () => {
  // The aliased form survives a relational findMany, which renames every column object to the
  // root alias (the integration spec caught `transactions.archived_at`).
  it('renders the aliased not-exists clause the write paths carry', () => {
    expect(compileWhere(projectNotArchived()).sql).toContain(
      'not exists (select 1 from "projects" ap where ap.id = "transactions"."project_id" and ap.archived_at is not null)',
    )
  })
})

describe('manager read type lists', () => {
  it('snapshot types never include a type that is never profit or cash', () => {
    for (const hidden of [
      'DIVIDEND_TO_ADMIN',
      'DIVIDEND_TAX',
      'COMPANY_DEPOSIT',
      'TOV_INCOME',
      'PAYOUT_ADMIN',
      'SENIOR_INCOME_CRYPTO',
    ]) {
      expect(MANAGER_SNAPSHOT_READ_TYPES).not.toContain(hidden)
    }
    expect(MANAGER_SNAPSHOT_READ_TYPES).toEqual(
      expect.arrayContaining([
        'ADMIN_INCOME',
        'SENIOR_INCOME',
        'EXPENSE',
        'SALARY',
        'MANAGER_PAYOUT',
      ]),
    )
  })

  it('party types are the cash types only', () => {
    expect([...MANAGER_PARTY_READ_TYPES].sort()).toEqual(
      [
        'ADMIN_TRANSFER',
        'DROP_PENDING_PAYOUT',
        'MANAGER_PAYOUT',
        'PAYOUT',
        'PAYOUT_CONFIRMED',
        'PAYOUT_DROP',
        'SENIOR_PAID',
        'SENIOR_PENDING_PAYOUT',
      ].sort(),
    )
  })

  it('general expenses are never a manager scope', () => {
    expect(MANAGER_READ_EXPENSE_SCOPES).toEqual(['PROJECT', 'MANAGER_SETTLEMENT'])
  })
})

// Owner decision A2 (2026-12-06): another user's rows on his profile are the snapshot branch only.
describe('managerSnapshotScope', () => {
  const compiled = () => compileWhere(managerSnapshotScope(MGR))

  it('binds the cutoff, his id for the snapshot and the type lists, and no party column', () => {
    expect(compiled().params).toEqual([
      '2026-11',
      MGR,
      ...MANAGER_SNAPSHOT_READ_TYPES,
      'EXPENSE',
      ...MANAGER_READ_EXPENSE_SCOPES,
    ])
    expect(compiled().sql).not.toMatch(/sender_id|receiver_id/)
  })

  it('keeps the cutoff of the money scope, archived projects included (#1615 g3)', () => {
    const { sql } = compiled()
    expect(sql).toMatch(/"period_month" > \$1/)
    expect(sql).not.toContain('archived_at')
    expect(sql).toMatch(/"manager_id" = \$2/)
    expect(sql).toMatch(/"type" <> \$\d+ or "transactions"\."expense_scope" in/)
  })
})
