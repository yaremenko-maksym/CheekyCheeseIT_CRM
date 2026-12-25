import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { MANAGER_SALARY_RECEIVER_ROLES } from '@crm/shared'
import { and, eq, gt, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import { apiError } from '../common/api-error'
import type { Transaction } from '../database/schema'
import { documents, projects, transactionAuditLog, transactions, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { canWriteBatchCash } from './cash-manager-snapshot.util'
import { managerWriteScope, projectNotArchived } from './manager-money-scope.util'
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
/** A row in his scope whose receipt is not the one his dialog decided on (fix round 10, CPY-L-1). */
const receiptChanged = () => apiError('FINANCE_MANAGER_RECEIPT_CHANGED', HttpStatus.CONFLICT)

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
 * A SALARY without his snapshot passes too when the whole `managerPayableSalaryScope` holds for it
 * (`payableSalaryInScope`, read by the caller in SQL; unread fails closed). Fix round 1, SR-M-1: the
 * same predicate as the claim, so such a row once PAID, deleted or of an archived receiver answers
 * this 403, never a not-pending / receiver-archived error.
 */
export function assertManagerRowInScope(
  user: CashActor,
  row:
    | {
        managerId: string | null
        periodMonth: string
        payableSalaryInScope?: boolean | null
      }
    | undefined,
): void {
  if (user.role !== 'MANAGER') return
  if (!row) throw outOfScope()
  if (row.payableSalaryInScope === true) return
  assertManagerCashScope(user, [row])
}

/** A MANAGER's row is dated after the legacy model (SO-1); his read scope starts there too. */
export function assertManagerPeriodOpen(user: CashActor, periodMonth: string): void {
  if (user.role === 'MANAGER' && periodMonth <= LEGACY_LAST_PERIOD_MONTH) throw outOfScope()
}

/**
 * The predicates a MANAGER's final claim UPDATE carries (CR-H-2; fix round 5, SO-4): the row is
 * still his snapshot, still after the cutoff and its project still not archived, so an archive or
 * re-snapshot that commits first makes the claim update 0 rows, the claim's own refusal. ADMIN: none.
 */
export function managerClaimPredicates(managerScopeId: string | undefined): SQL[] {
  if (!managerScopeId) return []
  return [
    eq(transactions.managerId, managerScopeId),
    gt(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH),
    projectNotArchived(),
  ]
}

/** A MANAGER's cash party (payer, recipient, receiver, sender) is always himself, never another
 * user and never the company pool. */
export function assertManagerCashParty(user: CashActor, partyId: string | null | undefined): void {
  // Zod `.uuid()` admits upper case; a session id is the stored lower-case uuid (SO2-1).
  if (user.role === 'MANAGER' && partyId?.toLowerCase() !== user.id) {
    throw apiError('FINANCE_MANAGER_CASH_PARTY_NOT_SELF', HttpStatus.FORBIDDEN)
  }
}

/**
 * D-SQL: the one "allowed cash party" predicate. The party is the actor himself, or an active
 * partner: an ADMIN not archived and not demoted (`admin_until IS NULL`). Raw alias `cp`, like
 * `projectNotArchived`, so it composes inside a claim UPDATE or a relational read; both ids are
 * bound parameters (a `SQL` party, e.g. a column, is embedded as given).
 */
export function allowedCashPartySql(actorId: string, partyId: string | SQL): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${users} cp where cp.id = ${partyId} and (cp.id = ${actorId} or (cp.role = 'ADMIN' and cp.archived_at is null and cp.admin_until is null)))`
}

/**
 * D-ASSERT: role-agnostic. The party must be allowed for this actor (`allowedCashPartySql`), else
 * 403 `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED`; an unknown party is refused the same way. Pass the
 * write transaction when one exists. Plain read, no row lock: a write that does not repeat the
 * predicate in its own `UPDATE` calls `lockCashParty` first.
 */
export async function assertCashPartyAllowed(
  conn: Pick<DrizzleTx, 'select'>,
  actorId: string,
  partyId: string,
): Promise<void> {
  // The party's own row carries the predicate's answer; no row (unknown party) refuses too.
  const rows = await conn
    .select({ allowed: allowedCashPartySql(actorId, partyId) })
    .from(users)
    .where(eq(users.id, partyId))
    .limit(1)
  if (rows[0]?.allowed !== true) {
    throw apiError('FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED', HttpStatus.FORBIDDEN)
  }
}

/**
 * Holds the party's row until the write commits: an archive or an `admin_until` waits for the write,
 * or the check after this call sees it. A statement of its own, because a check that waited inside
 * the locking statement would still answer from the snapshot it took before the wait. The first lock
 * of the transaction (users before projects), `FOR SHARE` like the income receiver's.
 */
export async function lockCashParty(
  dbtx: Pick<DrizzleTx, 'select'>,
  partyId: string,
): Promise<void> {
  await dbtx.select({ id: users.id }).from(users).where(eq(users.id, partyId)).for('share')
}

/** D-ASSERT: `assertCashPartyAllowed` for a MANAGER actor; every other role returns at once. */
export async function assertManagerCashPartyAllowed(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  partyId: string,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  await assertCashPartyAllowed(conn, user.id, partyId)
}

/** A write the plan reserves for ADMIN (a general expense or another manager's settlement expense). */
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
 * The row still has the receipt the write was decided on (compare-and-set, null-safe). The journal
 * and the delete of the old file name that receipt, so another swap in between wins.
 */
export function receiptUnchanged(prev: {
  receiptDocumentId: string | null
  receiptExternalUrl: string | null
}): SQL | undefined {
  return and(
    prev.receiptDocumentId === null
      ? isNull(transactions.receiptDocumentId)
      : eq(transactions.receiptDocumentId, prev.receiptDocumentId),
    prev.receiptExternalUrl === null
      ? isNull(transactions.receiptExternalUrl)
      : eq(transactions.receiptExternalUrl, prev.receiptExternalUrl),
  )
}

/**
 * The WHERE of a MANAGER's receipt UPDATE (SO-3; fix round 5, SO-4): his write scope (`managerWriteScope`), the receipt
 * he read still there (compare-and-set, null-safe) and, for a replace, the row still not PAID. An
 * ADMIN confirm or attach that commits between his read and the UPDATE makes it match 0 rows, so
 * he never overwrites, or hard-deletes, a receipt he did not see. ADMIN: none.
 */
export function managerReceiptWriteGuard(
  user: CashActor,
  prev: { receiptDocumentId: string | null; receiptExternalUrl: string | null },
): SQL | undefined {
  if (user.role !== 'MANAGER') return undefined
  const hadReceipt = prev.receiptDocumentId !== null || prev.receiptExternalUrl !== null
  return and(
    managerWriteScope(user.id),
    // #1615 g3: his read scope keeps archived projects; a receipt write on one stays refused.
    projectNotArchived(),
    receiptUnchanged(prev),
    hadReceipt ? ne(transactions.status, 'PAID') : undefined,
  )
}

/** What the UPDATE of a receipt attach or replace re-asserts for `user`: "replace after PAID is ADMIN only" too. */
export function receiptWriteGuard(
  user: CashActor,
  prev: { receiptDocumentId: string | null; receiptExternalUrl: string | null },
): SQL | undefined {
  if (user.role === 'MANAGER') return managerReceiptWriteGuard(user, prev)
  const hadReceipt = prev.receiptDocumentId !== null || prev.receiptExternalUrl !== null
  return user.role !== 'ADMIN' && hadReceipt ? ne(transactions.status, 'PAID') : undefined
}

/**
 * Two reads of one row agree on the receipt and the status a MANAGER's receipt write decides from
 * (fix round 6, SR-H-1). A write that committed between them makes them disagree, and the caller
 * refuses before any write (`managerPayKeepsReceipt`: the not-pending 400 or the 409). (The author and the deleted flag need no compare: each
 * read is checked for them on its own.)
 */
export function sameReceiptState(
  a: Pick<ManagerRowFacts, 'receiptDocumentId' | 'receiptExternalUrl' | 'status'>,
  b: Pick<ManagerRowFacts, 'receiptDocumentId' | 'receiptExternalUrl' | 'status'>,
): boolean {
  return (
    a.receiptDocumentId === b.receiptDocumentId &&
    a.receiptExternalUrl === b.receiptExternalUrl &&
    a.status === b.status
  )
}

/** The scope 403 for a guarded UPDATE that matched no row (SO-3). */
export function managerOutOfScopeError(): ReturnType<typeof outOfScope> {
  return outOfScope()
}

/** What the payout scope check reads of a payout row. */
export type PayoutScopeRow = Pick<
  Transaction,
  'id' | 'payoutRequestId' | 'managerId' | 'periodMonth'
>

/** The batch a transaction is paid in: its request, or itself alone when it has none. */
const payoutBatchKey = (row: { id: string; payoutRequestId: string | null }): string =>
  row.payoutRequestId ?? row.id

/**
 * Which of these payouts a MANAGER may confirm by scope: the payout carries his own post-cutoff
 * snapshot, and no project of its batch is archived (SR-H-1, owner Q1: every income of the request
 * counts, not only the primary project the PAYOUT row carries). The confirmation and the
 * `canConfirmPayout` flag of the reads both ask this function, so they cannot drift. One query for
 * any number of payouts, none when no payout is his.
 */
export async function managerPayoutIdsInScope(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  payouts: readonly PayoutScopeRow[],
): Promise<ReadonlySet<string>> {
  const own = payouts.filter((payout) => canWriteBatchCash(user, [payout]))
  if (own.length === 0) return new Set()
  const batches = own.map(payoutBatchKey)
  const archived = await conn
    .select({ id: transactions.id, payoutRequestId: transactions.payoutRequestId })
    .from(transactions)
    .innerJoin(projects, eq(projects.id, transactions.projectId))
    .where(
      and(
        or(inArray(transactions.payoutRequestId, batches), inArray(transactions.id, batches)),
        isNotNull(projects.archivedAt),
      ),
    )
  const archivedBatches = new Set(archived.map(payoutBatchKey))
  return new Set(
    own.filter((payout) => !archivedBatches.has(payoutBatchKey(payout))).map(({ id }) => id),
  )
}

/** A MANAGER's first check on the payout he confirms; a missing row answers the same 403 (SR-M-2). */
export async function assertManagerPayoutInScope(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  payout: PayoutScopeRow | undefined,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  if (!payout) throw outOfScope()
  const inScope = await managerPayoutIdsInScope(conn, user, [payout])
  if (!inScope.has(payout.id)) throw outOfScope()
}

/** The rows a MANAGER is offered "confirm payment" on: payouts awaiting payment, inside his scope. */
export function managerConfirmablePayoutIds(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  rows: readonly (PayoutScopeRow & Pick<Transaction, 'type' | 'status'>)[],
): Promise<ReadonlySet<string>> {
  const awaiting = rows.filter((row) => row.type === 'PAYOUT' && row.status === 'PENDING_PAYMENT')
  return managerPayoutIdsInScope(conn, user, awaiting)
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

/** What the settle scope check reads of an IOU's source row. */
export type IouScopeRow = Pick<Transaction, 'id' | 'managerId' | 'periodMonth' | 'projectId'>

/**
 * Which of these IOUs a MANAGER may settle by scope: the source row carries his own post-cutoff
 * snapshot, and its project is not archived (SR-H-1). A row with no project has no archive to check.
 * The settle and the `canSettlePendingPayout` flag of the reads both ask this function, so they
 * cannot drift. One query for any number of IOUs, none when no project is left to check.
 */
export async function managerIouIdsInScope(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  ious: readonly IouScopeRow[],
): Promise<ReadonlySet<string>> {
  const own = ious.filter((iou) => canWriteBatchCash(user, [iou]))
  const projectIds = own.flatMap(({ projectId }) => projectId ?? [])
  if (projectIds.length === 0) return new Set(own.map(({ id }) => id))
  const live = await conn
    .select({ id: projects.id })
    .from(projects)
    .where(and(inArray(projects.id, projectIds), isNull(projects.archivedAt)))
  const liveIds = new Set(live.map(({ id }) => id))
  return new Set(
    own.filter(({ projectId }) => projectId === null || liveIds.has(projectId)).map(({ id }) => id),
  )
}

/** The rows a MANAGER is offered "pay" on: a senior's or a drop's open IOU, inside his scope. */
export function managerSettleableIouIds(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  rows: readonly (IouScopeRow & Pick<Transaction, 'type' | 'status'>)[],
): Promise<ReadonlySet<string>> {
  const open = rows.filter(
    (row) =>
      (row.type === 'SENIOR_PENDING_PAYOUT' || row.type === 'DROP_PENDING_PAYOUT') &&
      row.status === 'PENDING_PAYMENT',
  )
  return managerIouIdsInScope(conn, user, open)
}

/**
 * A MANAGER's first check on the IOU he settles. Read before any obligation lookup, so an unknown id
 * answers the same 403 as another manager's (no oracle).
 */
export async function assertManagerIouScope(
  conn: Pick<DrizzleTx, 'select'> & {
    query: { transactions: Pick<DrizzleTx['query']['transactions'], 'findFirst'> }
  },
  user: CashActor,
  sourceTransactionId: string,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const row = await conn.query.transactions.findFirst({
    where: eq(transactions.id, sourceTransactionId),
    columns: { id: true, managerId: true, periodMonth: true, projectId: true },
  })
  if (!row) throw outOfScope()
  const inScope = await managerIouIdsInScope(conn, user, [row])
  if (!inScope.has(row.id)) throw outOfScope()
}

/**
 * A MANAGER settles from a personal pocket only (ADMIN_PERSONAL), inside the date window. D-SETTLE:
 * the payer is not checked here; the caller checks it with `assertManagerCashPartyAllowed` (himself
 * or an active ADMIN) and re-asserts it in its claim UPDATE (`allowedCashPartySql`).
 */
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
  resolveCashWriteTxDate(user, funding.txDate, now)
}

/**
 * The facts of one cash row the MANAGER row predicates below read. A relation that was not read is
 * `undefined` and fails closed: `projectArchivedAt` (the row's project; a row with no project needs
 * none), `receiverArchivedAt` (its receiver), `receiptUploadedBy` (the uploader of its receipt
 * document) and `receiptAttachActorId` (the actor of its latest ATTACH / REPLACE audit entry,
 * `null` when there is none).
 */
export type ManagerRowFacts = {
  type: string
  status: string
  managerId: string | null
  periodMonth: string
  projectId: string | null
  projectArchivedAt: Date | null | undefined
  receiverId: string | null
  receiverArchivedAt: Date | null | undefined
  createdBy: string | null
  senderId: string | null
  deletedAt: Date | null
  currency: string
  receiptDocumentId: string | null
  receiptExternalUrl: string | null
  receiptUploadedBy: string | null | undefined
  receiptAttachActorId: string | null | undefined
  /** D-RECEIPT: the row carries his PAY entry (`managerPaidRowSql`, written in-tx); unread fails closed. */
  paidByHim?: boolean | null
  /** The receiver's current role; unread fails closed. */
  receiverRole?: string | null | undefined
  /** The manager the row's project belongs to now; unread reads as another manager's. */
  projectManagerId?: string | null | undefined
}

/**
 * Owner 2026-12-20: the project of a post-cutoff salary without his snapshot, on a project he does
 * not manage, stays hidden from him. One answer for the row he reads, the project filter of his list
 * and the project id an upload names, so none of them tells him what the others hide.
 */
export function isSalaryProjectHidden(
  row: Pick<ManagerRowFacts, 'type' | 'managerId' | 'periodMonth' | 'projectManagerId'>,
  managerId: string,
): boolean {
  return (
    row.type === 'SALARY' &&
    row.periodMonth > LEGACY_LAST_PERIOD_MONTH &&
    row.managerId !== managerId &&
    row.projectManagerId !== managerId
  )
}

/** An employee any MANAGER may pay a salary to (owner 2026-12-20): a JUNIOR or an HR. */
function isManagerSalaryReceiverRole(role: string | null | undefined): boolean {
  return (MANAGER_SALARY_RECEIVER_ROLES as readonly unknown[]).includes(role)
}

/**
 * His salary row (owner D-PAY-SCOPE, 2026-12-08; D-PAYEE): a SALARY with his snapshot, after the
 * cutoff, no project or a live one, whose receiver is anyone but himself (any role) and not archived
 * (fix round 6, SO-3); any status. Owner 2026-12-20: also a SALARY without his snapshot (none, or
 * another manager's) to a JUNIOR or an HR, while it is PENDING or once he paid it himself; a row
 * someone else paid gives him no name. His DTO shows the receiver's name, and so the Pay button, on
 * exactly these rows. `paySalary` accepts a MANAGER only on a payable one (`isManagerSalaryPayable`),
 * and the upload gate admits a salary file only where that pay may bind it (`isManagerReceiptBindable`).
 */
export function isManagerSalaryRow(
  row: Pick<
    ManagerRowFacts,
    | 'type'
    | 'status'
    | 'managerId'
    | 'periodMonth'
    | 'projectId'
    | 'projectArchivedAt'
    | 'receiverId'
    | 'receiverArchivedAt'
    | 'receiverRole'
    | 'senderId'
    | 'paidByHim'
  >,
  managerId: string,
): boolean {
  return (
    row.type === 'SALARY' &&
    (row.managerId === managerId ||
      (isManagerSalaryReceiverRole(row.receiverRole) &&
        (row.status === 'PENDING' || row.senderId === managerId || row.paidByHim === true))) &&
    row.periodMonth > LEGACY_LAST_PERIOD_MONTH &&
    row.receiverId !== null &&
    row.receiverId !== managerId &&
    row.receiverArchivedAt === null &&
    (row.projectId === null || row.projectArchivedAt === null)
  )
}

/**
 * The whole MANAGER pay predicate (fix round 5, SO-3): his salary row (its receiver not archived
 * included), still PENDING and not deleted. The RECEIPT upload gate admits a salary file on these
 * rows less those carrying a receipt he did not bind (`carriesForeignReceipt`), whose pay keeps it
 * (owner decision 2026-12-08), so no upload is left without a pay.
 */
export function isManagerSalaryPayable(row: ManagerRowFacts, managerId: string): boolean {
  return isManagerSalaryRow(row, managerId) && row.status === 'PENDING' && row.deletedAt === null
}

/**
 * The row types whose pay writes the receipt: `paySalary` (SALARY) and the company settle, which
 * flips SENIOR_PENDING_PAYOUT to SENIOR_INCOME and DROP_PENDING_PAYOUT to PAYOUT_DROP.
 */
const PAY_WRITES_RECEIPT: ReadonlySet<string> = new Set(['SALARY', 'SENIOR_INCOME', 'PAYOUT_DROP'])

/**
 * The IOU types a cascade revert returns a settled row to (`edit-cascade-apply.util.ts`). The
 * revert keeps the receipt the settle wrote, so the row's author never vouches for it.
 */
const SETTLE_REVERTED_TYPES: ReadonlySet<string> = new Set([
  'SENIOR_PENDING_PAYOUT',
  'DROP_PENDING_PAYOUT',
])

/**
 * The receipt on this row is one he bound himself (fix round 5, SO-1, Master A1): a file he
 * uploaded, or a link his own write set. A link's writer is read off the row: the payer of a paid
 * row whose pay writes the receipt (`PAY_WRITES_RECEIPT`), otherwise its author, or its payer once
 * PAID; and the latest journaled receipt write (ATTACH / REPLACE / PAY) that recorded the current
 * receipt, if any, is his (`receiptAttachActorSql`). A paid pay-writes row is his when he is its
 * payer, or when he paid it with an ADMIN as the payer (his in-tx PAY entry, `paidByHim`) and that
 * journaled write is his (D-RECEIPT); his older ATTACH alone never vouches for a settle's receipt
 * (fix round 5, SO-1). A reverted IOU (`SETTLE_REVERTED_TYPES`) is his only through his own matching entry: there
 * the author fallback never applies, since its receipt came from a settle (fix round 6, SO-5). So a
 * lost best-effort PAY entry never shows him an ADMIN's or the company's receipt. A row with no
 * receipt has none.
 */
export function isManagerOwnReceipt(row: ManagerRowFacts, managerId: string): boolean {
  if (row.receiptDocumentId !== null) return row.receiptUploadedBy === managerId
  if (row.receiptExternalUrl === null) return false
  const authorVouches =
    row.createdBy === managerId &&
    (row.receiptAttachActorId === managerId || !SETTLE_REVERTED_TYPES.has(row.type))
  const linkWriterIsHim =
    PAY_WRITES_RECEIPT.has(row.type) && row.status === 'PAID'
      ? row.senderId === managerId ||
        (row.paidByHim === true && row.receiptAttachActorId === managerId)
      : authorVouches || (row.status === 'PAID' && row.senderId === managerId)
  return (
    linkWriterIsHim && (row.receiptAttachActorId === null || row.receiptAttachActorId === managerId)
  )
}

/**
 * The row carries a receipt he did not bind (an ADMIN's or another's; owner decision 2026-12-08,
 * fix round 7, SO-1 + SO-2). His pay or settle of such a row keeps it as is: he sends none, and a
 * receipt he sends is refused, as is a file he uploads for it (the 409 since fix round 10).
 */
export function carriesForeignReceipt(row: ManagerRowFacts, managerId: string): boolean {
  return (
    (row.receiptDocumentId !== null || row.receiptExternalUrl !== null) &&
    !isManagerOwnReceipt(row, managerId)
  )
}

/**
 * His pay or settle of this row keeps the receipt on it (owner decision 2026-12-08, fix round 7): a
 * salary he may pay now, or a live senior / drop IOU of his snapshot the company still owes, that
 * carries a receipt he did not bind. His DTO carries it as `payKeepsReceipt` (the web shows no
 * receipt input there); the pay and settle paths decide it again on the row they claim
 * (`managerPayKeepsReceipt`).
 */
export function isManagerPayKeepingReceipt(row: ManagerRowFacts, managerId: string): boolean {
  const pendingIou =
    SETTLE_REVERTED_TYPES.has(row.type) &&
    row.status === 'PENDING_PAYMENT' &&
    row.managerId === managerId &&
    row.deletedAt === null
  return (
    (pendingIou || isManagerSalaryPayable(row, managerId)) && carriesForeignReceipt(row, managerId)
  )
}

/**
 * The rows a receipt of his can be bound to (fix round 4 SR-M-5; fix round 5 SO-2, SO-3, SO-5): the
 * one predicate of the RECEIPT upload gate and of the attach path (`attachOrReplaceReceipt` calls
 * it for a MANAGER).
 * - `attach`: the attach path's author rule: a live row he authored; a row that already has a
 *   receipt only while it is not PAID (a replace after pay is ADMIN only) and only when that
 *   receipt is his own (he never replaces, and so hard-deletes, an ADMIN's file).
 * - `upload` (a file): an `attach` row not in USDT (a USDT row takes an explorer link only), or a
 *   salary he may pay now (`isManagerSalaryPayable`; the pay path binds it) that carries no receipt
 *   he did not bind (`carriesForeignReceipt`: that pay keeps it).
 */
export function isManagerReceiptBindable(
  row: ManagerRowFacts,
  managerId: string,
  via: 'attach' | 'upload',
): boolean {
  const hasReceipt = row.receiptDocumentId !== null || row.receiptExternalUrl !== null
  const attachBinds =
    row.deletedAt === null &&
    row.createdBy === managerId &&
    (!hasReceipt || (row.status !== 'PAID' && isManagerOwnReceipt(row, managerId)))
  // A switch with no default: a mode outside the two answers undefined (refused), never one of them.
  switch (via) {
    case 'attach':
      return attachBinds
    case 'upload':
      return (
        (attachBinds && row.currency !== 'USDT') ||
        (isManagerSalaryPayable(row, managerId) && !carriesForeignReceipt(row, managerId))
      )
  }
}

/**
 * `paySalary`'s MANAGER gate on a SALARY row (D-PAY-SCOPE): `isManagerSalaryRow` over the row and
 * its project's archive flag; anything else (his own salary included) is the scope 403. The status,
 * deleted and archived-receiver answers stay the pay path's own: the receiver is passed as live
 * here, so an archived one keeps `FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED`. ADMIN: no read.
 */
export async function assertManagerSalaryPayable(
  conn: ProjectReader,
  user: CashActor,
  tx: Pick<
    ManagerRowFacts,
    'type' | 'status' | 'managerId' | 'periodMonth' | 'projectId' | 'receiverId' | 'senderId'
  > & { receiver?: { role: string } | null },
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const project = tx.projectId
    ? await conn.query.projects.findFirst({
        where: eq(projects.id, tx.projectId),
        columns: { archivedAt: true },
      })
    : undefined
  if (
    !isManagerSalaryRow(
      {
        ...tx,
        projectArchivedAt: project?.archivedAt,
        receiverArchivedAt: null,
        receiverRole: tx.receiver?.role,
      },
      user.id,
    )
  ) {
    throw outOfScope()
  }
}

/**
 * The receiver and month a MANAGER may record a salary for (owner 2026-12-20): an active JUNIOR or
 * HR other than himself, after the cutoff. The person-level half of `managerPayableSalaryScope`.
 * One read behind the create gate and the salary-parts read, so he sees the month's parts of exactly
 * the people he may add a part for. An unknown receiver is false, like a refused one.
 */
export async function isManagerSalaryReceiver(
  conn: Pick<DrizzleTx, 'select'>,
  managerId: string,
  receiverId: string,
  salaryMonth: string,
): Promise<boolean> {
  if (salaryMonth <= LEGACY_LAST_PERIOD_MONTH) return false
  const rows = await conn
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, receiverId),
        ne(users.id, managerId),
        inArray(users.role, [...MANAGER_SALARY_RECEIVER_ROLES]),
        isNull(users.archivedAt),
      ),
    )
    .limit(1)
  return rows.length > 0
}

/** `createSalary`'s MANAGER gate: anyone but `isManagerSalaryReceiver` is the scope 403. ADMIN: no read. */
export async function assertManagerSalaryReceiver(
  conn: Pick<DrizzleTx, 'select'>,
  user: CashActor,
  receiverId: string,
  salaryMonth: string,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  if (!(await isManagerSalaryReceiver(conn, user.id, receiverId, salaryMonth))) throw outOfScope()
}

/**
 * The actor of a row's latest receipt write (`receiptAttachActorId`; fix round 5, SO-1): an
 * ATTACH / REPLACE (the attach path and an ADMIN edit) or a PAY (a pay or settle). `null` when the
 * row has none; `''` when its actor was removed (`ON DELETE SET NULL`), never his. Fail closed (fix
 * round 6, SO-4): an entry whose recorded `newDocId` / `newExtUrl` is not the row's current
 * receipt also reads `''`, since a best-effort PAY entry lands after commit and can follow a later
 * ADMIN REPLACE. Raw aliases: in a relational `findMany` a column object renders with the root
 * alias.
 */
export const receiptAttachActorSql = sql<
  string | null
>`(select case when (tal.metadata->>'newDocId') is not distinct from ${transactions.receiptDocumentId}::text and (tal.metadata->>'newExtUrl') is not distinct from ${transactions.receiptExternalUrl} then coalesce(tal.actor_id::text, '') else '' end from ${transactionAuditLog} tal where tal.target_id = ${transactions.id} and tal.action in ('ATTACH', 'REPLACE', 'PAY') order by tal.created_at desc limit 1)`

/**
 * D-RECEIPT: the row has a PAY entry naming him as the paying manager (`metadata.payingManagerId`).
 * A MANAGER salary pay writes it in the pay transaction, so a lost best-effort entry never vouches.
 * Raw alias, like `receiptAttachActorSql`.
 */
export function managerPaidRowSql(managerId: string): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${transactionAuditLog} pb where pb.target_id = ${transactions.id} and pb.action = 'PAY' and pb.metadata->>'payingManagerId' = ${managerId})`
}

