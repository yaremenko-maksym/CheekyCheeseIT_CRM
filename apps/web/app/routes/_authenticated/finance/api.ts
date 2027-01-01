import { api } from '@/lib/axios'
import {
  cascadeEditPreviewResponseSchema,
  cashPartiesResponseSchema,
  incomeComplianceOverviewSchema,
  managerFinanceSummarySchema,
  partnerAccountsListSchema,
  salaryRecipientsResponseSchema,
  salaryMonthGapReportSchema,
  salaryPartsResponseSchema,
  type IncomeComplianceOverviewDto,
  transactionAuditLogListSchema,
} from '@crm/shared'
import type {
  FinanceSummaryDto,
  TransactionDto,
  PayoutRequestDto,
  CreateAdminIncomeDto,
  CreateSeniorIncomeDto,
  CreateDropIncomeDto,
  CreateUsdtIncomeDto,
  CreateExpenseDto,
  CreateSalaryDto,
  CreateManagerPayoutDto,
  ValidateTransactionDto,
  UpdateSeniorIncomeDto,
  CreatePayoutRequestDto,
  PayPayoutRequestDto,
  PaySalaryDto,
  AdminUpdateTransactionDto,
  ConfirmPayoutDto,
  ManualConfirmPayoutDto,
  SettleObligationResponseDto,
  SettleSeniorPayoutDto,
  AttachReceiptDto,
  ReleaseOnChainHashDto,
  TransactionManagerAttributionBody,
} from '@crm/shared'

// The API also returns user ids and a reference id; they are left out here because the
// window must not show them.
export interface OnChainHashFree {
  txHash: string
  claimed: false
  /** Set when the hash was claimed once and then released. */
  releasedAt?: string | null
  releasedReason?: string | null
}
export interface OnChainHashClaimed {
  txHash: string
  claimed: true
  purpose: 'PAYOUT' | 'COMPANY_DEPOSIT' | 'ADMIN_INCOME' | 'SALARY'
  consumedAt: string
  /** The record that holds the hash; `exists: false` when its row is gone. */
  referent: {
    exists: boolean
    status: string | null
    deletedAt?: string | null
    type?: string | null
  }
}
export type OnChainHashInspection = OnChainHashFree | OnChainHashClaimed

/**
 * A create whose connection hangs ends without an answer, so its draft asks the person instead of
 * reading «Зберігаємо» for ever. nginx answers 504 after 10 s to connect and 60 s to read; the wait
 * is longer, so an answer it still gives is heard.
 */
export const CREATE_TIMEOUT_MS = 90_000
const CREATE = { timeout: CREATE_TIMEOUT_MS }

