import { HttpStatus } from '@nestjs/common'
import { apiError } from '../common/api-error'
import { projects } from '../database/schema'

/**
 * The project rules of the two ADMIN income routes. Each route runs its own twice: before its
 * transaction, and on the locked project row.
 */
export type IncomeProject = Pick<
  typeof projects.$inferSelect,
  'seniorId' | 'dropId' | 'paymentType'
>

/** `createAdminIncome` is for the caller's own project. */
export function assertOwnProject(project: IncomeProject, userId: string): void {
  if (project.seniorId !== userId) {
    throw apiError('FINANCE_INCOME_OWN_PROJECTS_ONLY', HttpStatus.FORBIDDEN)
  }
}

/**
 * `createAdminIncome` books no obligations, so it refuses each project where somebody else is owed a
 * share:
 *  - a USDT project: its senior and drop are booked only by `declareUsdtProjectIncome`. The web dialog
 *    picks the route by `project.paymentType`; this stops a direct API call.
 *  - a project with a drop (manager-role plan PR 5b, AC 3): the drop declares the income
 *    (`createDropIncome`) and his share is booked from it. In every period, not only the new one: a
 *    backdated income without the drop's share is the same gap.
 */
export function assertNoShareOwed(project: IncomeProject): void {
  if (project.paymentType === 'USDT') {
    throw apiError('FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE', HttpStatus.BAD_REQUEST)
  }
  if (project.dropId) {
    throw apiError('FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN', HttpStatus.BAD_REQUEST)
  }
}

/**
 * `declareUsdtProjectIncome` is ONLY for USDT-payment projects (D2). FOP/GIG income is declared by the
 * SENIOR/DROP themselves via createSeniorIncome/DropIncome.
 */
export function assertUsdtProject(project: IncomeProject): void {
  if (project.paymentType !== 'USDT') {
    throw apiError('FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH', HttpStatus.BAD_REQUEST)
  }
}

/** What both income routes read of the locked project: its status and an `IncomeProject`. */
export const LOCKED_PROJECT = {
  status: projects.status,
  paymentType: projects.paymentType,
  seniorId: projects.seniorId,
  dropId: projects.dropId,
}
