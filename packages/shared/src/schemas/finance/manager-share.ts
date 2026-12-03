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
