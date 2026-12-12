import { and, eq, gt, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

import type * as schema from '../database/schema'
import { projects, transactions, transactionTypeEnum, users } from '../database/schema'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
import { PROFIT_TYPE_RULE, typesWithRule } from './profit-layer'

/**
 * Manager-role plan PR 7a (design §5 "Money", §4.4a): the transactions a MANAGER reads. One SQL
 * predicate for the list, the single read and a user's money rows, so the three cannot drift.
 *
 * A row is his only when its stored period is after the cutoff and either
 *   - it carries his manager snapshot and is of a type that is ever profit or cash (an EXPENSE
 *     only with a project or settlement scope), or
 *   - he is its sender or receiver and it is cash (his own payouts, IOUs and transfers).
 * Everything else is hidden: rows up to `LEGACY_LAST_PERIOD_MONTH` (his ADMIN-era rows too),
 * dividends, company deposits, general expenses, HR salaries he paid and other managers' rows.
 * A row of his archived project stays readable (#1615 g3, owner 2026-12-10, supersedes Q1); every
 * cash WRITE adds `projectNotArchived()` itself, so an archived project's row is never written.
 * Both type lists come from `PROFIT_TYPE_RULE`: a type added later stays hidden until it is
 * classified, and a NEVER type is hidden by construction.
 */
export const MANAGER_SNAPSHOT_READ_TYPES = transactionTypeEnum.enumValues.filter(
  (type) => PROFIT_TYPE_RULE[type] !== 'NEVER',
)
export const MANAGER_PARTY_READ_TYPES = typesWithRule('CASH')
/** The expense scopes whose rows carry a manager's profit (design §4.5); GENERAL never does. */
export const MANAGER_READ_EXPENSE_SCOPES = ['PROJECT', 'MANAGER_SETTLEMENT'] as const

/**
 * The row's project is not archived (a row with no project passes). Raw alias, not `${projects.id}`:
 * a relational `findMany` renders every column object with the root table alias, so
 * `projects.archived_at` would become `transactions.archived_at`. Also the claim UPDATEs' clause.
 */
export function projectNotArchived(): SQL {
  return sql`not exists (select 1 from ${projects} ap where ap.id = ${transactions.projectId} and ap.archived_at is not null)`
}

export function managerMoneyScope(managerId: string): SQL {
  return scoped(
    or(
      snapshotBranch(managerId),
      and(
        or(eq(transactions.senderId, managerId), eq(transactions.receiverId, managerId)),
        inArray(transactions.type, MANAGER_PARTY_READ_TYPES),
      ),
    ),
  )
}

/**
 * Former partner history (design 2026-12-12 §5.1): what a MANAGER READS in the transactions list and
 * the single read. A former partner (`isFormerPartner`) also reads every row up to
 * `LEGACY_LAST_PERIOD_MONTH`, any type and any party: everything he saw as an ADMIN. READ ONLY:
 * every write path keeps `managerMoneyScope` (and its own guards), so a pre-cutoff row is never his
 * to pay, edit, delete or attach to.
 */
export function managerReadScope(managerId: string, formerPartner: boolean): SQL {
  if (!formerPartner) return managerMoneyScope(managerId)
  return or(
    managerMoneyScope(managerId),
    lte(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH),
  ) as SQL
}

/**
 * The flag of `managerReadScope`: a MANAGER who was an ADMIN partner until `users.admin_until`.
 * Read from the server-side user row, never from the request; no row or a null date is false.
 */
export async function isFormerPartner(
  db: NodePgDatabase<typeof schema>,
  userId: string,
): Promise<boolean> {
  const rows = await db
    .select({ adminUntil: users.adminUntil })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.role, 'MANAGER')))
    .limit(1)
  return rows[0]?.adminUntil != null
}

/**
 * Owner decision A2 (2026-12-06): the rows of ANOTHER user a MANAGER reads on that user's profile
 * are the snapshot branch of `managerMoneyScope` only, never his own party cash: his rows carry no
 * counterparties, so a party branch here would tell him who received his own payouts.
 */
export function managerSnapshotScope(managerId: string): SQL {
  return scoped(snapshotBranch(managerId))
}

function snapshotBranch(managerId: string): SQL | undefined {
  return and(
    eq(transactions.managerId, managerId),
    inArray(transactions.type, MANAGER_SNAPSHOT_READ_TYPES),
    or(
      ne(transactions.type, 'EXPENSE'),
      inArray(transactions.expenseScope, [...MANAGER_READ_EXPENSE_SCOPES]),
    ),
  )
}

/** The cutoff every MANAGER money read carries; archived projects included (#1615 g3). */
function scoped(rows: SQL | undefined): SQL {
  return and(gt(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH), rows) as SQL
}
