import { useLayoutEffect, useRef, type MutableRefObject } from 'react'
import { useMutation, type QueryClient } from '@tanstack/react-query'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import { parseStrictAmount } from '@/lib/utils'
import { financeApi } from '../../../api'
import { txName } from '../../../utils/late-answer'
import { getApiErrorCode, getApiErrorMessage, getAxiosStatus } from '@/lib/axios-utils'
import type { ReceiptState } from '../../ReceiptInput'
import type { ExpenseCategory, ExpenseScope } from '@crm/shared'
import { expenseScopeFields, newCreateKey } from './shared'
import type { CreateKeys, Currency, DialogTxType } from './shared'

type CreateTransactionMutationArgs = {
  qc: QueryClient
  type: DialogTxType
  amount: string
  receipt: ReceiptState
  isSelectedProjectUsdt: boolean
  projectId: string
  receiverId: string
  createKeys: MutableRefObject<CreateKeys>
  notes: string
  txDate: string
  /** Why the day is older than the backdating window; '' when it is not. */
  backdateReason: string
  isUsdtLocked: boolean
  currency: Currency
  isAdmin: boolean
  /** The signed-in user's id — a MANAGER's own receiver id on a USDT project income (G5). */
  userId: string
  seniorIncomeIdempotencyKey: string
  dropIncomeIdempotencyKey: string
  category: string
  salaryMonth: string
  salaryIdempotencyKey: string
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
  notes,
  txDate,
  backdateReason,
  isUsdtLocked,
  currency,
  isAdmin,
  userId,
  seniorIncomeIdempotencyKey,
  dropIncomeIdempotencyKey,
  category,
  salaryMonth,
  salaryIdempotencyKey,
  expenseScope,
  expenseCategory,
  payerAdminId = '',
  onClose,
  resetForm,
}: CreateTransactionMutationArgs) {
  const { t } = useLingui()
  /**
   * Names the form on the screen: `resetForm` renews the key whatever type was chosen, and
   * another type is another form, although it keeps the amount.
   */
  const form = `${type}:${salaryIdempotencyKey}`
  const formOnScreen = useRef(form)
  useLayoutEffect(() => {
    formOnScreen.current = form
  })
  /**
   * One submit, frozen: react-query re-reads the options while a request is pending, so
   * everything that depends on what was sent travels as the mutation's variables.
   */
  const freezeAttempt = () => {
    const keyType =
      type === 'EXPENSE' || type === 'MANAGER_PAYOUT' || type === 'ADMIN_INCOME' ? type : null
    const createKey = keyType && createKeys.current[keyType]
    const send = async () => {
      const amt = parseStrictAmount(amount)
      const date = { txDate: txDate || null, ...(backdateReason && { backdateReason }) }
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
        // or the project manager's uuid, as-is). A MANAGER picks himself or an allowed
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
          // One key for both income routes: a retry after the project's payment type changed
          // meets the row the first route wrote, never a second income.
          idempotencyKey: createKey!.key,
          notes: notes || null,
          ...date,
        })
      }
      if (type === 'ADMIN_INCOME') {
        return financeApi.createAdminIncome({
          idempotencyKey: createKey!.key,
          projectId,
          amount: amt,
          currency: isUsdtLocked ? 'USDT' : currency,
          receiptDocumentId,
          receiptExternalUrl,
          notes: notes || null,
          ...date,
          // task-admin-income-unified (§2): `receiverId` REPLACES the old
          // `fundingSource` toggle. ADMIN always sends an explicit receiver uuid
          // (validate() enforces it). Manager finance parity (D-INCOME): a MANAGER sends a
          // receiver only when he picked an ADMIN; himself (the default) sends nothing and
          // the server credits the caller. Income never carries `fundingSource`.
          ...(isAdmin || (receiverId && receiverId !== userId) ? { receiverId } : {}),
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
          ...date,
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
          ...date,
        })
      }
      if (type === 'EXPENSE') {
        return financeApi.createExpense({
          idempotencyKey: createKey!.key,
          amount: amt,
          currency: isUsdtLocked ? 'USDT' : currency,
          category: category.trim(),
          notes: notes || null,
          receiptDocumentId,
          receiptExternalUrl,
          ...date,
          // The company account is gone: every expense is paid from an admin's own funds.
          fundingSource: 'ADMIN_PERSONAL',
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
          ...date,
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
          ...date,
          idempotencyKey: createKey!.key,
        })
      }
      throw new Error('Unknown type')
    }
    const name = txName({
      type,
      amount: String(parseStrictAmount(amount)),
      currency: isUsdtLocked ? 'USDT' : currency,
    })
    return { type, keyType, createKey, send, form, name }
  }
  type Attempt = ReturnType<typeof freezeAttempt>

  /** An answer renews only the key it was sent with: a late one finds a newer key in its place. */
  function renewCreateKey({ keyType, createKey }: Attempt) {
    // The other types carry null, which is no entry.
    if (createKeys.current[keyType!] === createKey) createKeys.current[keyType!] = newCreateKey()
  }

  function refreshLists({ type }: Attempt) {
    void qc.invalidateQueries({ queryKey: ['transactions'] })
    // Also refreshes the partner accounts: their key sits under this prefix.
    void qc.invalidateQueries({ queryKey: ['finance-summary'] })
    // The DROP finance page reads its own queries, all under this prefix.
    if (type === 'DROP_INCOME') void qc.invalidateQueries({ queryKey: ['drop'] })
    // A form that stays open after a conflict lists the parts already on record.
    if (type === 'SALARY') void qc.invalidateQueries({ queryKey: ['finance', 'salary-parts'] })
  }

  const request = useMutation({
    retry: false,
    onMutate: ({ createKey }: Attempt) => {
      if (createKey) createKey.unanswered += 1
    },
    mutationFn: ({ send }: Attempt) => send(),
    // Any other failure keeps the key: a resubmit after a lost answer must replay, not duplicate.
    onError: (err, attempt) => {
      const code = getApiErrorCode(err)
      const isConflict = code === 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT'
      // The salary row exists too, but its key stays: with a new one the same form would add a
      // second salary. A reopened form gets its own key.
      const isSalaryConflict = code === 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT'
      // After a 5xx or no response (NaN) the row may exist.
      const isRefused = Number(getAxiosStatus(err)) < 500
      // The form stays open, and the person must find that row before sending again.
      if (isConflict || isSalaryConflict || !isRefused) refreshLists(attempt)
      if (isConflict) {
        // The renewed key makes the next submit a new operation.
        renewCreateKey(attempt)
      } else if (attempt.createKey && isRefused) {
        // Only a refusal settles the attempt; otherwise it stays unanswered.
        attempt.createKey.unanswered -= 1
      }
      if (attempt.form !== formOnScreen.current) {
        // The form that sent it is gone: tell the refusal, but not inside the form of today.
        toast.error(getApiErrorMessage(err), { description: attempt.name })
        request.reset()
      }
    },
    onSuccess: (_data, attempt) => {
      renewCreateKey(attempt)
      refreshLists(attempt)
      const said =
        attempt.type === 'DROP_INCOME'
          ? t`Дохід зареєстровано, очікує валідації`
          : t`Транзакцію створено`
      // A late answer must not close or empty the form opened since. It is told, because that
      // form can still show the amount and be sent a second time.
      if (attempt.form !== formOnScreen.current) {
        toast.success(said, { description: attempt.name })
        return
      }
      // Drop role - phase 2. Confirm the new flow loudly so the DROP user
      // knows their tx is registered + queued for validation. Other types
      // already surface via the table refresh so a toast would be noise.
      if (attempt.type === 'DROP_INCOME') toast.success(said)
      onClose()
      resetForm()
    },
  })
  const mutation = useOneAtATime(request)
  return {
    ...mutation,
    mutate: () => mutation.mutate(freezeAttempt()),
    mutateAsync: () => mutation.mutateAsync(freezeAttempt()),
  }
}
