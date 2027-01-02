/**
 * The amount an invoice DOCUMENT states. One rule for the list, the detail, the public verify page
 * and the signature snapshot, so they cannot name different numbers for one document.
 */
import { and, asc, inArray } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { nonDeletedTransactions, type Transaction } from '../database/schema'

export interface DocumentAmount {
  amount: string
  currency: Transaction['currency']
}

/** The sum of the incomes linked to one payout, with every currency they hold (sorted). */
export interface PayoutAggregate extends DocumentAmount {
  currencies: Array<Transaction['currency']>
}

interface SignedAmount {
  amountSnapshot: string | null
  currencySnapshot: string | null
}

/**
 * 1. What the counterparty signed (the snapshot of the active COUNTERPARTY signature).
 * 2. A PAYOUT: the sum of its linked incomes. Its own amount is the payable (BIZ-05), a different
 *    number in a different currency, so without linked incomes the answer is null, not the payable.
 * 3. Any other row: its own amount.
 */
export function documentAmountOf(
  tx: Pick<Transaction, 'type' | 'amount' | 'currency'>,
  counterpartySignature: SignedAmount | undefined,
  payoutAggregate: DocumentAmount | undefined,
): DocumentAmount | null {
  if (counterpartySignature?.amountSnapshot != null) {
    return {
      amount: counterpartySignature.amountSnapshot,
      currency: (counterpartySignature.currencySnapshot ?? tx.currency) as Transaction['currency'],
    }
  }
  if (tx.type === 'PAYOUT') return payoutAggregate ?? null
  return { amount: tx.amount, currency: tx.currency }
}

/**
 * The aggregates `documentAmountOf` needs for these rows, by payout request: one query whatever the
 * row count, none when every row has its amount already. A payout request with no linked income left
 * has no entry.
 */
export async function loadPayoutAggregates(
  db: DatabaseService['db'],
  rows: Array<Pick<Transaction, 'type' | 'payoutRequestId'> & Pick<SignedAmount, 'amountSnapshot'>>,
): Promise<Map<string | null, PayoutAggregate>> {
  const payoutRequestIds = rows
    .filter((row) => row.type === 'PAYOUT' && row.amountSnapshot == null)
    .flatMap((row) => row.payoutRequestId ?? [])
  if (payoutRequestIds.length === 0) return new Map()

  const linkedIncomes = await db
    .select()
    .from(nonDeletedTransactions)
    .where(
      and(
        inArray(nonDeletedTransactions.payoutRequestId, payoutRequestIds),
        // Stryker disable next-line StringLiteral,ArrayDeclaration: a raw Drizzle predicate the mocked harnesses do not run; real SENIOR_INCOME and DROP_INCOME rows cover it in invoice-document-amount.integration.spec.ts and invoice-signature-integrity.integration.spec.ts.
        inArray(nonDeletedTransactions.type, ['SENIOR_INCOME', 'DROP_INCOME']),
      ),
    )
    // A fixed order: the first income names the currency of a mixed batch.
    .orderBy(asc(nonDeletedTransactions.createdAt), asc(nonDeletedTransactions.id))

  const byPayout = new Map<string | null, typeof linkedIncomes>()
  for (const income of linkedIncomes) {
    byPayout.set(income.payoutRequestId, [...(byPayout.get(income.payoutRequestId) ?? []), income])
  }
  return new Map(
    [...byPayout].map(([payoutRequestId, incomes]) => [
      payoutRequestId,
      {
        // parseFloat is display-only here (PDF label, verify, list), never money movement; the drift
        // stays below a cent. `.toFixed(6)`, not `.toString()`: a numeric(18,6) column reads back with
        // six decimals, and this number never makes that round trip.
        amount: incomes.reduce((sum, income) => sum + parseFloat(income.amount), 0).toFixed(6),
        currency: incomes[0]!.currency,
        currencies: [...new Set(incomes.map((income) => income.currency))].sort(),
      },
    ]),
  )
}
