import { z } from 'zod'

// ---------------------------------------------------------------------------
// Owner 2026-12-20: a MANAGER creates and pays the salary of any active JUNIOR or HR but himself.
// The rule's roles live here once (the API scope, the row predicate and the recipients read). Only
// id + displayName + role leave the API: no contact, no salary amount.
// ---------------------------------------------------------------------------

export const MANAGER_SALARY_RECEIVER_ROLES = ['JUNIOR', 'HR'] as const

export const salaryRecipientSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string(),
  role: z.enum(MANAGER_SALARY_RECEIVER_ROLES),
})
export type SalaryRecipient = z.infer<typeof salaryRecipientSchema>

export const salaryRecipientsResponseSchema = z.array(salaryRecipientSchema)
export type SalaryRecipientsResponse = z.infer<typeof salaryRecipientsResponseSchema>
