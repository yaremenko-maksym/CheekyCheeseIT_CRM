import { BadRequestException, HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { ExpenseScope } from '@crm/shared'
import { apiError } from '../common/api-error'
import { isAssignableManager } from '../common/manager-assign'
import { projects, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { NO_MANAGER, resolveManagerShareSnapshot } from './manager-share-snapshot.util'
import type { ManagerShareSnapshot } from './manager-share-snapshot.util'
import { resolveManagerShare } from './manager-share-resolver'

export type ExpenseAttributionInput = {
  expenseScope?: ExpenseScope | undefined
  projectId?: string | undefined
  managerId?: string | undefined
}

export type ExpenseAttribution = ManagerShareSnapshot & {
  expenseScope: ExpenseScope
  projectId: string | null
}

/**
 * Manager-role plan PR 5c, AC 4 (design §4.5): what a new expense writes besides its money.
 * GENERAL (also an absent scope): no project, no manager. PROJECT: the project and its income
 * snapshot (`resolveManagerShareSnapshot`). MANAGER_SETTLEMENT: the manager at his user default
 * at write time, editable by ADMIN on the row later.
 *
 * Read on the insert's own transaction (#1578 concurrency design: READ COMMITTED, best-effort).
 * The scope fields are re-checked here, not only in the Zod schema at the controller.
 */
export async function resolveExpenseAttribution(
  conn: DrizzleTx,
  input: ExpenseAttributionInput,
): Promise<ExpenseAttribution> {
  const expenseScope = input.expenseScope ?? 'GENERAL'
  const wantsProject = expenseScope === 'PROJECT'
  const wantsManager = expenseScope === 'MANAGER_SETTLEMENT'
  if (
    wantsProject !== (input.projectId !== undefined) ||
    wantsManager !== (input.managerId !== undefined)
  ) {
    throw new BadRequestException('Expense scope fields do not match the scope')
  }

  if (input.projectId !== undefined) {
    const project = await conn.query.projects.findFirst({
      where: eq(projects.id, input.projectId),
      columns: { id: true },
    })
    if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
    const snapshot = await resolveManagerShareSnapshot(conn, input.projectId)
    return { expenseScope, projectId: input.projectId, ...snapshot }
  }

  if (input.managerId !== undefined) {
    const manager = await conn.query.users.findFirst({
      where: eq(users.id, input.managerId),
      columns: { managerSharePercent: true, archivedAt: true, role: true },
    })
    if (!isAssignableManager(manager)) {
      throw apiError('MANAGER_ASSIGN_NOT_A_MANAGER', HttpStatus.BAD_REQUEST)
    }
    const resolved = resolveManagerShare({
      project: { managerId: input.managerId, managerSharePercentOverride: null },
      manager: manager ?? null,
      // Stryker disable next-line ArrayDeclaration: equivalent — resolveManagerShare reads only `managerSharePercentOverride` of a team, absent on any injected element.
      teams: [],
    })
    return {
      expenseScope,
      projectId: null,
      managerId: resolved.managerId,
      managerSharePercent: resolved.percent,
      managerSharePercentSource: resolved.source,
    }
  }

  return { expenseScope, projectId: null, ...NO_MANAGER }
}
