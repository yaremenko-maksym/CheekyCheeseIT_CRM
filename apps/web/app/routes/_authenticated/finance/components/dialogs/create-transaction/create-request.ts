import { parseStrictAmount } from '@/lib/utils'
import { financeApi } from '../../../api'
import { receiptFields as receiptFieldsOf } from '../../ReceiptInput'
import { expenseScopeFields, type CreateForm } from './shared'

type RequestContext = {
  /** The chosen project pays in USDT, so the income books its obligations on the USDT route. */
  isSelectedProjectUsdt: boolean
  isAdmin: boolean
  /** The signed-in user's id: a MANAGER's own receiver id on a USDT project income (G5). */
  userId: string
}

/** Sends the frozen body under this key. */
export type CreateRequest = (idempotencyKey: string) => Promise<unknown>

/**
 * The request of one submit, frozen: the body is built here once, so a later send repeats it byte
 * for byte. The endpoint follows the kind, and for ADMIN_INCOME the project.
 */
export function buildCreateRequest(form: CreateForm, context: RequestContext): CreateRequest {
  const { type, currency, projectId, receiverId } = form
  const { isSelectedProjectUsdt, isAdmin, userId } = context
  const common = {
    amount: parseStrictAmount(form.amount),
    notes: form.notes || null,
    txDate: form.txDate || null,
    ...(form.backdateReason && { backdateReason: form.backdateReason }),
  }
  const receiptFields = receiptFieldsOf(form.receipt)
  const request =
    <P extends object>(
      data: P,
      create: (data: P & { idempotencyKey: string }) => Promise<unknown>,
    ): CreateRequest =>
    (idempotencyKey) =>
      create({ ...data, idempotencyKey })

  // task-admin-income-unified. The invariant this task exists to enforce:
  // a USDT-payment project can ONLY ever reach `declareUsdtProjectIncome`
  // (the one path that books the senior/drop obligation) — never
  // `createAdminIncome` (which does not, and now also refuses the project
  // server-side as a second line of defence). `isSelectedProjectUsdt` is
  // derived from the SAME project object the Select renders, so there is
  // no way for the branch taken here to disagree with what the user saw.
  if (type === 'ADMIN_INCOME' && isSelectedProjectUsdt) {
    // task-drop-share-override-and-receiver (Surface B, ADR D3). USDT project-income
    // declaration. An ADMIN sends the explicit receiver from the Select (an ADMIN's
    // or the project manager's uuid, as-is). A MANAGER picks himself or an allowed
    // ADMIN (D2 override, owner decision 2026-12-15); his untouched picker ('') means himself.
    // An ADMIN's `receiverId` is never empty here (validate() requires it), so no role branch.
    // Receipt is MANDATORY (explorer-only — `createUsdtIncomeSchema` currency is a
    // `z.literal('USDT')`).
    return request(
      {
        projectId,
        ...common,
        currency: 'USDT' as const,
        receiverId: receiverId || userId,
        ...receiptFields,
      },
      financeApi.declareUsdtProjectIncome,
    )
  }
  if (type === 'ADMIN_INCOME') {
    return request(
      {
        projectId,
        ...common,
        currency,
        ...receiptFields,
        // task-admin-income-unified (§2): `receiverId` REPLACES the old
        // `fundingSource` toggle. ADMIN always sends an explicit receiver uuid
        // (validate() enforces it). Manager finance parity (D-INCOME): a MANAGER sends a
        // receiver only when he picked an ADMIN; himself (the default) sends nothing and
        // the server credits the caller. Income never carries `fundingSource`.
        ...(isAdmin || (receiverId && receiverId !== userId) ? { receiverId } : {}),
      },
      financeApi.createAdminIncome,
    )
  }
  if (type === 'SENIOR_INCOME' || type === 'DROP_INCOME') {
    return request(
      { projectId, ...common, currency, ...receiptFields },
      type === 'SENIOR_INCOME' ? financeApi.createSeniorIncome : financeApi.createDropIncome,
    )
  }
  if (type === 'EXPENSE') {
    return request(
      {
        ...common,
        currency,
        category: form.category,
        ...receiptFields,
        // The company account is gone: every expense is paid from an admin's own funds.
        fundingSource: 'ADMIN_PERSONAL' as const,
        // The settlement manager reuses the dialog's `receiverId` slot.
        ...expenseScopeFields(form.expenseScope, projectId, receiverId, form.expenseCategory),
        // D-EXP: only a non-self payer is sent; himself (or no choice) adds no field.
        ...(form.payerId && form.payerId !== userId ? { payerAdminId: form.payerId } : {}),
      },
      financeApi.createExpense,
    )
  }
  if (type === 'SALARY') {
    // task-salary-pay-flow: a manually-created salary is a NEUTRAL PENDING
    // reminder — NO funding source / payer / currency-lock here. The funding
    // source + payment currency are chosen later, at pay time (PaySalaryDialog).
    return request(
      { receiverId, ...common, currency, salaryMonth: form.salaryMonth },
      financeApi.createSalary,
    )
  }
  if (type === 'MANAGER_PAYOUT') {
    // Manager-role plan PR 9: ADMIN pays a MANAGER from own funds — a transfer payload
    // without a sender (the server books the caller). Receipt mandatory, currency-aware.
    return request(
      { receiverId, ...common, currency, ...receiptFields },
      financeApi.createManagerPayout,
    )
  }
  return () => Promise.reject(new Error('Unknown type'))
}
