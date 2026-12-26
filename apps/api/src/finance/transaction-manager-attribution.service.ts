import { BadRequestException, HttpStatus, Injectable } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import {
  managerSharePercentSourceSchema,
  transactionManagerAttributionBodySchema,
  type SessionUser,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { isAssignableManager } from '../common/manager-assign'
import { DatabaseService } from '../database/database.service'
import { transactionAuditLog, transactions, users } from '../database/schema'
import type { ManagerShareSnapshot } from './manager-share-snapshot.util'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'

export type TransactionManagerAttribution = ManagerShareSnapshot & { id: string }

type AttributionRow = {
  type: string
  status: string
  expenseScope: string | null
  periodMonth: string
  receiver: { role: string } | null
}

/**
 * Manager-role plan PR 5c (AC 1, AC 4): which rows take an ADMIN-set manager attribution. A junior
 * SALARY after the cutoff that is not PAID yet (its manager is the PR 7b payer key, fixed once
 * paid), and a MANAGER_SETTLEMENT expense, which always keeps a manager. Everything else is
 * refused: HR and legacy salaries carry none (AC 1); a PROJECT expense follows its project.
 */
export function assertAttributionEditable(row: AttributionRow, managerId: string | null): void {
  const isJuniorSalary =
    row.type === 'SALARY' &&
    row.receiver?.role === 'JUNIOR' &&
    row.periodMonth > LEGACY_LAST_PERIOD_MONTH
  // The window opens only on an unpaid salary, so a PAID one was paid while it was open.
  if (isJuniorSalary && row.status === 'PAID') {
    throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.BAD_REQUEST)
  }
  const isSettlement =
    row.type === 'EXPENSE' && row.expenseScope === 'MANAGER_SETTLEMENT' && managerId !== null
  if (!isJuniorSalary && !isSettlement) {
    throw new BadRequestException(
      'Only a junior SALARY after the cutoff that is not paid yet, or a manager settlement, takes a manager attribution',
    )
  }
}

/**
 * Manager-role plan PR 5c: the ADMIN-only row-level edit of the manager snapshot (`managerId`, %)
 * on a junior SALARY or a MANAGER_SETTLEMENT expense, audited old -> new in
 * `transaction_audit_log`. The route carries `@Roles('ADMIN')`; this service refuses every other
 * role again, before the body is read.
 *
 * Concurrency design (#1578): one lock, the transactions row `FOR UPDATE`, taken first and re-read
 * under it, so `before` holds until the update and its audit row commit. The manager row is a plain
 * READ COMMITTED read (best effort, as on every snapshot writer); nothing else is locked.
 */
@Injectable()
export class TransactionManagerAttributionService {
  constructor(private readonly db: DatabaseService) {}

  async setAttribution(
    actor: SessionUser,
    id: string,
    body: unknown,
  ): Promise<TransactionManagerAttribution> {
    if (actor.role !== 'ADMIN') throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    const { managerId, managerSharePercent } = transactionManagerAttributionBodySchema.parse(body)
    // Under impersonation the audit row names the real operator, not the impersonated user.
    const actorId = actor.impersonatorId ?? actor.id

    return this.db.db.transaction(async (tx) => {
      // Relational `query.*` cannot lock, so the lock is a core select (`lockAndReread` pattern).
      const locked = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.id, id))
        .for('update')
        .limit(1)
      const row =
        locked.length > 0
          ? await tx.query.transactions.findFirst({
              where: eq(transactions.id, id),
              columns: {
                type: true,
                status: true,
                deletedAt: true,
                expenseScope: true,
                periodMonth: true,
                managerId: true,
                managerSharePercent: true,
                managerSharePercentSource: true,
              },
              with: { receiver: { columns: { role: true } } },
            })
          : undefined
      if (!row) throw apiError('FINANCE_TRANSACTION_NOT_FOUND', HttpStatus.NOT_FOUND)
      if (row.deletedAt) {
        throw apiError('FINANCE_TRANSACTION_DELETED_RESTORE_FIRST', HttpStatus.BAD_REQUEST)
      }
      assertAttributionEditable(row, managerId)
      if (managerId !== null) {
        const manager = await tx.query.users.findFirst({
          where: eq(users.id, managerId),
          columns: { role: true, archivedAt: true },
        })
        if (!isAssignableManager(manager)) {
          throw apiError('MANAGER_ASSIGN_NOT_A_MANAGER', HttpStatus.BAD_REQUEST)
        }
      }

      const after: ManagerShareSnapshot = {
        managerId,
        managerSharePercent,
        managerSharePercentSource: managerSharePercent === null ? null : 'ADMIN',
      }
      // The column is a varchar; a value outside the enum is recorded as unknown, never cast.
      const source = managerSharePercentSourceSchema.safeParse(row.managerSharePercentSource)
      const before: ManagerShareSnapshot = {
        managerId: row.managerId,
        managerSharePercent: row.managerSharePercent,
        managerSharePercentSource: source.success ? source.data : null,
      }
      const unchanged =
        before.managerId === after.managerId &&
        before.managerSharePercent === after.managerSharePercent &&
        before.managerSharePercentSource === after.managerSharePercentSource
      if (!unchanged) {
        await tx
          .update(transactions)
          .set({ ...after, updatedAt: new Date() })
          .where(eq(transactions.id, id))
        await tx.insert(transactionAuditLog).values({
          actorId,
          targetId: id,
          action: 'MANAGER_ATTRIBUTION_CHANGE',
          metadata: { managerShare: { before, after } },
        })
      }
      return { id, ...after }
    })
  }
}
