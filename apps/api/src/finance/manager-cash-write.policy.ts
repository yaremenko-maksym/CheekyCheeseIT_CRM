import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { and, eq, gt, isNotNull, type SQL } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { projects, transactions, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { canWriteBatchCash } from './cash-manager-snapshot.util'
import { managerMoneyScope } from './manager-money-scope.util'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
import { resolveTransactionDate } from './transaction-date.util'
import { resolveTransactionDateWithPolicy } from './transaction-date-policy'

/**
 * Manager-role plan PR 7b (design §4.6): the cash write paths are "ADMIN, or the MANAGER of that
 * row's snapshot". Each service calls these asserts; the controller `@Roles` is only the first
 * gate. An ADMIN is never constrained here, so his behaviour is byte-identical to before.
 */

type CashActor = { id: string; role: string }
type ProjectReader = { query: { projects: Pick<DrizzleTx['query']['projects'], 'findFirst'> } }
const outOfScope = () => apiError('FINANCE_MANAGER_CASH_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)

/** ADMIN or MANAGER enters a cash write path; every other role keeps the bare 403 it always had. */
export function assertCashWriterRole(user: CashActor): void {
  if (user.role !== 'ADMIN' && user.role !== 'MANAGER') throw new ForbiddenException()
}

/** The rows a write touches must carry the caller's own post-cutoff snapshot (ADMIN: any row). */
export function assertManagerCashScope(
  user: CashActor,
  rows: readonly { managerId: string | null; periodMonth: string }[],
): void {
  if (!canWriteBatchCash(user, rows)) throw outOfScope()
}

/**
 * A MANAGER's first check on a row he names: a missing row answers the same 403 as another
 * manager's, before any not-found / type / status / role error could tell them apart (SR-M-2).
 */
export function assertManagerRowInScope(
  user: CashActor,
  row: { managerId: string | null; periodMonth: string } | undefined,
): void {
  if (user.role !== 'MANAGER') return
  if (!row) throw outOfScope()
  assertManagerCashScope(user, [row])
}

/** A MANAGER's row is dated after the legacy model (SO-1); his read scope starts there too. */
export function assertManagerPeriodOpen(user: CashActor, periodMonth: string): void {
  if (user.role === 'MANAGER' && periodMonth <= LEGACY_LAST_PERIOD_MONTH) throw outOfScope()
}

/**
 * The predicates a MANAGER's final claim UPDATE carries (CR-H-2): the row is still his snapshot
 * and still after the cutoff, so 0 rows updated is the claim's own refusal. ADMIN: none.
 */
export function managerClaimPredicates(managerScopeId: string | undefined): SQL[] {
  if (!managerScopeId) return []
  return [
    eq(transactions.managerId, managerScopeId),
    gt(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH),
  ]
}

/** A MANAGER's cash party (payer, recipient, receiver, sender) is always himself, never another
 * user and never the company pool. */
export function assertManagerCashParty(user: CashActor, partyId: string | null | undefined): void {
  if (user.role === 'MANAGER' && partyId !== user.id) {
    throw apiError('FINANCE_MANAGER_CASH_PARTY_NOT_SELF', HttpStatus.FORBIDDEN)
  }
}

/** A write the plan reserves for ADMIN (company-account funding, a general or settlement expense). */
export function assertAdminOnlyCash(user: CashActor, adminOnly: boolean): void {
  if (adminOnly && user.role !== 'ADMIN') {
    throw apiError('FINANCE_MANAGER_CASH_ADMIN_ONLY', HttpStatus.FORBIDDEN)
  }
}

/** An idempotent replay returns an existing row's id; a MANAGER gets that only for a row he made. */
export function assertManagerOwnReplay(user: CashActor, row: { createdBy: string | null }): void {
  if (user.role === 'MANAGER' && row.createdBy !== user.id) throw outOfScope()
}

/**
 * A MANAGER's write names a project that exists and is not archived: an archived project is out
 * of his scope (owner Q1), so his read-back could not show the row. No project is out of scope.
 */
export async function assertManagerProjectLive(
  conn: ProjectReader,
  projectId: string | null,
): Promise<void> {
  const project = projectId
    ? await conn.query.projects.findFirst({
        where: eq(projects.id, projectId),
        columns: { archivedAt: true },
      })
    : undefined
  if (!project || project.archivedAt !== null) throw outOfScope()
}

/**
 * SO-2: a MANAGER's first check on a project he names for an income — an unknown, archived or
 * other manager's project is one scope 403, before any project-status / payment-type answer could
 * tell them apart. The insert's own snapshot check stays the authority. ADMIN: no read.
 */
export async function assertManagerProjectInScope(
  conn: { query: { projects: Pick<DrizzleTx['query']['projects'], 'findFirst'> } },
  user: CashActor,
  projectId: string,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const project = await conn.query.projects.findFirst({
    where: eq(projects.id, projectId),
    columns: { managerId: true, archivedAt: true },
  })
  if (!project || project.archivedAt !== null || project.managerId !== user.id) throw outOfScope()
}

/**
 * A MANAGER writes on an existing row only while he can still read it: the write paths answer with
 * the `findOne` read-back, which applies `managerMoneyScope`, so a row that left it (its project
 * archived since) would commit and then 403. Every other role is decided by the caller.
 */
export async function assertManagerRowReadable(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  id: string,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const rows = await conn
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.id, id), managerMoneyScope(user.id)))
    .limit(1)
  if (rows.length === 0) throw outOfScope()
}