/**
 * The `ManagerRowFacts` of one row inside his write scope (`managerWriteScope`) whose project is not
 * archived, or `undefined`. The one read of the RECEIPT upload gate and the MANAGER attach path, so
 * the two see one row; both write, so an archived project's row stays out (#1615 g3).
 */
export async function loadManagerRowFacts(
  conn: Pick<DrizzleTx, 'select'>,
  managerId: string,
  transactionId: string,
): Promise<ManagerRowFacts | undefined> {
  const receiver = alias(users, 'facts_receiver')
  const [row] = await conn
    .select({
      type: transactions.type,
      status: transactions.status,
      managerId: transactions.managerId,
      periodMonth: transactions.periodMonth,
      projectId: transactions.projectId,
      projectArchivedAt: projects.archivedAt,
      receiverId: transactions.receiverId,
      receiverArchivedAt: receiver.archivedAt,
      createdBy: transactions.createdBy,
      senderId: transactions.senderId,
      deletedAt: transactions.deletedAt,
      currency: transactions.currency,
      receiptDocumentId: transactions.receiptDocumentId,
      receiptExternalUrl: transactions.receiptExternalUrl,
      receiptUploadedBy: documents.uploadedBy,
      receiptAttachActorId: receiptAttachActorSql,
      paidByHim: managerPaidRowSql(managerId),
      receiverRole: receiver.role,
      projectManagerId: projects.managerId,
    })
    .from(transactions)
    .leftJoin(projects, eq(projects.id, transactions.projectId))
    .leftJoin(receiver, eq(receiver.id, transactions.receiverId))
    .leftJoin(documents, eq(documents.id, transactions.receiptDocumentId))
    .where(
      and(eq(transactions.id, transactionId), managerWriteScope(managerId), projectNotArchived()),
    )
    .limit(1)
  return row
}

