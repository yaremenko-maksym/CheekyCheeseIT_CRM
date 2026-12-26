import { eq, inArray, isNotNull, or, sql, type SQLWrapper } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { nonDeletedTransactions, pendingObligations, users } from '../database/schema'
import type { DropAggregateRow } from './drop-distribution.util'
import type { HoldingRow } from './holding'

/**
 * One or more ledger rows that every figure of `SummaryService.getSummary` treats alike. `amount`
 * is their exact sum, `count` their number, `txDate` a date inside their common month.
 */
export interface SummaryLedgerRow extends HoldingRow, DropAggregateRow {
  currency: string
  periodMonth: string
  /** The row closes an obligation, so its gross is already counted as another income (C4). */
  closesObligation: boolean
  count: number
}

/**
 * The rows `getSummary` reads, folded in the database (backlog 368): the history stays there.
 *
 * Folding moves no cent. Only USD and USDT rows are folded: their conversion to USD is the
 * identity and `amount` has the 6 decimals of `MONEY_SCALE`, so the rounded sum of the rows is the
 * sum of the rounded rows. Any other currency is priced at the rate of the row's own day and
 * rounded per row, so such a row keeps its `id` and comes back alone. So does a row without a date:
 * `transactionBusinessMonth` refuses it by its id.
 *
 * The money rules stay in TypeScript (`countsForHolding`, `countsForDropAggregate`, the income
 * set). A new rule that reads another column must add it to the keys here.
 */
export async function readSummaryLedger(db: DatabaseService['db']): Promise<SummaryLedgerRow[]> {
  const tx = nonDeletedTransactions
  // Balances are shown for partners and drops only; any other party would split the groups.
  const balanceHolders = db
    .select({ id: users.id })
    .from(users)
    .where(or(inArray(users.role, ['ADMIN', 'DROP']), isNotNull(users.adminUntil)))
  const party = (column: SQLWrapper) =>
    sql<string | null>`case when ${column} in ${balanceHolders} then ${column} end`
  const closing = db
    .select({ id: pendingObligations.closingTransactionId })
    .from(pendingObligations)
    .where(isNotNull(pendingObligations.closingTransactionId))

  const row = db
    .select({
      id: sql<string>`case when ${tx.currency} in ('USD', 'USDT') and ${tx.txDate} is not null then '' else ${tx.id}::text end`.as(
        'row_id',
      ),
      type: tx.type,
      status: tx.status,
      currency: tx.currency,
      fundingSource: tx.fundingSource,
      periodMonth: tx.periodMonth,
      senderId: party(tx.senderId).as('sender'),
      receiverId: party(tx.receiverId).as('receiver'),
      closesObligation: sql<boolean>`${tx.id} in ${closing}`.as('closes_obligation'),
      // The UTC month, as in `transactionBusinessMonth`.
      month: sql`date_trunc('month', ${tx.txDate} at time zone 'UTC')`.as('month'),
      amount: tx.amount,
      txDate: tx.txDate,
    })
    .from(tx)
    .where(
      or(
        eq(tx.status, 'PAID'),
        // The unpaid rows of `computeDropAggregate`.
        inArray(tx.type, ['DROP_INCOME', 'PAYOUT', 'DROP_PENDING_PAYOUT']),
      ),
    )
    .as('ledger_row')

  const key = {
    id: row.id,
    type: row.type,
    status: row.status,
    currency: row.currency,
    fundingSource: row.fundingSource,
    periodMonth: row.periodMonth,
    senderId: row.senderId,
    receiverId: row.receiverId,
    closesObligation: row.closesObligation,
  }
  return db
    .select({
      ...key,
      amount: sql<string>`sum(${row.amount})`,
      count: sql<number>`count(*)::int`,
      txDate: sql<Date>`min(${row.txDate})`.mapWith(tx.txDate),
    })
    .from(row)
    .groupBy(...Object.values(key), row.month)
}
