import { AnimatePresence } from 'motion/react'
import { useLingui } from '@lingui/react/macro'
import type { AdminActiveTransaction, TransactionDto } from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { TransactionRow } from './TransactionRow'

/**
 * ActiveTransactionsTable — the «Активные транзакции» panel body shared between
 * the finance-style listing and the ADMIN dashboard. It REUSES the exact finance
 * `TransactionRow` (same TypeBadge / StatusBadge / FromTo / amount / date markup)
 * and the same `<table>/<thead>` column set as the finance page, so dashboard
 * rows look pixel-identical to finance rows — no duplicated row markup.
 *
 * It accepts the SLIM `AdminActiveTransaction` shape from GET /api/admin/summary
 * and adapts each item into the `TransactionDto` contract `TransactionRow`
 * expects.
 *
 * UT-feedback (PR #280): the inline action buttons now open the SAME finance pay
 * dialogs ON the dashboard (the parent mounts SettleSeniorPayoutDialog /
 * ConfirmPayoutDialog / PaySalaryDialog and passes their open-handlers here),
 * instead of routing to /finance. The handlers receive the adapted
 * `TransactionDto` (incl. `id` + `payoutRequestId`) the dialogs operate on. All
 * handlers are optional — omit them for a purely read-only table.
 */

/**
 * Adapt an `AdminActiveTransaction` into the `TransactionDto` shape consumed by
 * `TransactionRow`. Only the fields the row reads for these (active) statuses are
 * meaningful — everything else is filled with safe null/empty defaults so the
 * row renders identically without inventing data. `type` / `status` / `currency`
 * already share the SAME finance Zod enums (`transactionType` / `transactionStatus`
 * / `currencyEnum`), so they assign straight through with no cast — and the real
 * transaction currency is shown identically to the Финансы page.
 */
export function toTransactionDto(t: AdminActiveTransaction): TransactionDto {
  return {
    id: t.id,
    type: t.type,
    status: t.status,
    amount: t.amount,
    currency: t.currency,
    // Pass the real party ids + resolved names straight through so the shared
    // `FromTo` renders a clickable participant (e.g. SENIOR_PENDING_PAYOUT /
    // DROP_INCOME) instead of «—», identical to the Финансы page.
    senderId: t.senderId,
    senderLabel: t.senderLabel,
    senderName: t.senderName,
    receiverId: t.receiverId,
    receiverLabel: t.receiverLabel,
    receiverName: t.receiverName,
    projectId: t.projectId,
    projectName: t.projectName,
    // Carried through from the summary projection so the row shape matches the
    // Финансы page (the payout REQUEST id, not the tx id).
    payoutRequestId: t.payoutRequestId,
    payoutRequest: null,
    seniorSharePercent: null,
    seniorSharePercentSource: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    txFromAddress: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    txDate: t.txDate,
    recipientId: null,
    // `TransactionDto.createdBy` (and `validatedBy` above) are nullable
    // identity-masked audit UUIDs (security review PR #384/#385) — NEITHER is
    // part of the slim `AdminActiveTransaction` payload and `TransactionRow`
    // never reads them for these read-only dashboard rows. `validatedBy` is set
    // to null above; `createdBy` uses a nil-UUID placeholder — a valid
    // uuid-shaped value (unlike empty string which fails uuid format); the row
    // never renders or routes on createdBy so the value is opaque.
    createdBy: '00000000-0000-0000-0000-000000000000',
    createdAt: t.txDate,
    updatedAt: t.txDate,
  }
}

type ActiveTransactionsTableProps = {
  transactions: AdminActiveTransaction[]
  loading: boolean
  /**
   * Optional row-body click handler (opens a detail view). The admin dashboard
   * no longer passes this — interactions happen through the explicit action
   * buttons below — but it's kept for any read-only consumer that wants a
   * row-click affordance.
   */
  onRowClick?: (tx: TransactionDto) => void
  /**
   * «Подтвердить оплату» on a PAYOUT row (PENDING_PAYMENT). The dashboard opens
   * the reused ConfirmPayoutDialog with this tx.
   */
  onConfirmPayout?: (tx: TransactionDto) => void
  /**
   * «Выплатить» on a SENIOR_PENDING_PAYOUT row (PENDING_PAYMENT). The dashboard
   * opens the reused SettleSeniorPayoutDialog with this tx.
   */
  onSettleSeniorPayout?: (tx: TransactionDto) => void
  /**
   * «Выплатить» on a SALARY row (PENDING). The dashboard opens the reused
   * PaySalaryDialog with this tx.
   */
  onPaySalary?: (tx: TransactionDto) => void
  emptyMessage?: string
}

