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
  // Number(null | undefined | '' | '  ') is 0 or NaN, never > 0.
  return Number(value) > 0
}

/** The stored row an update starts from. */
export interface SalaryRuleBefore {
  role: string
  monthlySalary: unknown
}

/**
 * Same stored salary: NULL only equals NULL (so NULL -> 0 is a change), numbers compare by value
 * ('0.00' equals 0). Mirrors the API's `changedEntitlementFields` numeric comparison.
 */
function sameSalary(a: unknown, b: unknown): boolean {
  const x = a ?? null
  const y = b ?? null
  if (x === null || y === null) return x === y
  return Number(x) === Number(y)
}

/**
 * True when the write must be refused: the resulting role is JUNIOR / HR, the resulting salary is
 * missing, and the write either creates the user (`before` absent), changes the role, or changes the
 * stored salary (removing one, or NULL -> 0, QA-L-2). A legacy JUNIOR / HR stored without a salary
 * whose role and salary value stay as they are is not refused, so its unrelated edits still save (no
 * data migration).
 */
export function isMonthlySalaryMissing(
  role: string,
  monthlySalary: unknown,
  before?: SalaryRuleBefore,
): boolean {
  if (!SALARY_REQUIRED_ROLES.has(role) || hasMonthlySalary(monthlySalary)) return false
  if (!before) return true
  return before.role !== role || !sameSalary(before.monthlySalary, monthlySalary)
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
