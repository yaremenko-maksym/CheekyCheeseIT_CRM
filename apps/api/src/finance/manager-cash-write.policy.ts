import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { projects, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { canWriteBatchCash } from './cash-manager-snapshot.util'
import { resolveTransactionDate } from './transaction-date.util'
import { resolveTransactionDateWithPolicy } from './transaction-date-policy'

/**
 * Manager-role plan PR 7b (design §4.6): the cash write paths are "ADMIN, or the MANAGER of that
 * row's snapshot". Each service calls these asserts; the controller `@Roles` is only the first
 * gate. An ADMIN is never constrained here, so his behaviour is byte-identical to before.
 */

type CashActor = { id: string; role: string }

/** ADMIN or MANAGER enters a cash write path; every other role keeps the bare 403 it always had. */
export function assertCashWriterRole(user: CashActor): void {
  if (user.role !== 'ADMIN' && user.role !== 'MANAGER') throw new ForbiddenException()
}

/** The rows a write touches must carry the caller's own post-cutoff snapshot (ADMIN: any row). */
export function assertManagerCashScope(
  user: CashActor,
  rows: readonly { managerId: string | null; periodMonth: string }[],
): void {
  if (!canWriteBatchCash(user, rows)) {
    throw apiError('FINANCE_MANAGER_CASH_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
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
  if (user.role === 'MANAGER' && row.createdBy !== user.id) {
    throw apiError('FINANCE_MANAGER_CASH_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
}

/**
 * A MANAGER's write names a project that exists and is not archived: an archived project is out
 * of his scope (owner Q1), so his read-back could not show the row. No project is out of scope.
 */
export async function assertManagerProjectLive(
  conn: DrizzleTx,
  projectId: string | null,
): Promise<void> {
  const project = projectId
    ? await conn.query.projects.findFirst({
        where: eq(projects.id, projectId),
        columns: { archivedAt: true },
      })
    : undefined
  if (!project || project.archivedAt !== null) {
    throw apiError('FINANCE_MANAGER_CASH_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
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
 * A MANAGER settles only an IOU whose source row carries his own post-cutoff snapshot. Read before
 * any obligation lookup, so an unknown id answers the same 403 as another manager's (no oracle).
 */
export async function assertManagerIouScope(
  conn: { query: { transactions: Pick<DrizzleTx['query']['transactions'], 'findFirst'> } },
  user: CashActor,
  sourceTransactionId: string,
): Promise<void> {
  if (user.role !== 'MANAGER') return
  const row = await conn.query.transactions.findFirst({
    where: eq(transactions.id, sourceTransactionId),
    columns: { managerId: true, periodMonth: true },
  })
  if (!row) throw apiError('FINANCE_MANAGER_CASH_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  assertManagerCashScope(user, [row])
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