export function ActiveTransactionsTable({
  transactions,
  loading,
  onRowClick,
  onConfirmPayout,
  onSettleSeniorPayout,
  onPaySalary,
  emptyMessage,
}: ActiveTransactionsTableProps) {
  const { t } = useLingui()
  const resolvedEmptyMessage = emptyMessage ?? t`Активних транзакцій немає`

  if (loading) {
    return (
      <div className="p-6 space-y-3" data-testid="admin-active-tx-loading">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-12 rounded-lg" />
        ))}
      </div>
    )
  }

  if (transactions.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center gap-1 py-12 text-center"
        data-testid="admin-active-tx-empty"
      >
        <p className="text-sm text-muted-foreground">{resolvedEmptyMessage}</p>
      </div>
    )
  }

  const rows = transactions.map(toTransactionDto)

  return (
    <div className="overflow-x-auto" data-testid="admin-active-tx-table">
      <table className="w-full max-xl:[&_td]:px-2 max-xl:[&_th]:px-2 max-lg:[&_td]:px-1 max-lg:[&_td:nth-child(-n+3)]:text-[13px] max-lg:[&_th]:px-1 max-lg:[&_td:first-child]:pl-2 max-lg:[&_th:first-child]:pl-2 max-lg:[&_td:last-child]:px-0 max-lg:[&_td:last-child_button]:px-1">
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th className="py-3 px-4 text-left font-medium">{t`Тип`}</th>
            <th className="py-3 px-4 text-left font-medium">{t`Учасник / Проєкт`}</th>
            <th className="py-3 px-4 text-left font-medium">{t`Сума`}</th>
            <th className="py-3 px-4 text-left font-medium">{t`Дата`}</th>
            <th className="py-3 px-4 text-left font-medium">{t`Статус`}</th>
            <th className="py-3 px-4 text-left font-medium">{t`Дії`}</th>
          </tr>
        </thead>
        <tbody>
          {/* task-finance-sort-date-and-jump round 2 (M-2). Same anti-pattern
              as the finance page's TransactionsTable (see the comment there):
              `mode="popLayout"` can't meaningfully absolutely-position a
              `<tr>`, so it falls out of the table's layout context and jumps
              to the top-left of the nearest positioned ancestor whenever a
              row actually exits. The trigger here is live, not hypothetical
              — `invalidateQueries` after confirm/settle/pay on the ADMIN
              dashboard changes which rows qualify as "active" and reorders
              the rest, exactly the exit+reorder combination that breaks
              `popLayout` on table rows. `mode="sync"` drops only the
              absolute-positioning reflow trick a `<tr>` couldn't use anyway;
              row enter/exit animations (`initial`/`animate`/`exit` on
              `TransactionRow`) are untouched. */}
          <AnimatePresence
            mode="sync"
            // Stryker disable next-line BooleanLiteral: `initial` only controls whether motion plays the ENTRY animation for rows already present on first mount vs mounting them already-settled (a first-paint visual detail) — this component's own test suite (ActiveTransactionsTable.test.tsx) mocks `motion/react` entirely (`AnimatePresence` renders children raw, `m.tr` strips every animation prop), so no assertion here can distinguish `initial={false}` from `initial={true}`, the same untestable-by-design shape as the identical pair on the finance page's own `TransactionsTable` (index.tsx:494), which no unit test reaches at all. `false` is still correct — without it every row would replay a fade/slide-in entrance on the dashboard's initial load — confirmed by inspection, not a unit assertion.
            initial={false}
          >
            {rows.map((tx) => (
              <TransactionRow
                key={tx.id}
                tx={tx}
                role="ADMIN"
                rates={undefined}
                {...(onRowClick ? { onClick: onRowClick } : {})}
                {...(onConfirmPayout ? { onConfirmPayout } : {})}
                {...(onSettleSeniorPayout ? { onSettleSeniorPayout } : {})}
                {...(onPaySalary ? { onPaySalary } : {})}
              />
            ))}
          </AnimatePresence>
        </tbody>
      </table>
    </div>
  )
}