export const financeApi = {
  // Transactions
  getTransactions: (params?: Record<string, string>) =>
    api.get<TransactionDto[]>('/transactions', { params }).then((r) => r.data),

  getTransaction: (id: string) =>
    api.get<TransactionDto>(`/transactions/${id}`).then((r) => r.data),

  createAdminIncome: (data: CreateAdminIncomeDto) =>
    api.post<TransactionDto>('/transactions/admin-income', data, CREATE).then((r) => r.data),

  createSeniorIncome: (data: CreateSeniorIncomeDto) =>
    api.post<TransactionDto>('/transactions/senior-income', data, CREATE).then((r) => r.data),

  // Drop role - phase 2. DROP user registers project income; same flow as
  // senior-income but goes to a separate endpoint that enforces the
  // `project.dropId === caller.id` invariant.
  createDropIncome: (data: CreateDropIncomeDto) =>
    api.post<TransactionDto>('/transactions/drop-income', data, CREATE).then((r) => r.data),

  // task-drop-share-override-and-receiver (Surface B / D3). ADMIN-only
  // declaration of USDT project income on a USDT-payment project; the gross
  // lands on the chosen receiver (an ADMIN or the shared company pool) and the
  // company atomically books obligations to the project's senior/drop.
  declareUsdtProjectIncome: (data: CreateUsdtIncomeDto) =>
    api.post<TransactionDto>('/finance/usdt-income', data, CREATE).then((r) => r.data),

  updateSeniorIncome: (id: string, data: UpdateSeniorIncomeDto) =>
    api.patch<TransactionDto>(`/transactions/senior-income/${id}`, data).then((r) => r.data),

  createExpense: (data: CreateExpenseDto) =>
    api.post<TransactionDto>('/transactions/expense', data, CREATE).then((r) => r.data),

  createSalary: (data: CreateSalaryDto) =>
    api.post<TransactionDto>('/transactions/salary', data, CREATE).then((r) => r.data),

  /**
   * SR-795-M-1 / owner decision D-3. What the ledger ALREADY carries for one
   * receiver and month, read before the operator submits a new part. Several
   * parts per employee/month are legal by design, so the server cannot refuse a
   * second one — which is why the operator has to be able to see the first.
   * Parsed through the shared schema: an unexpected shape is a failure here,
   * not a silently blank banner.
   */
  getSalaryParts: (receiverId: string, month: string) =>
    api
      .get<unknown>('/finance/salary-parts', { params: { receiverId, month } })
      .then((r) => salaryPartsResponseSchema.parse(r.data)),

  // Manager finance parity (D-API): active non-former ADMINs a cash row may name as payer /
  // recipient (ADMIN, MANAGER). Parsed through the shared schema.
  getCashParties: () =>
    api.get<unknown>('/finance/cash-parties').then((r) => cashPartiesResponseSchema.parse(r.data)),

  // Owner 2026-12-20: every active JUNIOR and HR a MANAGER may pay a salary to (id, name, role).
  getSalaryRecipients: () =>
    api
      .get<unknown>('/finance/salary-recipients')
      .then((r) => salaryRecipientsResponseSchema.parse(r.data)),

  // ADMIN-only: the manager and percent snapshot of an unpaid junior salary or a manager settlement.
  setManagerAttribution: (id: string, data: TransactionManagerAttributionBody) =>
    api.patch<unknown>(`/transactions/${id}/manager-attribution`, data).then((r) => r.data),

  // ADMIN-only: the journal of a row, the newest entry first.
  getAuditLog: (id: string) =>
    api
      .get<unknown>(`/transactions/${id}/audit-log`)
      .then((r) => transactionAuditLogListSchema.parse(r.data)),

  // ADMIN-only: who has no salary accrued for the month, and the accrual run again for it.
  getSalaryMonthGap: (month: string) =>
    api
      .get<unknown>('/finance/salary-month-gap', { params: { month } })
      .then((r) => salaryMonthGapReportSchema.parse(r.data)),

  backfillSalaryMonth: (month: string) =>
    api
      .post<unknown>('/finance/salary-month-backfill', { month })
      .then((r) => salaryMonthGapReportSchema.parse(r.data)),

  // Manager-role plan PR 9: an ADMIN pays a MANAGER from own funds (ADMIN-only server-side).
  createManagerPayout: (data: CreateManagerPayoutDto) =>
    api.post<TransactionDto>('/transactions/manager-payout', data, CREATE).then((r) => r.data),

  validateTransaction: (id: string, data: ValidateTransactionDto) =>
    api.patch<TransactionDto>(`/transactions/${id}/validate`, data).then((r) => r.data),

  // Drop role - phase 3 (manual payout confirmation, spec §8.4). ADMIN
  // confirms that an off-platform PAYOUT actually arrived to one of
  // the admin partners. Backend atomically flips PAYOUT → PAID and inserts a
  // PAYOUT_CONFIRMED row crediting the chosen admin.
  confirmPayout: (id: string, data: ConfirmPayoutDto) =>
    api
      .post<{
        payout: TransactionDto
        confirmed: TransactionDto | null
      }>(`/transactions/${id}/confirm-payout`, data)
      .then((r) => r.data),

  paySalary: (id: string, data: PaySalaryDto) =>
    api.patch<TransactionDto>(`/transactions/${id}/pay`, data).then((r) => r.data),

  adminUpdateTransaction: (id: string, data: AdminUpdateTransactionDto) =>
    api.patch<TransactionDto>(`/transactions/${id}/admin-edit`, data).then((r) => r.data),

  /**
   * task-cascade-preview-ui (task 5). Read-only preview of what editing a PAID
   * row's amount would cascade to — the shares and obligations it drags with
   * it, what has already been paid out of them, and which of them would go back
   * to «ожидание выплаты».
   *
   * Parsed through the SAME schema the server validated on the way out, so a
   * contract drift fails here rather than three renders deep inside the panel.
   * The `version` it returns is what `adminUpdateTransaction` must send back as
   * `cascadeVersion`: the plan the operator saw is the plan the server applies,
   * or it refuses with a 409.
   */
  getEditCascadePreview: (id: string, amount: number) =>
    api
      .get<unknown>(`/transactions/${id}/edit-preview`, { params: { amount } })
      .then((r) => cascadeEditPreviewResponseSchema.parse(r.data)),

  // task-receipts-frontend. Generic attach/replace-receipt endpoint — used by
  // `AttachReceiptSheet` (row icon + detail-dialog entry points). RBAC/status
  // rules are enforced server-side (see `receipt-permissions.ts` for the
  // matching UI-level gate).
  attachReceipt: (id: string, data: AttachReceiptDto) =>
    api.patch<TransactionDto>(`/transactions/${id}/receipt`, data).then((r) => r.data),

  // task-soft-delete-and-money-audit. `reason` is mandatory (server enforces
  // `min(3)` via deleteTransactionSchema) — it lands in transaction_audit_log.
  // Soft-delete now: the row is marked, not physically removed.
  deleteTransaction: (id: string, reason: string) =>
    api
      .delete<{ deleted: boolean }>(`/transactions/${id}`, { data: { reason } })
      .then((r) => r.data),

  // task-soft-delete-and-money-audit. ADMIN-only — reverses a soft delete.
  // Reason is mandatory for the same audit-trail reason as delete.
  restoreTransaction: (id: string, reason: string) =>
    api.patch<TransactionDto>(`/transactions/${id}/restore`, { reason }).then((r) => r.data),

  // Issue #1697. ADMIN-only — what holds an on-chain tx hash, and its manual release.
  inspectOnChainHash: (txHash: string) =>
    api
      .get<OnChainHashInspection>('/transactions/onchain-hash', { params: { txHash } })
      .then((r) => r.data),

  /** `heldBy`: the other income that names the transfer and holds it now; null = the hash is free. */
  releaseOnChainHash: (data: ReleaseOnChainHashDto) =>
    api
      .post<{ heldBy: string | null }>('/transactions/onchain-hash/release', data)
      .then((r) => r.data),

  // Payout requests
  getPayoutRequest: (id: string) =>
    api.get<PayoutRequestDto>(`/payout-requests/${id}`).then((r) => r.data),

  createPayoutRequest: (data: CreatePayoutRequestDto) =>
    api.post<PayoutRequestDto>('/payout-requests', data).then((r) => r.data),

  payPayoutRequest: (id: string, data: PayPayoutRequestDto) =>
    api.patch<PayoutRequestDto>(`/payout-requests/${id}/pay`, data).then((r) => r.data),

  manualConfirmPayout: (id: string, data: ManualConfirmPayoutDto) =>
    api.post<PayoutRequestDto>(`/payout-requests/${id}/manual-confirm`, data).then((r) => r.data),

  // Summary
  getSummary: () => api.get<FinanceSummaryDto>('/finance/summary').then((r) => r.data),

  // «Контроль приходов» (task-income-compliance) — ADMIN only.
  // Company-wide overview of which income receivers have / have not registered a
  // counted (VALIDATED|PAID) income per active project for the target month.
  // Response is Zod-validated (`.parse`) — the endpoint sits behind an RBAC gate,
  // so a non-privileged caller never reaches it (and would 403).
  getIncomeCompliance: (month?: string): Promise<IncomeComplianceOverviewDto> =>
    api
      .get('/finance/income-compliance', {
        ...(month !== undefined && { params: { month } }),
      })
      .then((r) => incomeComplianceOverviewSchema.parse(r.data)),

  // task-senior-settle-in-tx-row. Senior IOUs from drop-projects are owed by the
  // company and paid directly from the SENIOR_PENDING_PAYOUT row in the
  // transactions list (no dedicated card). The row knows the SENIOR_PENDING_PAYOUT
  // transaction id; the backend resolves the linked pending_obligation and runs
  // the same idempotent, ADMIN-only settleByAdmin cascade. The old
  // `listSeniorPendingSettlements` / `listCompanyPendingSettlements` /
  // `settleObligationByCompany` (obligation-id) wrappers were removed with the
  // settlement cards.
  // task-senior-settle-owner: the body now carries the pay-time funding choice
  // (mirrors paySalary) — ADMIN_PERSONAL with the paying admin + currency. The backend resolves the linked pending
  // obligation and runs the idempotent, ADMIN-only settle cascade.
  settleSeniorPayoutFromTransaction: (sourceTransactionId: string, data: SettleSeniorPayoutDto) =>
    api
      .post<SettleObligationResponseDto>(
        `/pending-settlements/by-source-transaction/${sourceTransactionId}/settle-admin`,
        data,
      )
      .then((r) => r.data),
}

// Manager-role plan PR 9 — partner accounts. `list` is ADMIN-only (company-wide); a MANAGER
// reads only the manager's own account through `/finance/summary`. Both are Zod-parsed at the boundary.
// Under the `finance-summary` prefix so every money-mutation invalidation refreshes it too; not persisted.
export const PARTNER_ACCOUNTS_QUERY_KEY = ['finance-summary', 'partner-accounts'] as const

export const partnerAccountsApi = {
  list: () =>
    api
      .get<unknown>('/finance/partner-accounts')
      .then((r) => partnerAccountsListSchema.parse(r.data)),

  managerSummary: () =>
    api.get<unknown>('/finance/summary').then((r) => managerFinanceSummarySchema.parse(r.data)),
}
