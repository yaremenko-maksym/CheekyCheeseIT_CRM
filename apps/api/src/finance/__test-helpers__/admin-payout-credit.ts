import { and, eq, isNull, sql } from 'drizzle-orm'

import { transactions } from '../../database/schema'
import type { DrizzleTx } from '../../database/types'

/**
 * TEST-ONLY (company-account removal S2, D9). Total of the PAID `PAYOUT_CONFIRMED` rows credited
 * to `adminId`: after S2 a settled payout lands here instead of on the company account, so
 * integration specs that used to watch the company balance add this figure to it.
 */
export async function adminPayoutCredit(
  db: Pick<DrizzleTx, 'select'>,
  adminId: string,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${transactions.amount}), 0)` })
    .from(transactions)
    .where(
      and(
        eq(transactions.type, 'PAYOUT_CONFIRMED'),
        eq(transactions.status, 'PAID'),
        eq(transactions.receiverId, adminId),
        isNull(transactions.deletedAt),
      ),
    )
  return parseFloat(row?.total ?? '0')
}
