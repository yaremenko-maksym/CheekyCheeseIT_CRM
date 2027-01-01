import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { transactionAmountTextError } from '@/lib/amount-text-error'
import { txLinkError } from '@/lib/tx-hash'
import { editFormOf, type EditForm } from '../../../edit-request'

export type EditField = 'amount' | 'category' | 'dateReason' | 'receipt'
export type EditErrors = Partial<Record<EditField, string | null | undefined>>

/** Errors show once the save was pressed, and leave a field as soon as it changes. */
export function useEditErrors(form: EditForm, errors: EditErrors) {
  const [shownFor, setShownFor] = useState<Partial<EditForm>>({})
  return {
    wrong: (Object.keys(errors) as EditField[]).filter((field) => errors[field]),
    show: (fields: readonly EditField[]) =>
      setShownFor(Object.fromEntries(fields.map((field) => [field, form[field]]))),
    of: (field: EditField): string | undefined =>
      (field in shownFor && shownFor[field] === form[field] && errors[field]) || undefined,
  }
}

/** The rules both edit forms share. A stored value that is not sent is never asked to be corrected. */
export function useCommonErrors(
  tx: TransactionDto,
  form: EditForm,
  isExplorerOnly = false,
): EditErrors {
  const { t } = useLingui()
  const { receipt } = form
  return {
    amount:
      form.amount === editFormOf(tx).amount && form.currency === tx.currency
        ? null
        : transactionAmountTextError(form.amount),
    receipt:
      // Stryker disable next-line ConditionalExpression,StringLiteral: a removed receipt has no upload and no link, so the rules below pass it too.
      !receipt || receipt === 'removed'
        ? null
        : receipt.uploadId && !receipt.documentId
          ? t`Чек ще завантажується`
          : receipt.externalUrl === tx.receiptExternalUrl
            ? null
            : txLinkError(receipt.externalUrl, isExplorerOnly),
  }
}
