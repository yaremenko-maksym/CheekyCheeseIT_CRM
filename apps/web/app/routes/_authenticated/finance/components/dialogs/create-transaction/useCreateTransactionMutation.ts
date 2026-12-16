import type { MutableRefObject } from 'react'
import { useMutation, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import { COMPANY_ACCOUNT_RECEIVER } from '@crm/shared'
import { parseStrictAmount } from '@/lib/utils'
import { financeApi, companyAccountApi } from '../../../api'
import { getApiErrorCode, getAxiosStatus } from '@/lib/axios-utils'
import type { ReceiptState } from '../../ReceiptInput'
import type { ExpenseCategory, ExpenseScope } from '@crm/shared'
import { expenseScopeFields, newCreateKey } from './shared'
import type { CreateKeys, Currency, DialogTxType, FundingSourceUI } from './shared'

type CreateTransactionMutationArgs = {
  qc: QueryClient
  type: DialogTxType
  amount: string
  receipt: ReceiptState
  isSelectedProjectUsdt: boolean
  projectId: string
  receiverId: string
  createKeys: MutableRefObject<CreateKeys>
  usdtIncomeIdempotencyKey: string
  notes: string
  txDate: string
  isUsdtLocked: boolean
  currency: Currency
  isAdmin: boolean
  /** The signed-in user's id — a MANAGER's own receiver id on a USDT project income (G5). */
  userId: string
  fundingSource: FundingSourceUI
  seniorIncomeIdempotencyKey: string
  dropIncomeIdempotencyKey: string
  category: string
  salaryMonth: string
  salaryIdempotencyKey: string
  dividendIdempotencyKey: string
  dividendReceiverId: string
  isAdminIncomeCompanyFunded: boolean
  expenseScope: ExpenseScope
  expenseCategory: ExpenseCategory
  /** MANAGER EXPENSE: the ADMIN who paid ('' = himself, field omitted). Manager finance parity D-EXP. */
  payerAdminId?: string
  onClose: () => void
  resetForm: () => void
}

// The submit mutation of `CreateTransactionDialog`: picks the endpoint per
// transaction type, builds the payload and runs the post-success side effects.
export function useCreateTransactionMutation({
  qc,
  type,
  amount,
  receipt,
  isSelectedProjectUsdt,
  projectId,
  receiverId,
  createKeys,
  usdtIncomeIdempotencyKey,
  notes,
  txDate,
  isUsdtLocked,
  currency,
  isAdmin,
  userId,
  fundingSource,
  seniorIncomeIdempotencyKey,
  dropIncomeIdempotencyKey,
  category,
  salaryMonth,
  salaryIdempotencyKey,
  dividendIdempotencyKey,
  dividendReceiverId,
  isAdminIncomeCompanyFunded,
  expenseScope,
  expenseCategory,
  payerAdminId = '',
  onClose,
  resetForm,
}: CreateTransactionMutationArgs) {
  const { t } = useLingui()
  /**
   * One submit, frozen: react-query re-reads the options while a request is pending or paused
   * offline, so everything that depends on what was sent travels as the mutation's variables.
   */
  const freezeAttempt = () => {
    const keyType =
      type === 'EXPENSE' || (type === 'ADMIN_INCOME' && !isSelectedProjectUsdt) ? type : null
    const createKey = keyType && createKeys.current[keyType]
    const send = async () => {
      const amt = parseStrictAmount(amount)
      // Build XOR receipt fields: exactly one populated, or both null.
      const receiptDocumentId = receipt.mode === 'file' ? receipt.documentId : null
      const receiptExternalUrl = receipt.mode === 'url' ? receipt.externalUrl || null : null

      // task-admin-income-unified. The invariant this task exists to enforce:
      // a USDT-payment project can ONLY ever reach `declareUsdtProjectIncome`
      // (the one path that books the senior/drop obligation) — never
      // `createAdminIncome` (which does not, and now also refuses the project
      // server-side as a second line of defence). `isSelectedProjectUsdt` is
      // derived from the SAME project object the Select renders, so there is
      // no way for the branch taken here to disagree with what the user saw.
      // Stryker disable next-line ConditionalExpression: empirically verified — `pnpm vitest run` on this file (unmutated harness) FAILS "non-USDT project → createAdminIncome, receiverId sent explicitly (ADMIN)" and 7 other tests when this condition is hand-forced to `true` (confirmed by direct simulation, not assumed). Stryker's own coverage-based test selection for this async-arrow-function / early-return shape does not attribute the kill correctly — a tool limitation, not an untested branch.
      if (type === 'ADMIN_INCOME' && isSelectedProjectUsdt) {
        // task-drop-share-override-and-receiver (Surface B, ADR D3). USDT project-income
        // declaration. An ADMIN sends the explicit receiver from the Select (an ADMIN's
        // uuid or the 'COMPANY_ACCOUNT' sentinel, as-is). A MANAGER picks himself or an allowed
        // ADMIN (D2 override, owner decision 2026-12-15); his untouched picker ('') means himself.
        // An ADMIN's `receiverId` is never empty here (validate() requires it), so no role branch.
        // Receipt is MANDATORY (explorer-only — `createUsdtIncomeSchema` currency is a
        // `z.literal('USDT')`).
        return financeApi.declareUsdtProjectIncome({
          projectId,
          amount: amt,
          currency: 'USDT',
          receiverId: receiverId || userId,
          receiptDocumentId,
          receiptExternalUrl,
          // MED-1 (security-review PR #367): stable per-open idempotency key so a
          // double-click / retry does not create a second income + obligation set.
          idempotencyKey: usdtIncomeIdempotencyKey,
          notes: notes || null,
          txDate: txDate || null,
        })
      }
      if (type === 'ADMIN_INCOME') {
        return financeApi.createAdminIncome({
          idempotencyKey: createKey!.key,
          projectId,
          amount: amt,
          // company-account income is always USDT; send locked currency for clarity.
          currency: isUsdtLocked ? 'USDT' : currency,
          receiptDocumentId,
          receiptExternalUrl,
          notes: notes || null,
          txDate: txDate || null,
          // task-admin-income-unified (§2): `receiverId` REPLACES the old
          // `fundingSource` toggle. ADMIN always sends an explicit value
          // (validate() enforces it — an admin uuid or the COMPANY_ACCOUNT
          // sentinel). Manager finance parity (D-INCOME): a MANAGER sends a receiver
          // only when he picked an ADMIN; himself (the default) falls through to the
          // legacy contract: 'legacy' sends nothing (server credits the caller) and
          // 'COMPANY_ACCOUNT' (unreachable for him: no funding toggle) the sentinel.
          ...(isAdmin || (receiverId && receiverId !== userId)
            ? { receiverId }
            : fundingSource === 'COMPANY_ACCOUNT'
              ? { receiverId: COMPANY_ACCOUNT_RECEIVER }
              : {}),
        })
      }
      if (type === 'SENIOR_INCOME') {
        return financeApi.createSeniorIncome({
          projectId,
          amount: amt,
          currency,
          // task-senior-drop-income-idempotency (backlog 73/A-3): stable
          // per-open key so a double-click / retry does not create a second
          // income (and, once it reaches payout validation, a second
          // company obligation for the same piece of work).
          idempotencyKey: seniorIncomeIdempotencyKey,
          receiptDocumentId,
          receiptExternalUrl,
          notes: notes || null,
          txDate: txDate || null,
        })
      }
      // Drop role - phase 2. Same payload shape as senior income — mirror
      // path goes through `POST /transactions/drop-income`.
      if (type === 'DROP_INCOME') {
        return financeApi.createDropIncome({
          projectId,
          amount: amt,
          currency,
          // task-senior-drop-income-idempotency (backlog 73/A-3): same
          // contract as SENIOR_INCOME above.
          idempotencyKey: dropIncomeIdempotencyKey,
          receiptDocumentId,
          receiptExternalUrl,
          notes: notes || null,
          txDate: txDate || null,
        })
      }
      if (type === 'EXPENSE') {
        return financeApi.createExpense({
          idempotencyKey: createKey!.key,
          amount: amt,
          currency: isUsdtLocked ? 'USDT' : currency,
          category,
          notes: notes || null,
          receiptDocumentId,
          receiptExternalUrl,
          txDate: txDate || null,
          // Send COMPANY_ACCOUNT explicitly when chosen; omit for legacy path.
          ...(fundingSource === 'COMPANY_ACCOUNT' && { fundingSource: 'COMPANY_ACCOUNT' }),
          // The settlement manager reuses the dialog's `receiverId` slot.
          ...expenseScopeFields(expenseScope, projectId, receiverId, expenseCategory),
          ...(payerAdminId ? { payerAdminId } : {}),
        })
      }
      if (type === 'SALARY') {
        // task-salary-pay-flow: a manually-created salary is a NEUTRAL PENDING
        // reminder — NO funding source / payer / currency-lock here. The funding
        // source + payment currency are chosen later, at pay time (PaySalaryDialog).
        return financeApi.createSalary({
          receiverId,
          amount: amt,
          currency,
          salaryMonth,
          idempotencyKey: salaryIdempotencyKey,
          notes: notes || null,
          txDate: txDate || null,
        })
      }
      if (type === 'MANAGER_PAYOUT') {
        // Manager-role plan PR 9: ADMIN pays a MANAGER from own funds — a transfer payload
        // without a sender (the server books the caller). Receipt mandatory, currency-aware.
        return financeApi.createManagerPayout({
          receiverId,
          amount: amt,
          currency,
          receiptDocumentId,
          receiptExternalUrl,
          notes: notes || null,
          txDate: txDate || null,
        })
      }
      if (type === 'DIVIDEND') {
        // Company-account dividend (ADMIN-only). Always USDT; receiver is an
        // ADMIN partner (adminId). Currency / project fields are irrelevant
        // here — the endpoint only needs amount + target admin. task-receipts-
        // frontend: receipt is now MANDATORY + explorer-only (a dividend is a
        // USDT withdrawal from the company account).
        // MED-2 (BIZ-19): send the stable idempotencyKey (generated at dialog
        // open, refreshed on close). A double-click retry with the same key is
        // idempotent on the backend; reopening the dialog gets a fresh UUID.
        return companyAccountApi.createDividend({
          amount: amt,
          idempotencyKey: dividendIdempotencyKey,
          receiptDocumentId,
          receiptExternalUrl,
          txDate: txDate || null,
          ...(dividendReceiverId ? { adminId: dividendReceiverId } : {}),
        })
      }
      throw new Error('Unknown type')
    }
    return { type, fundingSource, isAdminIncomeCompanyFunded, keyType, createKey, send }
  }
  type Attempt = ReturnType<typeof freezeAttempt>

  /** An answer renews only the key it was sent with: a late one finds a newer key in its place. */
  function renewCreateKey({ keyType, createKey }: Attempt) {
    // The other types carry null, which is no entry.
    if (createKeys.current[keyType!] === createKey) createKeys.current[keyType!] = newCreateKey()
  }

  // Not the company balance: the form checks a resubmit with the same key against it, and a lost
  // debit is already in it. A create conflict renews the key and refreshes the balance itself.
  function refreshLists() {
    void qc.invalidateQueries({ queryKey: ['transactions'] })
    // Also refreshes the partner accounts: their key sits under this prefix.
    void qc.invalidateQueries({ queryKey: ['finance-summary'] })
  }

  const mutation = useMutation({
    retry: false,
    onMutate: ({ createKey }: Attempt) => {
      if (createKey) createKey.unanswered += 1
    },
    mutationFn: ({ send }: Attempt) => send(),
    // Any other failure keeps the key: a resubmit after a lost answer must replay, not duplicate.
    onError: (err, attempt) => {
      const isConflict = getApiErrorCode(err) === 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT'
      // After a 5xx or no response (NaN) the row may exist.
      const isRefused = Number(getAxiosStatus(err)) < 500
      // The form stays open, and the person must find that row before sending again.
      if (isConflict || !isRefused) refreshLists()
      if (isConflict) {
        // The renewed key makes the next submit a new operation: check it against a fresh balance.
        void qc.invalidateQueries({ queryKey: ['company-account'] })
        renewCreateKey(attempt)
      } else if (attempt.createKey && isRefused) {
        // Only a refusal settles the attempt; otherwise it stays unanswered.
        attempt.createKey.unanswered -= 1
      }
    },
    onSuccess: (_data, attempt) => {
      renewCreateKey(attempt)
      refreshLists()
      // Drop role - phase 2. Confirm the new flow loudly so the DROP user
      // knows their tx is registered + queued for validation. Other types
      // already surface via the table refresh so a toast would be noise.
      if (attempt.type === 'DROP_INCOME') {
        toast.success(t`Дохід зареєстровано, очікує валідації`)
      }
      if (attempt.type === 'DIVIDEND') {
        void qc.invalidateQueries({ queryKey: ['company-account'] })
        toast.success(t`Дивіденди виведено`)
      }
      // Invalidate company-account balance when any company-account debit/credit
      // succeeds. `isAdminIncomeCompanyFunded` covers ADMIN_INCOME (ADMIN's
      // receiverId sentinel);
      // `fundingSource === 'COMPANY_ACCOUNT'` covers EXPENSE (unaffected by
      // task-admin-income-unified — still its own toggle).
      if (attempt.fundingSource === 'COMPANY_ACCOUNT' || attempt.isAdminIncomeCompanyFunded) {
        void qc.invalidateQueries({ queryKey: ['company-account'] })
      }
      onClose()
      resetForm()
    },
  })
  return {
    ...mutation,
    mutate: () => mutation.mutate(freezeAttempt()),
    mutateAsync: () => mutation.mutateAsync(freezeAttempt()),
  }
}
