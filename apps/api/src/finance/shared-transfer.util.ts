import { and, inArray, isNull, ne } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import { namedTransferHash, namesTransferIn } from './onchain-tx'

/** The records booked with their own proof. `PAYOUT_CONFIRMED` only copies its payout's hash. */
const BOOKED_TYPES = [
  'ADMIN_INCOME',
  'SENIOR_INCOME',
  'DROP_INCOME',
  'PAYOUT',
  'PAYOUT_DROP',
  'SALARY',
  'COMPANY_DEPOSIT',
  'EXPENSE',
  'ADMIN_TRANSFER',
  'MANAGER_PAYOUT',
] as const

type NamingRow = Pick<typeof transactions.$inferSelect, 'id' | 'txHash' | 'receiptExternalUrl'>

interface IncomeRow {
  type: string
  projectId: string | null
  receiverId: string | null
  managerId: string | null
  receiver: { role: string } | null
}

interface BookedRow extends IncomeRow {
  fundingSource: string | null
  payoutRequestId: string | null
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
 * A share the admin owed to a senior or a drop and paid. A SENIOR_INCOME is such a share when it
 * has a funding source, and an income when it has none.
 */
const isPaidShare = (row: BookedRow) =>
  row.type === 'PAYOUT_DROP' || (row.type === 'SENIOR_INCOME' && row.fundingSource !== null)

const isIncome = (row: BookedRow) =>
  ['ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME'].includes(row.type) && !isPaidShare(row)

const isOwnPayout = (a: BookedRow, b: BookedRow) =>
  a.payoutRequestId !== null &&
  a.payoutRequestId === b.payoutRequestId &&
  isIncome(a) !== isIncome(b)

/** The two records normally stand on one transfer. The last case is one receipt split by category. */
const isNormalPair = (a: BookedRow, b: BookedRow) =>
  areSharesOfOneProject(a, b) ||
  isOwnPayout(a, b) ||
  (isPaidShare(a) && isPaidShare(b)) ||
  (a.type === 'EXPENSE' && b.type === 'EXPENSE')

/**
 * Which of `rows` name an on-chain transfer that another live record names too, whatever the kinds.
 * One pair outside the four cases of `isNormalPair` marks every record on the transfer. Reads all
 * records on those transfers: `rows` may be a filtered list.
 */
export async function sharedTransferIds(
  db: DatabaseService['db'],
  rows: NamingRow[],
): Promise<Set<string>> {
  const hashes = new Set(rows.map(namedTransferHash).filter((hash) => hash !== null))
  if (hashes.size === 0) return new Set()

  const named = await db.query.transactions.findMany({
    where: and(
      inArray(transactions.type, [...BOOKED_TYPES]),
      isNull(transactions.deletedAt),
      ne(transactions.status, 'REJECTED'),
      namesTransferIn([...hashes]),
    ),
    columns: {
      id: true,
      type: true,
      projectId: true,
      fundingSource: true,
      receiverId: true,
      managerId: true,
      payoutRequestId: true,
      txHash: true,
      receiptExternalUrl: true,
    },
    with: { receiver: { columns: { role: true } } },
  })
  const byHash = new Map<string | null, typeof named>()
  for (const row of named) {
    const hash = namedTransferHash(row)
    const group = byHash.get(hash)
    if (group) group.push(row)
    else byHash.set(hash, [row])
  }

  const shared = new Set<string>()
  for (const group of byHash.values()) {
    if (group.every((a, i) => group.slice(i + 1).every((b) => isNormalPair(a, b)))) continue
    for (const row of group) shared.add(row.id)
  }
  return shared
}
