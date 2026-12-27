import { amountsDiffer, type TransactionDto } from '@crm/shared'
import { parseStrictAmount } from '@/lib/utils'

/**
 * The amount, currency and note of an edit payload: only what differs from the row the form was
 * loaded from, because the server reads a missing field as "unchanged".
 *
 * Amount and currency travel together. The server would take one alone and keep its own stored
 * other half, which may be newer than the one on screen: a sum nobody has seen.
 */
export function changedAmountAndNotes<Currency extends string>(
  tx: Pick<TransactionDto, 'amount' | 'currency' | 'notes'>,
  form: { amount: string; currency: Currency; notes: string },
): { amount?: number; currency?: Currency; notes?: string | null } {
  const amount = parseStrictAmount(form.amount)
  const moneyChanged = amountsDiffer(amount, Number(tx.amount)) || form.currency !== tx.currency
  return {
    ...(moneyChanged && { amount, currency: form.currency }),
    ...(form.notes !== (tx.notes ?? '') && { notes: form.notes || null }),
  }
}
