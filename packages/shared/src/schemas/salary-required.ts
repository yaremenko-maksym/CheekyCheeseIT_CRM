import type { z } from 'zod'

/**
 * Owner decision 2026-12-06 / 2026-12-08: every JUNIOR and every HR has a monthly salary (the
 * salary cron mints a junior's PENDING salary from `monthlySalary`; one without it gets no row).
 * The rule lives here once: the create schemas refine on it, the API's `updateUserRow` choke point
 * checks every update against it, and the web user dialog validates the salary field with it.
 */
export const SALARY_REQUIRED_ROLES: ReadonlySet<string> = new Set(['JUNIOR', 'HR'])

/** "Has a salary" = a finite amount above zero. Accepts a number or the numeric string Drizzle returns. */
export function hasMonthlySalary(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === 'string' && value.trim() === '') return false
  return Number(value) > 0
}

/** The stored row an update starts from. */
export interface SalaryRuleBefore {
  role: string
  monthlySalary: unknown
}

/**
 * True when the write must be refused: the resulting role is JUNIOR / HR, the resulting salary is
 * missing, and the write either creates the user (`before` absent), changes the role, or removes a
 * salary the row has. A legacy JUNIOR / HR stored without a salary whose role stays and whose salary
 * stays missing is not refused, so its unrelated edits still save (no data migration).
 */
export function isMonthlySalaryMissing(
  role: string,
  monthlySalary: unknown,
  before?: SalaryRuleBefore,
): boolean {
  if (!SALARY_REQUIRED_ROLES.has(role) || hasMonthlySalary(monthlySalary)) return false
  if (!before) return true
  return before.role !== role || hasMonthlySalary(before.monthlySalary)
}

/** `superRefine` step for the create schemas: the issue sits on `monthlySalary`. */
export function refineMonthlySalaryRequired(
  data: { role: string; monthlySalary?: number | null | undefined },
  ctx: z.RefinementCtx,
): void {
  if (isMonthlySalaryMissing(data.role, data.monthlySalary)) {
    ctx.addIssue({
      code: 'custom',
      message: 'zod.MONTHLY_SALARY_REQUIRED',
      path: ['monthlySalary'],
    })
  }
}
