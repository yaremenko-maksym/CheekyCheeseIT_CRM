import { z } from 'zod'
import { currencySchema } from '@crm/shared'
import type { Currency, DialogTxType } from './shared'

const lastChoiceSchema = z.object({
  type: z.string(),
  currency: currencySchema,
  projectId: z.string(),
})

/** What this person saved last on this device (spec «Smart prefill»); it never leaves the device. */
export type LastChoice = { type: DialogTxType; currency: Currency; projectId: string }

const keyOf = (userId: string) => `crm:new-transaction:${userId}`

/** `null` when nothing usable is stored; a blocked or broken storage counts as an empty one. */
export function readLastChoice(
  userId: string,
  availableTypes: readonly DialogTxType[],
): LastChoice | null {
  try {
    // Stryker disable next-line StringLiteral: neither '' nor a placeholder is JSON, so both end in the catch.
    const stored = lastChoiceSchema.parse(JSON.parse(localStorage.getItem(keyOf(userId)) ?? ''))
    const type = availableTypes.find((kind) => kind === stored.type)
    return type ? { ...stored, type } : null
  } catch {
    return null
  }
}

export function saveLastChoice(userId: string, choice: LastChoice): void {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify(choice))
  } catch {
    // Private mode or a full storage: the next form opens on its defaults.
  }
}
