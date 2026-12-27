import { amountsDiffer, type AdminUpdateTransactionDto, type TransactionDto } from '@crm/shared'

/**
 * The amount, currency and notes to put in an edit payload: only what the user
 * changed. The window can be open on an older copy of the
 * row, and a field sent back untouched would overwrite what somebody else saved
 * meanwhile.
 *
 * Amount and currency travel together: one of them alone would be read with the
 * other half of somebody else's edit.
 */
export function changedMoneyFields(
  tx: Pick<TransactionDto, 'amount' | 'currency' | 'notes'>,
  form: {
    amount: number
    currency: NonNullable<AdminUpdateTransactionDto['currency']>
    notes: string
  },
): Pick<AdminUpdateTransactionDto, 'amount' | 'currency' | 'notes'> {
  const sumChanged = amountsDiffer(form.amount, Number(tx.amount)) || form.currency !== tx.currency
  return {
    ...(sumChanged && { amount: form.amount, currency: form.currency }),
    ...(form.notes !== (tx.notes ?? '') && { notes: form.notes || null }),
  }
}
