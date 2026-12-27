import { and, inArray, isNull, ne } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import { namedTransferHash, namesTransferIn } from './onchain-tx'

const INCOME_TYPES = ['ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME'] as const
/** Every other record booked with its own proof. `PAYOUT_CONFIRMED` only copies its payout's hash. */
const OTHER_TYPES = [
  'PAYOUT',
  'PAYOUT_DROP',
  'SALARY',
  'COMPANY_DEPOSIT',
  'EXPENSE',
  'ADMIN_TRANSFER',
  'MANAGER_PAYOUT',
] as const

/**
 * An owed share the admin paid is one kind for a senior and a drop: one transfer may pay several.
 * A SENIOR_INCOME is such a share when it has a funding source, and an income when it has none.
 */
const kindOf = (row: { type: string; fundingSource: string | null }) =>
  row.type === 'PAYOUT_DROP' || (row.type === 'SENIOR_INCOME' && row.fundingSource)
    ? 'PAID_SHARE'
    : row.type

/** These never claim their transfer, so beside a record of another kind only the mark shows it. */
const NEVER_CLAIMS = ['EXPENSE', 'ADMIN_TRANSFER', 'MANAGER_PAYOUT', 'PAID_SHARE']

const isIncome = (row: { type: string; fundingSource: string | null }) =>
  (INCOME_TYPES as readonly string[]).includes(kindOf(row))

type NamingRow = Pick<typeof transactions.$inferSelect, 'id' | 'txHash' | 'receiptExternalUrl'>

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
 * Which of `rows` name an on-chain transfer that another live record names too. One of them is an
 * income, or a record that never claims stands beside another kind. Left out: an income with its own
 * payout, the normal pair above, and owed shares paid together. Reads every record on those
 * transfers: `rows` may be a filtered list.
 */
export async function sharedTransferIds(
  db: DatabaseService['db'],
  rows: NamingRow[],
): Promise<Set<string>> {
  const hashes = new Set(rows.map(namedTransferHash).filter((hash) => hash !== null))
  if (hashes.size === 0) return new Set()

  const named = await db.query.transactions.findMany({
    where: and(
      inArray(transactions.type, [...INCOME_TYPES, ...OTHER_TYPES]),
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
    const incomes = group.filter(isIncome)
    const requests = new Set(incomes.map((row) => row.payoutRequestId).filter((id) => id !== null))
    const rest = group.filter(
      (row) => isIncome(row) || row.payoutRequestId === null || !requests.has(row.payoutRequestId),
    )
    const [first, second] = rest
    const kinds = new Set(group.map(kindOf))
    const unclaimed = kinds.size > 1 && NEVER_CLAIMS.some((kind) => kinds.has(kind))
    if ((incomes.length === 0 && !unclaimed) || !first || !second) continue
    if (rest.length === 2 && areSharesOfOneProject(first, second)) continue
    for (const row of rest) shared.add(row.id)
  }
  return shared
}
