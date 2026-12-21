import { MANAGER_SALARY_RECEIVER_ROLES } from '@crm/shared'
import { and, eq, gt, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

import type * as schema from '../database/schema'
import {
  projects,
  transactionAuditLog,
  transactions,
  transactionTypeEnum,
  users,
} from '../database/schema'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
import { PROFIT_TYPE_RULE, typesWithRule } from './profit-layer'

/**
 * Manager-role plan PR 7a (design §5 "Money", §4.4a): the transactions that are a MANAGER's money.
 * One SQL predicate behind his write paths and his read scope (`managerReadScope`), so they cannot drift.
 *
 * A row is his only when its stored period is after the cutoff and either
 *   - it carries his manager snapshot and is of a type that is ever profit or cash (an EXPENSE
 *     only with a project or settlement scope), or
 *   - he is its sender or receiver and it is cash (his own payouts, IOUs and transfers).
 * Everything else is hidden: rows up to `LEGACY_LAST_PERIOD_MONTH` (his ADMIN-era rows too),
 * dividends, company deposits, general expenses, salaries he paid (SALARY is not a CASH type) and
 * other managers' rows. This is the WRITE scope; what he READS is `managerReadScope` below, which
 * adds the salaries he may pay (`managerPayableSalaryScope`) and every post-cutoff SALARY he paid.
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
 * the single read. His money scope, plus the PENDING salaries he may pay
 * (`managerPayableSalaryScope`) and the post-cutoff salaries he paid himself: SALARY is not a CASH
 * type, so the party branch of `managerMoneyScope` never shows a salary he sent once it is PAID.
 * A salary someone else paid stays hidden unless it carries his snapshot.
 * A former partner (`isFormerPartner`) also reads every row up to `LEGACY_LAST_PERIOD_MONTH`, any
 * type and any party: everything he saw as an ADMIN. D-READ: also a post-cutoff SALARY he paid with an
 * ADMIN as the payer, found through its PAY audit entry (`metadata.payingManagerId`). READ ONLY: every write path keeps
 * `managerMoneyScope` or `managerWriteScope` (and its own guards), so a pre-cutoff row is never his to pay, edit, delete or
 * attach to.
 */
export function managerReadScope(managerId: string, formerPartner: boolean): SQL {
  const own = or(
    managerWriteScope(managerId),
    and(
      eq(transactions.type, 'SALARY'),
      eq(transactions.senderId, managerId),
      gt(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH),
    ),
    and(
      eq(transactions.type, 'SALARY'),
      gt(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH),
      // Raw alias `pm`, like `projectNotArchived`: composes in a relational read and an id subquery.
      sql`exists (select 1 from ${transactionAuditLog} pm where pm.target_id = ${transactions.id} and pm.action = 'PAY' and pm.metadata->>'payingManagerId' = ${managerId})`,
    ),
  ) as SQL
  if (!formerPartner) return own
  return or(own, lte(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH)) as SQL
}

/**
 * The salaries a MANAGER may pay (owner 2026-12-20, "any employee"; supersedes G4 and D1 of the
 * manager finance parity task): a PENDING, not deleted SALARY after the cutoff whose receiver is not
 * him and not archived, whose own project, if any, is not archived, and which either carries his
 * snapshot (D-PAY-SCOPE: any receiver role) or goes to a JUNIOR or an HR, whatever snapshot it
 * carries. The same rule as `isManagerSalaryPayable`. Pre-cutoff salaries stay ADMIN-paid. The pay
 * keeps the row's snapshot: profit attribution never follows the payer. Raw aliases, like
 * `projectNotArchived`: a relational `findMany` renders a column object with the root alias.
 */
export function managerPayableSalaryScope(managerId: string): SQL {
  return and(
    eq(transactions.type, 'SALARY'),
    eq(transactions.status, 'PENDING'),
    isNull(transactions.deletedAt),
    gt(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH),
    ne(transactions.receiverId, managerId),
    sql`not exists (select 1 from ${users} ra where ra.id = ${transactions.receiverId} and ra.archived_at is not null)`,
    or(
      eq(transactions.managerId, managerId),
      sql`exists (select 1 from ${users} re where re.id = ${transactions.receiverId} and re.role in ${[...MANAGER_SALARY_RECEIVER_ROLES]})`,
    ),
    projectNotArchived(),
  ) as SQL
}

/**
 * The rows a MANAGER's receipt paths may read and claim: his money, or a salary he may pay now. One
 * predicate for the gate (`loadManagerRowFacts`) and the receipt UPDATE (`managerReceiptWriteGuard`),
 * so the gate never admits a row the write refuses. Each adds `projectNotArchived()` itself.
 */
export function managerWriteScope(managerId: string): SQL {
  return or(managerMoneyScope(managerId), managerPayableSalaryScope(managerId)) as SQL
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
