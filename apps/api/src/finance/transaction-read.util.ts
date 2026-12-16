import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { and, eq } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import * as schema from '../database/schema'
import { transactions, type Transaction } from '../database/schema'
import { managerPaidRowSql, receiptAttachActorSql } from './manager-cash-write.policy'
import { isFormerPartner, juniorOnHisProject, managerReadScope } from './manager-money-scope.util'
import { mapTx, mapTxForManagerRead, type TxWithRelations } from './transaction-mapper.util'
import {
  assertTransactionReadAccess,
  assertTransactionVisible,
} from './transaction-visibility.util'

/**
 * Loads one transaction (with relations) for a viewer: NOT_FOUND -> visibility
 * guard -> read-access guard -> payoutRequest enrichment -> counterparty masking
 * (via mapTx). Extracted verbatim from `TransactionsService.findOne`
 * (giant decomposition WC-L4); the guard ORDER is security-relevant and must not
 * change: visibility BEFORE read-access BEFORE masking.
 */
export async function loadTransactionForViewer(
  db: NodePgDatabase<typeof schema>,
  id: string,
  currentUser: SessionUser,
) {
  const tx = (await db.query.transactions.findFirst({
    where: eq(transactions.id, id),
    with: {
      // task-counterparty-role-masking: `role` drives ADMIN-party masking in mapTx.
      sender: { columns: { displayName: true, role: true } },
      receiver: { columns: { displayName: true, role: true, archivedAt: true } },
      project: { columns: { name: true, archivedAt: true } },
      payoutRequest: {
        columns: { seniorId: true, incomeAmount: true, payableAmount: true },
      },
      // Fix round 5 (SO-1): who bound the receipt (`isManagerOwnReceipt`, MANAGER only).
      receiptDocument: { columns: { uploadedBy: true } },
    },
    extras: {
      receiptAttachActorId: receiptAttachActorSql.as('receipt_attach_actor_id'),
      // G4 (design 2026-12-12 §5.3): his junior's salary names its payee (`isManagerSalaryRow`).
      ...(currentUser.role === 'MANAGER'
        ? {
            juniorOnHisProject: juniorOnHisProject(currentUser.id).as('junior_on_his_project'),
            // D-RECEIPT: his PAY entry on the row (`isManagerOwnReceipt`).
            paidByHim: managerPaidRowSql(currentUser.id).as('paid_by_him'),
          }
        : {}),
    },
  })) as TxWithRelations | undefined

  if (!tx) throw apiError('FINANCE_TRANSACTION_NOT_FOUND', HttpStatus.NOT_FOUND)
  // AC2: hidden from every non-ADMIN viewer, regardless of
  // ownership — MUST run before assertTransactionReadAccess (see that guard's doc).
  assertTransactionVisible(tx, currentUser)
  // Manager-role plan PR 7a (AC 5): a MANAGER reads a row only inside `managerMoneyScope` (its
  // manager snapshot is his, or it is his own cash), stripped (item 11); any other row is 403.
  // Former partner history (design 2026-12-12 §5.1): a former partner also reads every pre-cutoff
  // row (`managerReadScope`), read-only, through the history allowlist (`mapTxForManagerRead`).
  if (currentUser.role === 'MANAGER') {
    const formerPartner = await isFormerPartner(db, currentUser.id)
    const inScope = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.id, tx.id), managerReadScope(currentUser.id, formerPartner)))
      .limit(1)
    if (inScope.length === 0) throw new ForbiddenException()
    // Both projections null `payoutRequest`, so neither needs `enrichPayoutRequest`.
    return mapTxForManagerRead(tx, currentUser, formerPartner)
  }
  assertTransactionReadAccess(tx, currentUser)
  // (masking of the internal counterparty happens in mapTx below via `currentUser`)
  await enrichPayoutRequest(db, tx)
  return mapTx(tx, currentUser)
}

/** Enrich payoutRequest with seniorSharePercent snapshot from first linked income tx (mutates). */
async function enrichPayoutRequest(db: NodePgDatabase<typeof schema>, tx: TxWithRelations) {
  if (tx.payoutRequest && tx.payoutRequestId) {
    const firstIncome = await db.query.transactions.findFirst({
      where: and(
        eq(transactions.payoutRequestId, tx.payoutRequestId),
        eq(transactions.type, 'SENIOR_INCOME'),
      ),
    })
    if (firstIncome) {
      const firstIncomeSource = (
        firstIncome as Transaction & {
          seniorSharePercentSource?: string | null
        }
      ).seniorSharePercentSource
      tx.payoutRequest = {
        ...tx.payoutRequest,
        seniorSharePercent: firstIncome.seniorSharePercent,
        // task-team-senior-share-override. Propagate the source from the
        // originating SENIOR_INCOME so PayoutContent renders the badge.
        seniorSharePercentSource: (firstIncomeSource ?? null) as
          'PROJECT' | 'TEAM' | 'USER_DEFAULT' | null,
      }
    }
  }
}
