import { and, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import { namedTransferHash } from './onchain-tx'

const INCOME_TYPES = ['ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME'] as const

type NamingRow = Pick<
  typeof transactions.$inferSelect,
  'id' | 'type' | 'txHash' | 'receiptExternalUrl'
>

interface IncomeRow {
  type: string
  projectId: string | null
  receiverId: string | null
  managerId: string | null
  receiver: { role: string } | null
}

/** The row's own snapshot first; the role covers rows older than the snapshot. */
const isManagerShare = (row: IncomeRow) =>
  (row.receiverId !== null && row.receiverId === row.managerId) || row.receiver?.role === 'MANAGER'

/** The admin's and the manager's shares of one project: one client transfer, two incomes. */
export function areSharesOfOneProject(a: IncomeRow, b: IncomeRow): boolean {
  return (
    a.type === 'ADMIN_INCOME' &&
    b.type === 'ADMIN_INCOME' &&
    a.projectId !== null &&
    a.projectId === b.projectId &&
    isManagerShare(a) !== isManagerShare(b)
  )
}

/**
 * Which of `rows` are incomes whose on-chain transfer another live income names too, the normal
 * pair above left out. Reads every income that names something: `rows` may be a filtered list.
 */
export async function sharedTransferIncomeIds(
  db: DatabaseService['db'],
  rows: NamingRow[],
): Promise<Set<string>> {
  const asked = new Set(
    rows
      .filter((row) => (INCOME_TYPES as readonly string[]).includes(row.type))
      .map(namedTransferHash)
      .filter((hash) => hash !== null),
  )
  if (asked.size === 0) return new Set()

  const incomes = await db.query.transactions.findMany({
    where: and(
      inArray(transactions.type, [...INCOME_TYPES]),
      isNull(transactions.deletedAt),
      ne(transactions.status, 'REJECTED'),
      or(isNotNull(transactions.txHash), isNotNull(transactions.receiptExternalUrl)),
    ),
    columns: {
      id: true,
      type: true,
      projectId: true,
      receiverId: true,
      managerId: true,
      txHash: true,
      receiptExternalUrl: true,
    },
    with: { receiver: { columns: { role: true } } },
  })
  const byHash = new Map<string, typeof incomes>()
  for (const income of incomes) {
    const hash = namedTransferHash(income)
    if (hash && asked.has(hash)) byHash.set(hash, [...(byHash.get(hash) ?? []), income])
  }
  const shared = new Set<string>()
  for (const group of byHash.values()) {
    for (const income of group) {
      if (group.some((other) => other.id !== income.id && !areSharesOfOneProject(income, other)))
        shared.add(income.id)
    }
  }
  return shared
}