/**
 * SO-3: the predicate a MANAGER's write UPDATE re-asserts (`managerMoneyScope` itself, the
 * attach pre-read's own), so a row that left his scope in flight updates 0 rows. ADMIN: none.
 */
export function managerRowScope(user: CashActor): SQL | undefined {
  return user.role === 'MANAGER' ? managerMoneyScope(user.id) : undefined
}

/** The scope 403 for a guarded UPDATE that matched no row (SO-3). */
export function managerOutOfScopeError(): ReturnType<typeof outOfScope> {
  return outOfScope()
}

/**
 * No project of a MANAGER's payout batch is archived (SR-H-1, owner Q1): every income of the
 * request counts, not only the primary project the PAYOUT row carries. Read before any write.
 */
export async function assertManagerBatchProjectsLive(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  payout: { id: string; payoutRequestId: string | null },
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const batch = payout.payoutRequestId
    ? eq(transactions.payoutRequestId, payout.payoutRequestId)
    : eq(transactions.id, payout.id)
  const archived = await conn
    .select({ id: projects.id })
    .from(transactions)
    .innerJoin(projects, eq(projects.id, transactions.projectId))
    .where(and(batch, isNotNull(projects.archivedAt)))
    .limit(1)
  if (archived.length > 0) throw outOfScope()
}

/**
 * The `txDate` of a manual cash row. ADMIN keeps the legacy resolver of these paths unchanged; a
 * MANAGER is held to the backdating window and refused a future date, as any non-exempt role
 * (`BACKDATE_EXEMPT_ROLES` stays ADMIN only).
 */
export function resolveCashWriteTxDate(
  user: CashActor,
  rawTxDate: string | null | undefined,
  now: Date = new Date(),
): Date {
  if (user.role === 'ADMIN') return resolveTransactionDate(rawTxDate, now)
  return resolveTransactionDateWithPolicy(rawTxDate, {
    role: user.role as Parameters<typeof resolveTransactionDateWithPolicy>[1]['role'],
    flow: 'EXECUTED',
    now,
  }).txDate
}

/**
 * A MANAGER settles only an IOU whose source row carries his own post-cutoff snapshot on a project
 * that is not archived (SR-H-1). Read before any obligation lookup, so an unknown id answers the
 * same 403 as another manager's (no oracle). A row with no project has no archive to check.
 */
export async function assertManagerIouScope(
  conn: ProjectReader & {
    query: { transactions: Pick<DrizzleTx['query']['transactions'], 'findFirst'> }
  },
  user: CashActor,
  sourceTransactionId: string,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const row = await conn.query.transactions.findFirst({
    where: eq(transactions.id, sourceTransactionId),
    columns: { managerId: true, periodMonth: true, projectId: true },
  })
  assertManagerRowInScope(user, row)
  // Stryker disable next-line OptionalChaining: assertManagerRowInScope above already throws on a missing row
  if (row?.projectId) await assertManagerProjectLive(conn, row.projectId)
}

/** A MANAGER settles from his own pocket only (ADMIN_PERSONAL, payer = himself), inside the date window. */
export function assertManagerSettleRequest(
  user: CashActor,
  funding:
    | {
        fundingSource?: string | undefined
        payerAdminId?: string | null | undefined
        txDate?: string | null | undefined
      }
    | undefined,
  now: Date = new Date(),
): void {
  if (user.role !== 'MANAGER') return
  if (funding?.fundingSource !== 'ADMIN_PERSONAL') {
    throw apiError('FINANCE_MANAGER_CASH_ADMIN_ONLY', HttpStatus.FORBIDDEN)
  }
  assertManagerCashParty(user, funding.payerAdminId ?? user.id)
  resolveCashWriteTxDate(user, funding.txDate, now)
}

/**
 * The facts of one cash row the two MANAGER row predicates below read. `projectArchivedAt` is the
 * archive flag of the row's project and `receiverRole` the receiver's role: `undefined` means "not
 * read", which fails closed (a row with no project needs no flag).
 */
export type ManagerRowFacts = {
  type: string
  status: string
  managerId: string | null
  periodMonth: string
  projectId: string | null
  projectArchivedAt: Date | null | undefined
  receiverRole: string | null | undefined
  createdBy: string | null
  senderId: string | null
  deletedAt: Date | null
}

/**
 * His salary row (owner D-PAYEE; fix round 4, SO-4 + QA-MED-2): a SALARY with his snapshot, after
 * the cutoff, a JUNIOR receiver, and no project or a live one; any status. `paySalary` accepts a
 * MANAGER only on such a row (its PENDING / not-deleted checks aside), and his DTO shows the
 * receiver's name on exactly these rows, so the pay dialog and the pay path cannot drift.
 */
