import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { receiptMandatoryError } from '@crm/shared'
import { transactionAmountTextError } from '@/lib/amount-text-error'
import { translateZodMessage } from '@/lib/axios-utils'
import { txLinkError } from '@/lib/tx-hash'
import type { ReceiptState } from '../../ReceiptInput'
import type { ExpenseScope } from '@crm/shared'
import type { Currency, DialogTxType } from './shared'

type CreateTransactionValidatorArgs = {
  amount: string
  receipt: ReceiptState
  type: DialogTxType
  projectId: string
  showReceipt: boolean
  effectiveCurrency: Currency
  isAdmin: boolean
  receiverId: string
  expenseScope: ExpenseScope
  category: string
  /** The day is older than the backdating window and nothing says why. */
  lacksBackdateReason: boolean
}

// PR #1629 QA-LOW-1: the API requires a category (`min(1)`); say so inline, not as its raw 400.
export function expenseCategoryError(category: string): string | null {
  return category.trim() ? null : i18n._(msg`Вкажіть категорію витрати`)
}

// AC4: collect ALL validation errors up front (keyed by field) so the user
// sees every problem inline at once. The returned `validate` yields an empty
// object when the form is valid.
export function useCreateTransactionValidator({
  amount,
  receipt,
  type,
  projectId,
  showReceipt,
  effectiveCurrency,
  isAdmin,
  receiverId,
  expenseScope,
  category,
  lacksBackdateReason,
}: CreateTransactionValidatorArgs) {
  const { t } = useLingui()
  return function validate(): Record<string, string> {
    const errors: Record<string, string> = {}
    const amountError = transactionAmountTextError(amount)
    if (amountError) errors.amount = amountError

    const receiptDocumentId = receipt.mode === 'file' ? receipt.documentId : null
    const receiptExternalUrl = receipt.mode === 'url' ? receipt.externalUrl || null : null

    if (type === 'ADMIN_INCOME' || type === 'SENIOR_INCOME' || type === 'DROP_INCOME') {
      if (!projectId) errors.project = t`Виберіть проєкт`
    }
    // Owner 2026-12-12: the scope's target is required, mirroring `refineExpenseScope`.
    if (type === 'EXPENSE' && expenseScope === 'PROJECT' && !projectId) {
      errors.project = t`Виберіть проєкт`
    }
    if (type === 'EXPENSE' && expenseScope === 'MANAGER_SETTLEMENT' && !receiverId) {
      errors.receiver = t`Виберіть менеджера`
    }
    const categoryError = type === 'EXPENSE' ? expenseCategoryError(category) : null
    if (categoryError) errors.category = categoryError
    // task-receipts-frontend: mandatory + currency-aware (USDT → explorer-only)
    // for ALL showReceipt types now — delegates to the SAME shared pure
    // function the backend refine calls, so the client/server error text and
    // rules never drift (design-spec §3.1).
    if (showReceipt) {
      const receiptError =
        txLinkError(receiptExternalUrl, effectiveCurrency === 'USDT') ??
        receiptMandatoryError({ receiptDocumentId, receiptExternalUrl }, effectiveCurrency)
      // fix-round 1 (CR-M-1): `receiptMandatoryError` now returns a
      // `zod.<CODE>` key, not prose — translate it through the catalog
      // before showing it. `txLinkError` returns a text, which is shown as it is.
      if (receiptError) errors.receipt = translateZodMessage(receiptError) ?? receiptError
    }
    // task-admin-income-unified (§2, was task-drop-share-override-and-receiver
    // Surface B). ADMIN now ALWAYS picks an explicit receiver for ADMIN_INCOME
    // — both routes (createAdminIncome and declareUsdtProjectIncome) — no
    // default pre-selection (same "deliberate choice each time" convention the
    // USDT flow already had).
    if (type === 'ADMIN_INCOME' && isAdmin) {
      if (!receiverId) errors.receiver = t`Виберіть отримувача`
    }
    if (type === 'SALARY') {
      // Stryker disable next-line ConditionalExpression: `CreateTransactionDialog.accountant.test.tsx`'s "SALARY with no receiver" case pins the STRING but a `true`-literal mutant is unobservable there — no OTHER test in this suite submits SALARY with a receiver picked to exercise the negative case.
      if (!receiverId) errors.receiver = t`Виберіть співробітника`
    }
    // Manager-role plan PR 9: the MANAGER_PAYOUT receiver is always picked explicitly.
    if (type === 'MANAGER_PAYOUT' && !receiverId) errors.receiver = t`Виберіть менеджера`
    if (lacksBackdateReason) errors.backdateReason = t`Вкажіть, чому дата така давня`
    return errors
  }
}
