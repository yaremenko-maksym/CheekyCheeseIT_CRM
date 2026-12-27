/**
 * The transaction list read behind `TransactionsService.findAll`: the rows each role may see, the
 * optional filters and the viewer-scoped mapping. A pure DB read (no service state), kept beside
 * `transaction-read.util` (the single-row read).
 */

import { and, desc, eq, isNull, or, sql, type AnyColumn } from 'drizzle-orm'
import { z } from 'zod'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import { managerPaidRowSql, receiptAttachActorSql } from './manager-cash-write.policy'
import { isFormerPartner, managerReadScope, managerSnapshotScope } from './manager-money-scope.util'
import { sharedTransferIncomeIds } from './shared-transfer.util'
import { mapTx, mapTxsForManagerRead, type TxWithRelations } from './transaction-mapper.util'

export interface TransactionListFilters {
  type?: string
  status?: string
  projectId?: string
  seniorId?: string
  month?: string
  /**
   * task-soft-delete-and-money-audit (AC3). «Показать удалённые» toggle.
   * Default (undefined/false): the list NEVER includes a deleted row, for
   * ANY role — including ADMIN. Only when a privileged caller
   * explicitly passes `true` do deleted rows appear alongside active ones
   * (each still carrying `deletedAt`/`deletedBy`/`deletionReason` so the
   * UI can render them distinctly). A non-privileged caller passing this
   * is silently ignored — deleted rows stay excluded regardless (AC2
   * takes precedence; there is no role check needed here because the
   * filter only ever WIDENS the query, never narrows RBAC).
   */
  includeDeleted?: boolean
  /**
   * Manager-role plan PR 7a: the rows this user is the sender or receiver of. Set only by the
   * server (`UsersController.getUserTransactions`), never from a query string: for a MANAGER
   * the counterparties are stripped, so the client cannot filter on them (item 12). For a
   * MANAGER and another user it reads only his snapshot rows (owner decision A2, 2026-12-06).
   */
  partyUserId?: string
}