/**
 * The RECEIPT upload gate of a MANAGER (D-RECEIPT; fix round 4, SR-M-5 + SO-3): the named row is in
 * his read scope and `isManagerReceiptBindable(…, 'upload')`, and a `projectId` the upload names is
 * that row's own project, one he can see (`isSalaryProjectHidden`). Every refusal (an unknown row or
 * project included) is the one scope 403
 * except his payable salary refused only for a receipt he did not bind (the 409; fix round 10),
 * before any storage write.
 */
export async function assertManagerReceiptUpload(
  conn: Pick<DrizzleTx, 'select'>,
  managerId: string,
  transactionId: string,
  projectId: string | null | undefined,
): Promise<void> {
  const row = await loadManagerRowFacts(conn, managerId, transactionId)
  if (
    !row ||
    (projectId != null && (projectId !== row.projectId || isSalaryProjectHidden(row, managerId)))
  ) {
    throw outOfScope()
  }
  if (isManagerReceiptBindable(row, managerId, 'upload')) return
  // Fix round 10 (CPY-L-1): his payable salary is refused only for the receipt now on it (a stale
  // dialog), so the answer is the 409 that tells him to refresh.
  throw isManagerSalaryPayable(row, managerId) && carriesForeignReceipt(row, managerId)
    ? receiptChanged()
    : outOfScope()
}