export function isManagerSalaryRow(
  row: Pick<
    ManagerRowFacts,
    'type' | 'managerId' | 'periodMonth' | 'projectId' | 'projectArchivedAt' | 'receiverRole'
  >,
  managerId: string,
): boolean {
  return (
    row.type === 'SALARY' &&
    row.managerId === managerId &&
    row.periodMonth > LEGACY_LAST_PERIOD_MONTH &&
    row.receiverRole === 'JUNIOR' &&
    (row.projectId === null || row.projectArchivedAt === null)
  )
}

/**
 * A receipt row of his (fix round 4, SO-1 / QA-MED-3/4): a live row he authored, or his salary row
 * while he may pay it (PENDING) or after he paid it (he is its sender). His DTO carries the receipt
 * fields on exactly these rows; an ADMIN- or company-paid salary keeps its receipt hidden. The
 * upload gate is the narrower `isManagerReceiptBindable`.
 */
export function isManagerReceiptRow(row: ManagerRowFacts, managerId: string): boolean {
  if (row.deletedAt !== null) return false
  if (row.createdBy === managerId) return true
  return (
    isManagerSalaryRow(row, managerId) && (row.status === 'PENDING' || row.senderId === managerId)
  )
}

/**
 * A row a receipt he uploads can be bound to (fix round 4, SR-M-5 = CR-L-10 = SO-2): the attach
 * path's author rule (a live row he authored and not in USDT, which takes an explorer link only;
 * once PAID only while it has no receipt, a replace after pay being ADMIN-only), or his salary row
 * while PENDING (the pay path binds it and checks the currency it pays in, not the row's). His
 * salary he already paid is not one: no path of his binds a receipt to it, so an upload would be
 * orphaned.
 */
export function isManagerReceiptBindable(
  row: ManagerRowFacts & {
    receiptDocumentId: string | null
    receiptExternalUrl: string | null
    currency: string
  },
  managerId: string,
): boolean {
  if (row.deletedAt !== null) return false
  const attachBinds =
    row.createdBy === managerId &&
    row.currency !== 'USDT' &&
    (row.status !== 'PAID' || (row.receiptDocumentId === null && row.receiptExternalUrl === null))
  return attachBinds || (isManagerSalaryRow(row, managerId) && row.status === 'PENDING')
}

/**
 * `paySalary`'s MANAGER gate on a SALARY row (QA-MED-2): `isManagerSalaryRow` over the row, its
 * project's archive flag and its receiver's role; anything else is the scope 403. ADMIN: no read.
 */
export async function assertManagerSalaryPayable(
  conn: ProjectReader & { query: { users: Pick<DrizzleTx['query']['users'], 'findFirst'> } },
  user: CashActor,
  tx: Omit<ManagerRowFacts, 'projectArchivedAt' | 'receiverRole'> & { receiverId: string | null },
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const [project, receiver] = await Promise.all([
    tx.projectId
      ? conn.query.projects.findFirst({
          where: eq(projects.id, tx.projectId),
          columns: { archivedAt: true },
        })
      : undefined,
    tx.receiverId
      ? conn.query.users.findFirst({ where: eq(users.id, tx.receiverId), columns: { role: true } })
      : undefined,
  ])
  const facts = { ...tx, projectArchivedAt: project?.archivedAt, receiverRole: receiver?.role }
  if (!isManagerSalaryRow(facts, user.id)) throw outOfScope()
}

/**
 * The RECEIPT upload gate of a MANAGER (D-RECEIPT; fix round 4, SR-M-5 + SO-3): the named row is in
 * his read scope and `isManagerReceiptBindable`, and a `projectId` the upload names is that row's own
 * project. Every refusal (an unknown row or project included) is the one scope 403, before any
 * storage write.
 */
export async function assertManagerReceiptUpload(
  conn: Pick<DrizzleTx, 'select'>,
  managerId: string,
  transactionId: string,
  projectId: string | null | undefined,
): Promise<void> {
  const [row] = await conn
    .select({
      type: transactions.type,
      status: transactions.status,
      managerId: transactions.managerId,
      periodMonth: transactions.periodMonth,
      projectId: transactions.projectId,
      projectArchivedAt: projects.archivedAt,
      receiverRole: users.role,
      createdBy: transactions.createdBy,
      senderId: transactions.senderId,
      deletedAt: transactions.deletedAt,
      receiptDocumentId: transactions.receiptDocumentId,
      receiptExternalUrl: transactions.receiptExternalUrl,
      currency: transactions.currency,
    })
    .from(transactions)
    .leftJoin(projects, eq(projects.id, transactions.projectId))
    .leftJoin(users, eq(users.id, transactions.receiverId))
    .where(and(eq(transactions.id, transactionId), managerMoneyScope(managerId)))
    .limit(1)
  if (!row || !isManagerReceiptBindable(row, managerId)) throw outOfScope()
  if (projectId != null && projectId !== row.projectId) throw outOfScope()
}