export async function listTransactionsForViewer(
  db: DatabaseService['db'],
  currentUser: SessionUser,
  filters?: TransactionListFilters,
) {
  const privileged = currentUser.role === 'ADMIN'
  const showDeleted = privileged && filters?.includeDeleted === true
  // Manager-role plan PR 7a (AC 4, AC 5; design §5 "Money"): a MANAGER reads by the row's own
  // manager snapshot and his own cash rows, scoped in SQL, never by the projects he manages now.
  const isManager = currentUser.role === 'MANAGER'
  // Owner decision A2 (2026-12-06): another user's rows for a MANAGER are that user's rows inside
  // his snapshot scope (`managerSnapshotScope`), both in SQL so no later filter can widen them.
  // A request uuid may be upper case; the session id and stored ids are lower case.
  const partyUserId = filters?.partyUserId?.toLowerCase()
  const seniorId = filters?.seniorId?.toLowerCase()
  const projectId = filters?.projectId?.toLowerCase()
  // An absent filter stays undefined (undefined !== id yields undefined).
  const otherParty = isManager && partyUserId !== currentUser.id ? partyUserId : undefined
  // Former partner history (design 2026-12-12 §5.1): resolved once, server-side; read only.
  const formerPartner = isManager && !otherParty && (await isFormerPartner(db, currentUser.id))
  const managerWhere = otherParty
    ? and(
        isNull(transactions.deletedAt),
        managerSnapshotScope(currentUser.id),
        or(eq(transactions.senderId, otherParty), eq(transactions.receiverId, otherParty)),
      )
    : and(isNull(transactions.deletedAt), managerReadScope(currentUser.id, formerPartner))

  // Backlog 368: leave in the database every row the filters below would drop anyway. They stay
  // the rule (this only narrows the read). A filter comes from the query string: a value that is no
  // uuid or no enum label must match nothing, not fail the cast. Ids keep their type, for the index.
  const isId = (column: AnyColumn, value: string) =>
    z.guid().safeParse(value).success ? eq(column, value) : sql`false`
  const isText = (column: AnyColumn, value: string) => sql`${column}::text = ${value}`
  const hasParty = (id: string) =>
    or(eq(transactions.senderId, id), eq(transactions.receiverId, id))
  const narrowed = and(
    showDeleted ? undefined : isNull(transactions.deletedAt),
    privileged ? undefined : hasParty(currentUser.id),
    partyUserId ? hasParty(partyUserId) : undefined,
    seniorId
      ? or(isId(transactions.senderId, seniorId), isId(transactions.receiverId, seniorId))
      : undefined,
    projectId ? isId(transactions.projectId, projectId) : undefined,
    filters?.type ? isText(transactions.type, filters.type) : undefined,
    filters?.status ? isText(transactions.status, filters.status) : undefined,
    filters?.month ? eq(transactions.salaryMonth, filters.month) : undefined,
  )

  const allTxs = (await db.query.transactions.findMany({
    where: isManager ? managerWhere : narrowed,
    // CR-809-M-6: order by the BUSINESS date, falling back to `created_at`
    // for the rows that predate #809 (and for any type that never carries a
    // `tx_date`). The list renders `txDate ?? createdAt` as "the date" and
    // the client sorts on that, so ordering the server page on `created_at`
    // made the page order disagree with the column the user is reading —
    // a backdated row appeared in the wrong place rather than the wrong
    // month. Same expression as `admin-summary.service`'s active-tx feed, so
    // the two lists agree on what "newest" means.
    //
    // Index note (corrected — CR-L-1). This DOES cost something, and the
    // first version of this comment argued from a false premise: that because
    // the query materialises every row anyway, the ordering is free.
    // Materialising is not sorting. `idx_transactions_active_created_at
    // (created_at) WHERE deleted_at IS NULL` could previously satisfy
    // `ORDER BY created_at DESC` as an ordered index scan with no sort at all;
    // a btree on a bare column cannot serve `coalesce(...)`, so Postgres now
    // adds a real Sort node over the whole non-deleted set.
    //
    // Accepted anyway, for two reasons that do not pretend the cost away:
    //   - an index scan in the WRONG order is not an optimisation. The
    //     business date is what the client sorts and renders by, so
    //     `created_at` order was answering the wrong question cheaply.
    //   - the sort is small beside what this path already does. There is no
    //     LIMIT: the whole non-deleted set is fetched, shipped to Node,
    //     filtered by role and mapped row by row. An in-database O(n log n)
    //     sort over that same n is not the dominant term.
    // Measured, so the claim is not left as an assertion either way: on a
    // seeded scratch DB `EXPLAIN` gives the IDENTICAL plan for both orderings
    // (Seq Scan + Sort), and still a Sort even with `enable_seqscan = off`
    // (the planner takes a Bitmap Heap Scan, which does not preserve order).
    // So the sort-free ordered index scan is available in principle but is
    // not what this table gets today — the regression is real at scale and
    // nil at current volume.
    //
    // If this path ever gains real pagination the calculus flips — a LIMIT
    // lets an ordered index scan stop early, which a Sort node cannot — and
    // the index to add then is
    // `((coalesce(tx_date, created_at)) DESC) WHERE deleted_at IS NULL`.
    // `id` last: rows of one moment keep one order from read to read.
    orderBy: [
      desc(sql`coalesce(${transactions.txDate}, ${transactions.createdAt})`),
      desc(transactions.id),
    ],
    with: {
      // task-counterparty-role-masking: `role` drives ADMIN-party masking in mapTx.
      sender: { columns: { displayName: true, role: true } },
      receiver: { columns: { displayName: true, role: true, archivedAt: true } },
      project: { columns: { name: true, archivedAt: true, managerId: true } },
      // Fix round 5 (SO-1): who bound the receipt, read for a MANAGER only (`isManagerOwnReceipt`).
      ...(isManager ? { receiptDocument: { columns: { uploadedBy: true } } } : {}),
    },
    ...(isManager
      ? {
          extras: {
            receiptAttachActorId: receiptAttachActorSql.as('receipt_attach_actor_id'),
            // D-RECEIPT: his PAY entry on the row (`isManagerOwnReceipt`).
            paidByHim: managerPaidRowSql(currentUser.id).as('paid_by_him'),
          },
        }
      : {}),
  })) as TxWithRelations[]

  let result = allTxs

  // RBAC filtering
  if (currentUser.role === 'SENIOR') {
    // Drop role - phase 3: PAYOUT_CONFIRMED rows live on the admin side of
    // the ledger (manual confirmation step). SENIOR/DROP must not see them
    // for the same reason PAYOUT_ADMIN is filtered out — these rows expose
    // partner attribution that's none of their business.
    result = result.filter(
      (tx) =>
        (tx.senderId === currentUser.id || tx.receiverId === currentUser.id) &&
        tx.type !== 'PAYOUT_ADMIN' &&
        tx.type !== 'PAYOUT_CONFIRMED',
    )
  } else if (currentUser.role === 'JUNIOR') {
    result = result.filter((tx) => tx.receiverId === currentUser.id)
  } else if (currentUser.role === 'HR') {
    // HR sees only their own transactions (where they are sender or receiver).
    // HR must NOT see all SALARY-type rows — that would leak salary amounts
    // of other employees (F1 RBAC fix, OWASP A01).
    result = result.filter(
      (tx) => tx.receiverId === currentUser.id || tx.senderId === currentUser.id,
    )
  } else if (currentUser.role === 'DROP') {
    // Drop role - phase 1 (AC1, security): DROP must only see transactions
    // where they are the sender or receiver — never other seniors' income,
    // payouts, expenses, or junior salaries. In Phase 1 the drop has no
    // dedicated transactions yet (distribution lands in Phase 2), so this
    // filter typically yields an empty list. Phase 2 will attach
    // transactions to dropId/seniorId and this same filter naturally
    // surfaces them. Same `PAYOUT_ADMIN` exclusion as SENIOR so dropping
    // a row from an admin payout never leaks the admin balance.
    result = result.filter(
      (tx) =>
        (tx.senderId === currentUser.id || tx.receiverId === currentUser.id) &&
        tx.type !== 'PAYOUT_ADMIN' &&
        tx.type !== 'PAYOUT_CONFIRMED',
    )
  } else if (currentUser.role === 'MANAGER') {
    // The WHERE above already holds him to `managerReadScope` (allowlist).
  } else if (currentUser.role !== 'ADMIN') {
    // Allowlist, not fall-through: ADMIN sees all; a role without a branch
    // above sees nothing.
    result = []
  }

  // Apply optional filters
  if (filters?.type) result = result.filter((tx) => tx.type === filters.type)
  if (filters?.status) result = result.filter((tx) => tx.status === filters.status)
  if (projectId) result = result.filter((tx) => tx.projectId === projectId)
  // Item 11/12: the counterparties are stripped from a MANAGER's rows, so he cannot filter on them.
  if (seniorId && !isManager) {
    result = result.filter((tx) => tx.senderId === seniorId || tx.receiverId === seniorId)
  }
  if (partyUserId) {
    result = result.filter((tx) => tx.senderId === partyUserId || tx.receiverId === partyUserId)
  }
  if (filters?.month) result = result.filter((tx) => tx.salaryMonth === filters.month)

  if (isManager) {
    const rows = await mapTxsForManagerRead(db, result, currentUser, formerPartner)
    // Filtered again on the mapped rows: a project his row hides never matches.
    return projectId ? rows.filter((tx) => tx.projectId === projectId) : rows
  }
  if (!privileged) return result.map((tx) => mapTx(tx, currentUser))
  const shared = await sharedTransferIncomeIds(db, result)
  return result.map((tx) => ({ ...mapTx(tx, currentUser), isTransferShared: shared.has(tx.id) }))
}