/**
 * The claim his pay (a SALARY: PENDING) or settle (an IOU: PENDING_PAYMENT) needs, live. A row that
 * left it keeps the answer its path gives a claim that matched nothing (fix round 10).
 */
function assertManagerRowStillPending(facts: ManagerRowFacts): void {
  if (facts.type === 'SALARY') {
    if (facts.status !== 'PENDING' || facts.deletedAt !== null) {
      throw apiError('FINANCE_TRANSACTION_NOT_PENDING', HttpStatus.BAD_REQUEST)
    }
  } else if (facts.status !== 'PENDING_PAYMENT' || facts.deletedAt !== null) {
    throw apiError('FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING', HttpStatus.BAD_REQUEST)
  }
}

type ReceiptRef = Pick<ManagerRowFacts, 'receiptDocumentId' | 'receiptExternalUrl'>

/**
 * A MANAGER's pay or company settle of a row that already carries a receipt (owner decision
 * 2026-12-08; fix round 7, SO-1 + SO-2; supersedes the round-6 SO-6 403). One read of the row in his
 * scope (`loadManagerRowFacts`) decides:
 * - a receipt he did not bind (`carriesForeignReceipt`) is kept: `keep` is true, the pay writes no
 *   receipt and the mandatory-receipt rule is met by the kept one; a receipt he sends is refused;
 * - his own receipt, or none: `keep` is false, and the receipt he sends is mandatory as before.
 * `prev` is the receipt the claim re-asserts (`managerReceiptWriteGuard`). `read` is the row the pay
 * already read: no receipt there needs no read; a receipt or status that moved since is refused.
 * A settle passes no `read`: its facts are the compare base. A row outside his scope is the scope 403.
 * Fix round 10 (CPY-L-1): a refusal on a row in his scope is the receipt state, not his scope: a row
 * no longer pending answers as its claim would (`assertManagerRowStillPending`), any other the 409
 * `FINANCE_MANAGER_RECEIPT_CHANGED` (his dialog is stale). Nothing is written on any refusal.
 * A kept receipt stays as it is in every currency (fix round 9 withdraws the fix-8 USDT rule: an
 * ADMIN receipt edit applies no currency rule either); the receipt he sends is the caller's to check.
 */
export async function managerPayKeepsReceipt(
  conn: Pick<DrizzleTx, 'select'>,
  managerId: string,
  rowId: string,
  sent: {
    receiptDocumentId?: string | null | undefined
    receiptExternalUrl?: string | null | undefined
  },
  read?: ReceiptRef & Pick<ManagerRowFacts, 'status'>,
): Promise<{ keep: boolean; prev: ReceiptRef }> {
  if (read && read.receiptDocumentId === null && read.receiptExternalUrl === null) {
    return { keep: false, prev: { receiptDocumentId: null, receiptExternalUrl: null } }
  }
  const facts = await loadManagerRowFacts(conn, managerId, rowId)
  if (!facts) throw outOfScope()
  const keep = carriesForeignReceipt(facts, managerId)
  const sends = Boolean(sent.receiptDocumentId) || Boolean(sent.receiptExternalUrl)
  if ((read && !sameReceiptState(facts, read)) || (keep && sends)) {
    assertManagerRowStillPending(facts)
    throw receiptChanged()
  }
  return {
    keep,
    prev: {
      receiptDocumentId: facts.receiptDocumentId,
      receiptExternalUrl: facts.receiptExternalUrl,
    },
  }
}
