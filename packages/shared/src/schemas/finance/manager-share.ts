import { z } from 'zod'

// ---------------------------------------------------------------------------
// Manager-role plan PR 5a — the three ADMIN-only manager share setters
// (`PATCH users/:id/manager-share`, `teams/:id/manager-share`, `projects/:id/manager-share`).
// ---------------------------------------------------------------------------

const managerSharePercentValue = z.number().int().min(0).max(100).nullable()

/**
 * Body of every manager share setter: a whole percent 0-100, or `null` to clear that level (the
 * resolver then falls through to the next one). Strict: an unknown key is a 400, not ignored.
 */
export const managerSharePercentBodySchema = z
  .object({ managerSharePercent: managerSharePercentValue })
  .strict()
export type ManagerSharePercentBody = z.infer<typeof managerSharePercentBodySchema>

/** Response of every manager share setter: the target id and the value now stored. */
export const managerSharePercentResponseSchema = z.object({
  id: z.string().uuid(),
  managerSharePercent: managerSharePercentValue,
})
export type ManagerSharePercentResponse = z.infer<typeof managerSharePercentResponseSchema>

/**
 * Manager-role plan PR 5c: body of the ADMIN-only row-level edit of the manager attribution of a
 * SALARY or MANAGER_SETTLEMENT expense row (`PATCH transactions/:id/manager-attribution`). Both
 * keys required; a percent without a manager is refused (a percent belongs to someone). Strict.
 */
export const transactionManagerAttributionBodySchema = z
  .object({
    managerId: z.string().uuid().nullable(),
    managerSharePercent: managerSharePercentValue,
  })
  .strict()
  .refine((b) => b.managerId !== null || b.managerSharePercent === null, {
    path: ['managerSharePercent'],
    message: 'A percent requires a manager',
  })
export type TransactionManagerAttributionBody = z.infer<
  typeof transactionManagerAttributionBodySchema
>
