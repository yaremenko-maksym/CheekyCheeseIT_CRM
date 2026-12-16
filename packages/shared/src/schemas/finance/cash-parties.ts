import { z } from 'zod'

// ---------------------------------------------------------------------------
// Manager finance parity (D-API): the ADMINs a MANAGER may name as the paying or receiving party
// of a cash row. Only id + displayName: no other personal data leaves the API.
// ---------------------------------------------------------------------------

export const cashPartySchema = z.object({
  id: z.string().uuid(),
  displayName: z.string(),
})
export type CashParty = z.infer<typeof cashPartySchema>

export const cashPartiesResponseSchema = z.array(cashPartySchema)
export type CashPartiesResponse = z.infer<typeof cashPartiesResponseSchema>
