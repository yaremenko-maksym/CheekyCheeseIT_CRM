import { forwardRef } from 'react'
import {
  Edit2,
  CheckCircle2,
  Trash2,
  Wallet,
  BadgeCheck,
  Receipt,
  RotateCcw,
  Plus,
} from 'lucide-react'
// NOTE: Wallet icon is still used by the «Оплатить» pill on PAYOUT rows.
import { Link } from '@tanstack/react-router'
import { m } from 'motion/react'
import { useLingui } from '@lingui/react/macro'
import { formatMonthLabel, type TransactionDto } from '@crm/shared'
import { formatTxOrCreated } from '../utils/tx-date'
import { cn } from '@/lib/utils'
import { useLocale } from '@/lib/i18n'
import { useAuth } from '@/context/auth'
import { Button } from '@/components/ui/button'
import {
  typeLabelMessage,
  TYPE_COLORS,
  STATUS_LABEL_MESSAGES,
  STATUS_COLORS,
  fmtAmount,
  fmtUsd,
  type ExchangeRates,
} from '../constants'
import { settlementSplit } from '../cascade-preview'
import { canAttachReceipt } from './receipt-permissions'
import { FromTo } from './transaction-row/FromTo'
import { isManagerAttributionRow } from './transaction-row/manager-attribution'
import { ManagerAttributionAction } from './transaction-row/ManagerAttributionAction'
import { SalaryConflictBadge } from './transaction-row/SalaryConflictBadge'
import { SharedTransferBadge } from './transaction-row/SharedTransfer'

function TypeBadge({ type }: { type: TransactionDto['type'] }) {
  const { i18n } = useLingui()
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        TYPE_COLORS[type],
      )}
    >
      {i18n._(typeLabelMessage(type))}
    </span>
  )
}

function StatusBadge({ status }: { status: TransactionDto['status'] }) {
  const { i18n } = useLingui()
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        STATUS_COLORS[status],
      )}
      data-testid={`tx-status-badge-${status.toLowerCase()}`}
    >
      {i18n._(STATUS_LABEL_MESSAGES[status])}
    </span>
  )
}

// task-soft-delete-and-money-audit. Only ever rendered for ADMIN —
// a deleted row can never reach this component for any other viewer (server-
// side `findAll`/`findOne` hide it entirely, AC2). The reason is surfaced via
// title-tooltip rather than a second visible line — keeps the row height
// unchanged for the common (non-deleted) case.
function DeletedBadge({ reason }: { reason: string | null | undefined }) {
  const { t } = useLingui()
  return (
    <span
      className="inline-flex items-center rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive whitespace-nowrap"
      title={reason ?? undefined}
      data-testid="tx-deleted-badge"
    >
      {t`Видалено`}
    </span>
  )
}

/** Former partner history §2: a row of the ADMIN era. Not a status, so neutral tokens. */
export function AdminPeriodBadge() {
  const { t } = useLingui()
  return (
    <span
      className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground whitespace-nowrap"
      data-testid="tx-admin-period-badge"
    >
      {t`Попередній період`}
    </span>
  )
}

type TransactionRowProps = {
  tx: TransactionDto
  role: string
  rates: ExchangeRates | undefined
  /** Used to scope "Доля: X%" visibility for SENIOR (only own rows). */
  currentUserId?: string | null
  /**
   * Full list of transactions currently in view — used to scope sibling rows
   * for display (e.g. payoutRequestId linking). Optional.
   */
  transactions?: TransactionDto[]
  onValidate?: (tx: TransactionDto) => void
  onEdit?: (tx: TransactionDto) => void
  onAdminEdit?: (tx: TransactionDto) => void
  onDelete?: (tx: TransactionDto) => void
  onPaySalary?: (tx: TransactionDto) => void
  onAddSalaryPart?: (tx: TransactionDto) => void
  /**
   * task-senior-settle-in-tx-row. ADMIN clicks «Выплатить» on a
   * SENIOR_PENDING_PAYOUT row (PENDING_PAYMENT) to pay the senior their
   * drop-project share from an admin's personal funds. Mirrors the salary pay flow:
   * an auto-created PENDING row is settled manually from the transactions list.
   *
   * settle-drop-btn: also fired for DROP_PENDING_PAYOUT rows (same shape, same
   * generic settle-admin endpoint — see canSettleSeniorPayout above). The
   * name stays as-is to keep the prop threaded through TransactionsTable /
   * ActiveTransactionsTable / finance index.tsx / admin dashboard unchanged.
   */
  onSettleSeniorPayout?: (tx: TransactionDto) => void
  /**
   * feat/finance-payout-flow (#7). SENIOR clicks «Выплатить» on a VALIDATED
   * SENIOR_INCOME row — opens PayoutDialog pre-selecting this tx.
   */
  onInitiatePayout?: (txId: string) => void
  /**
   * Opens the PayoutDetailDialog for an already-created payout. Triggered by
   * the inline «Оплатить» pill on PENDING_PAYMENT rows (where the SENIOR has
   * already created the request and now needs to send USDT to the contract
   * address + submit the tx hash). Receives the payout_request id.
   */
  onOpenPayoutDetail?: (payoutRequestId: string) => void
  /**
   * Drop role - phase 3 (manual payout confirmation, spec §8.4). Opens the
   * ConfirmPayoutDialog for an ADMIN or a MANAGER. Shown on PAYOUT rows in
   * PENDING_PAYMENT — the confirmation flips the row to PAID and inserts a
   * new PAYOUT_CONFIRMED credit row for the chosen admin.
   */
  onConfirmPayout?: (tx: TransactionDto) => void
  /**
   * task-receipts-frontend. Opens `AttachReceiptSheet` for this tx (attach
   * when it has no receipt yet, replace otherwise). Rendered as a compact
   * icon button visible from ≥768px — RBAC/status-gated via
   * `canAttachReceipt` (see `receipt-permissions.ts`). On mobile the primary
   * entry point is the button inside `TransactionDetailDialog` instead (the
   * row's actions cell is already a tight horizontal-scroll area).
   */
  onAttachReceipt?: (tx: TransactionDto) => void
  onClick?: (tx: TransactionDto) => void
  /**
   * task-soft-delete-and-money-audit. ADMIN-only restore action on a deleted
   * row (visible only after the ADMIN «показать удалённые» toggle
   * — see FinancePage). Mirrors the server-side RBAC.
   */
  onRestore?: (tx: TransactionDto) => void
  /** ADMIN-only: change the manager this salary or settlement counts for. */
  onEditManagerAttribution?: (tx: TransactionDto) => void
  /** Hide the actions cell — for a table without an actions column (MANAGER on another profile). */
  hideActions?: boolean
}

// forwardRef is required because the row is rendered inside an
// <AnimatePresence mode="sync"> in TransactionsTable (task-finance-sort-date-
// and-jump AC4 — was "popLayout", switched because that mode can't
// meaningfully position a <tr>). motion still needs to attach a ref to
// the underlying <tr> to measure it for the enter/exit animation below.
// Without forwardRef React logs «Function components cannot be given refs»
// once per row (50-60× on /finance) and the row animation breaks.
export const TransactionRow = forwardRef<HTMLTableRowElement, TransactionRowProps>(
  function TransactionRow(
    {
      tx,
      role,
      rates,
      currentUserId,
      transactions: _transactions,
      onValidate,
      onEdit,
      onAdminEdit,
      onDelete,
      onPaySalary,
      onAddSalaryPart,
      onSettleSeniorPayout,
      onInitiatePayout,
      onOpenPayoutDetail,
      onConfirmPayout,
      onAttachReceipt,
      onClick,
      onRestore,
      onEditManagerAttribution,
      hideActions = false,
    },
    ref,
  ) {
    const { t, i18n } = useLingui()
    const locale = useLocale()
    const { user } = useAuth()
    const isAdmin = role === 'ADMIN'
    const isSenior = role === 'SENIOR'
    // Manager-role plan PR 7b: a MANAGER pays a salary and settles a company IOU of his own
    // snapshot. His rows are masked, so the server decides scope (localized 403 otherwise).
    const isCashWriter = isAdmin || role === 'MANAGER'
    // task-soft-delete-and-money-audit. This row can only ever be a deleted
    // one when the viewer is ADMIN AND explicitly toggled
    // «показать удалённые» — every other viewer never receives it (AC2/AC3).
    // No further mutating action is available on it (must restore first) —
    // every `can*`/`show*` gate below is additionally guarded by `!locked`.
    const isDeleted = !!tx.deletedAt
    // Former partner history §2: an ADMIN-era row is read-only — no action at all, restore
    // included. The API rejects these writes itself; this only hides the affordances.
    const locked = isDeleted || !!tx.adminPeriod
    // The masked MANAGER participant cell, except on an ADMIN-period row (both parties, spec §5.1).
    const managerLayout = role === 'MANAGER' && !tx.adminPeriod

    // task-cascade-preview-ui (task 5). `null` on every row without a settle
    // accumulator — which is nearly all of them, so the list is unchanged for
    // the ordinary case.
    const settlement = settlementSplit(tx)
    const remainingToPay = settlement?.remaining ?? 0

    const canValidate = !locked && isAdmin && tx.type === 'SENIOR_INCOME' && tx.status === 'PENDING'
    // feat/finance-payout-flow (#7): SENIOR sees «Выплатить» on their own
    // VALIDATED SENIOR_INCOME rows that haven't been included in a payout yet
    // (payoutRequestId is null). Clicking opens PayoutDialog pre-selecting
    // this row; they can then add more VALIDATED rows before submitting.
    const showInitiatePayout =
      !locked &&
      isSenior &&
      tx.type === 'SENIOR_INCOME' &&
      tx.status === 'VALIDATED' &&
      !tx.payoutRequestId &&
      tx.receiverId === currentUserId
    const canEdit = !locked && isSenior && tx.type === 'SENIOR_INCOME' && tx.status === 'REJECTED'
    // Owner D-PAY-SCOPE (PR 7b fix round 5): a MANAGER's DTO names the receiver exactly on the
    // salary rows the server lets him pay (`isManagerSalaryRow`), so the button follows that name.
    const canPaySalary =
      !locked &&
      (isAdmin || (role === 'MANAGER' && tx.receiverName !== null)) &&
      tx.type === 'SALARY' &&
      tx.status === 'PENDING'
    const canAddSalaryPart = !locked && isAdmin && tx.type === 'SALARY'
    // task-senior-settle-in-tx-row. ADMIN see «Выплатить» on a
    // SENIOR_PENDING_PAYOUT row (the company's IOU to a senior from a
    // drop-project) while it is still PENDING_PAYMENT. Clicking settles the IOU
    // from an admin's personal funds (the senior's auto-created SENIOR_INCOME + invoice
    // cascade). Hidden for SENIOR/DROP/JUNIOR/HR — settlement is a privileged
    // money action, enforced again server-side.
    //
    // Mirror fix (settle-drop-btn): DROP_PENDING_PAYOUT is the SAME company-IOU
    // shape (senderLabel='COMPANY', receiverId=the drop) as SENIOR_PENDING_PAYOUT
    // — the backend already routes both through the SAME generic
    // /pending-settlements/by-source-transaction/:id/settle-admin endpoint,
    // branching on the source transaction's type (ADR D5). The RBAC condition
    // below is intentionally IDENTICAL to the senior branch — no additional
    // restriction is introduced for the drop mirror.
    //
    // #1721: a MANAGER does not get it where the server says it would refuse him
    // (`canSettlePendingPayout: false`); a row without that answer keeps the button, the API decides.
    const canSettleSeniorPayout =
      !locked &&
      isCashWriter &&
      (isAdmin || tx.canSettlePendingPayout !== false) &&
      (tx.type === 'SENIOR_PENDING_PAYOUT' || tx.type === 'DROP_PENDING_PAYOUT') &&
      tx.status === 'PENDING_PAYMENT'
    const canAdminEdit =
      !locked &&
      isAdmin &&
      tx.type !== 'PAYOUT' &&
      tx.type !== 'PAYOUT_ADMIN' &&
      (tx.status === 'PENDING_PAYMENT' || !tx.payoutRequestId)
    const canAdminDelete = canAdminEdit
    // task-soft-delete-and-money-audit. ADMIN-only, and only on an already-
    // deleted row (mirrors the server-side `restoreTransaction` guard).
    const canRestore = isDeleted && isAdmin && !tx.adminPeriod
    // Inline «Оплатить» for the «Выплата» row (PAYOUT type, PENDING_PAYMENT).
    // New flow (task-payout-auto-on-validate): when an ADMIN clicks
    // «Подтвердить» on a SENIOR_INCOME, the backend atomically creates a
    // PAYOUT row carrying this button. SENIOR_INCOME rows no longer have any
    // inline «Выплатить» pill — they just show «Ожидает выплаты» status.
    // Scoped by senderId so a SENIOR only sees the pill for their own payouts.
    const showPayPayout =
      !locked &&
      isSenior &&
      tx.type === 'PAYOUT' &&
      tx.status === 'PENDING_PAYMENT' &&
      !!tx.payoutRequestId &&
      tx.senderId === currentUserId
    // Drop role - phase 3 (manual payout confirmation, spec §8.4). ADMIN
    // sees «Подтвердить оплату» on every PAYOUT row in
    // PENDING_PAYMENT. The action records which admin actually received the
    // off-platform money and flips the PAYOUT to PAID (see ConfirmPayoutDialog).
    // Owner decision 2026-12-15: a MANAGER gets it too, except where the server says it would refuse
    // him (`canConfirmPayout: false`); a row without that answer keeps the button, the API decides.
    const showConfirmPayout =
      !locked &&
      (isAdmin || (role === 'MANAGER' && tx.canConfirmPayout !== false)) &&
      tx.type === 'PAYOUT' &&
      tx.status === 'PENDING_PAYMENT'
    // task-receipts-frontend. Compact row entry for attach/replace-receipt —
    // visible from ≥768px only (see `onAttachReceipt` doc above). Gated on
    // BOTH the shared RBAC/status rule AND the handler actually being wired
    // (mirrors every other row action in this component) — surfaces omitted
    // read-only consumers (e.g. the dashboard's ActiveTransactionsTable) do
    // not render an inert button.
    const hasReceipt = !!(tx.receiptDocumentId || tx.receiptExternalUrl)
    const showAttachReceipt =
      !locked && !!onAttachReceipt && canAttachReceipt(tx, currentUserId, role)

    return (
      <m.tr
        ref={ref}
        initial={false}
        // task-soft-delete-and-money-audit: a deleted row (visible only to
        // ADMIN via the «показать удалённые» toggle) is dimmed —
        // motion's `animate.opacity` is an inline style, so a Tailwind
        // opacity utility class would be silently overridden by it; the dim
        // has to be expressed here instead.
        animate={{ opacity: isDeleted ? 0.55 : 1, y: 0 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.08, ease: 'easeOut' }}
        className={cn(
          'border-b border-border/50 transition-colors text-sm',
          onClick
            ? 'cursor-pointer hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
            : 'hover:bg-muted/30',
        )}
        onClick={() => onClick?.(tx)}
        onKeyDown={
          onClick
            ? (e) => {
                // A key pressed on a button inside the row belongs to that button.
                if (e.target !== e.currentTarget) return
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onClick(tx)
                }
              }
            : undefined
        }
        tabIndex={onClick ? 0 : undefined}
        aria-label={
          onClick ? t`Відкрити транзакцію: ${i18n._(typeLabelMessage(tx.type))}` : undefined
        }
        data-list-row
        data-testid={`tx-row-${tx.id}`}
        data-tx-type={tx.type}
        data-tx-deleted={isDeleted ? 'true' : undefined}
      >
        <td className="py-3 px-4 whitespace-nowrap">
          <TypeBadge type={tx.type} />
        </td>

        {/* From → To */}
        <td className="py-3 px-4 min-w-0 max-w-56">
          {/* QA-LOW-3: a MANAGER's rows arrive with every party stripped (owner Q3), so the
              sender -> receiver pair would read "<project> → —"; the project link below is the cell.
              PR #1639 QA-LOW-2: an ADMIN-period row reaches a former partner with both parties
              (spec §5.1), so it keeps the ADMIN pair. */}
          {!managerLayout && <FromTo tx={tx} />}
          {/* PR #1629 QA-MED-1: his own payout (the API returns him no other) names him as receiver. */}
          {managerLayout && tx.type === 'MANAGER_PAYOUT' && (
            <FromTo
              tx={{
                ...tx,
                receiverId: tx.receiverId ?? user?.id ?? null,
                receiverName: tx.receiverName ?? user?.displayName ?? null,
              }}
            />
          )}
          {/* D-PAYEE: the mapper unmasks a receiver for a MANAGER only on a salary he may pay. */}
          {managerLayout && tx.type !== 'MANAGER_PAYOUT' && tx.receiverName && (
            <p className="text-sm truncate" data-testid="tx-row-manager-payee">
              {tx.receiverName}
            </p>
          )}
          {/* Project link below the pair. ADMIN_INCOME's pair already names the project, so it is
              skipped there — except for a MANAGER, who has no pair (PR #1601 QA-LOW-1). */}
          {tx.projectName && tx.projectId && (tx.type !== 'ADMIN_INCOME' || managerLayout) && (
            <Link
              to="/projects/$projectId"
              params={{ projectId: tx.projectId }}
              className="text-xs text-muted-foreground hover:text-foreground mt-0.5 truncate max-w-48 block"
              onClick={(e) => e.stopPropagation()}
            >
              {tx.projectName}
            </Link>
          )}
          {tx.salaryMonth && (
            <p className="text-xs text-muted-foreground mt-0.5">
              {formatMonthLabel(tx.salaryMonth, locale)}
            </p>
          )}
        </td>

        <td className="py-3 px-4 tabular-nums font-medium whitespace-nowrap">
          <span>{fmtUsd(tx.amount, tx.currency, rates)}</span>
          {tx.currency !== 'USD' && tx.currency !== 'USDT' && (
            <p className="text-[11px] text-muted-foreground font-normal">
              {fmtAmount(tx.amount, tx.currency)}
            </p>
          )}
          {/* task-cascade-preview-ui (task 5). A partly-paid obligation is a
              state that did not exist before tasks 3/3b, and the amount column
              alone cannot express it: the row says 8 000 while only 3 000 is
              still owed. Amber rather than the muted grey of «Доля: X%» — this
              is new information worth catching while scanning, but it is not a
              problem, so not destructive. Absent on every row without an
              accumulator, which is nearly all of them. */}
          {settlement && (
            <p
              className="text-[11px] font-normal text-amber-400"
              data-testid={`tx-row-settled-${tx.id}`}
            >
              {t`Сплачено ${fmtAmount(settlement.settled, settlement.settledCurrency)}`}
              {/* COPY-M-2: «к доплате», the same name the detail dialog, the
                  cascade panel and the settle dialog use for the SAME number
                  from the SAME function. It was «осталось» here alone, and the
                  operator crosses all four surfaces in one scenario. Measured
                  by the copy reviewer: two lines in a ~150px cell either way,
                  so the unification costs nothing.
                  UX-3: absent entirely once there is nothing left to pay —
                  «к доплате 0,00» is a line to read and discard. */}
              {/* ONE number, ONE condition. The explicit `remaining !== null`
                  test that stood beside `> 0` was dead at RUNTIME — `null > 0`
                  is already `false`, which the mutation gate proved by deleting
                  it with every test still green. It was NOT dead to the type
                  system, though: dropping it alone made `remaining` a
                  `number | null` inside the branch and `pnpm typecheck` caught
                  it. Collapsing to a single narrowed value satisfies both.
                  Cross-currency (`null`) and fully closed (`0`) mean the same
                  thing here: no actionable remainder. */}
              {remainingToPay > 0 && t` · до сплати ${fmtAmount(remainingToPay, tx.currency)}`}
            </p>
          )}
          {/* SENIOR_INCOME — show the snapshot share % so ADMIN/SENIOR
            can see what split this row will use at payout time. The snapshot
            is immutable (set on creation), so historical rows keep their
            original % even if the project override changes later.
            task-team-senior-share-override: also surface the source if the
            row has one — legacy rows (no source) render as before. */}
          {tx.type === 'SENIOR_INCOME' &&
            tx.seniorSharePercent !== null &&
            (isAdmin || (isSenior && tx.receiverId === currentUserId)) && (
              <p
                className="text-[11px] text-muted-foreground font-normal"
                data-testid={`tx-row-senior-share-${tx.id}`}
                title={
                  tx.seniorSharePercentSource
                    ? t`Джерело відсотка частки: ${
                        tx.seniorSharePercentSource === 'PROJECT'
                          ? t`задано в проєкті`
                          : tx.seniorSharePercentSource === 'TEAM'
                            ? t`задано в команді`
                            : t`особистий відсоток сеньйора за замовчуванням`
                      }`
                    : t`Відсоток частки сеньйора від цієї транзакції`
                }
              >
                {t`Частка: ${tx.seniorSharePercent}%`}
                {tx.seniorSharePercentSource ? (
                  <span
                    className="ml-1 text-[10px] uppercase tracking-wide opacity-75"
                    data-testid={`tx-row-senior-share-source-${tx.id}`}
                    data-share-source={tx.seniorSharePercentSource}
                  >
                    ·{' '}
                    {tx.seniorSharePercentSource === 'PROJECT'
                      ? t`проєкт`
                      : tx.seniorSharePercentSource === 'TEAM'
                        ? t`команда`
                        : t`за замовчуванням`}
                  </span>
                ) : null}
              </p>
            )}
        </td>

        <td className="py-3 px-4 text-xs text-muted-foreground whitespace-nowrap">
          {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}
        </td>

        <td className="py-3 px-4">
          <div className="flex flex-wrap items-center gap-1">
            <StatusBadge status={tx.status} />
            {isDeleted && <DeletedBadge reason={tx.deletionReason} />}
            {tx.adminPeriod && <AdminPeriodBadge />}
            {isAdmin && tx.type === 'SALARY' && tx.salaryOverrideConflict && (
              <SalaryConflictBadge />
            )}
            {tx.isTransferShared && <SharedTransferBadge />}
          </div>
          {tx.rejectionReason && (
            <p
              className="text-xs text-destructive mt-0.5 max-w-40 truncate"
              title={tx.rejectionReason}
            >
              {tx.rejectionReason}
            </p>
          )}
        </td>

        <td className="py-3 px-4" hidden={hideActions} onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-1">
            {/* task-soft-delete-and-money-audit. A deleted row shows ONLY the
                restore action (ADMIN) — every other action above is gated
                `!isDeleted`, so this is the sole affordance left. */}
            {canRestore && onRestore && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10"
                onClick={() => onRestore(tx)}
                data-testid={`tx-row-restore-${tx.id}`}
              >
                <RotateCcw className="h-3.5 w-3.5 mr-1" />
                {t`Відновити`}
              </Button>
            )}
            {canValidate && onValidate && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-blue-400 hover:text-blue-300 hover:bg-blue-500/10"
                onClick={() => onValidate(tx)}
                data-testid={`tx-row-validate-${tx.id}`}
              >
                <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                {t`Перевірити`}
              </Button>
            )}
            {showInitiatePayout && onInitiatePayout && (
              <Button
                variant="default"
                size="sm"
                className="h-7 px-2 text-xs bg-primary/90 text-primary-foreground hover:bg-primary"
                onClick={() => onInitiatePayout(tx.id)}
                data-testid={`tx-row-initiate-payout-${tx.id}`}
              >
                <Wallet className="h-3.5 w-3.5 mr-1" />
                {t`Виплатити`}
              </Button>
            )}
            {showPayPayout && onOpenPayoutDetail && tx.payoutRequestId && (
              <Button
                variant="default"
                size="sm"
                className="h-7 px-2 text-xs bg-primary/90 text-primary-foreground hover:bg-primary"
                onClick={() => onOpenPayoutDetail(tx.payoutRequestId!)}
                data-testid={`row-pay-payout-${tx.id}`}
              >
                <Wallet className="h-3.5 w-3.5 mr-1" />
                {t`Оплатити`}
              </Button>
            )}
            {showConfirmPayout && onConfirmPayout && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10"
                onClick={() => onConfirmPayout(tx)}
                data-testid={`confirm-payout-button-${tx.id}`}
              >
                <BadgeCheck className="h-3.5 w-3.5 mr-1" />
                {t`Підтвердити оплату`}
              </Button>
            )}
            {canEdit && onEdit && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-amber-400 hover:text-amber-300 hover:bg-amber-500/10"
                onClick={() => onEdit(tx)}
                data-testid={`tx-row-edit-${tx.id}`}
              >
                <Edit2 className="h-3.5 w-3.5 mr-1" />
                {t`Виправити`}
              </Button>
            )}
            {canPaySalary && onPaySalary && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-green-400 hover:text-green-300 hover:bg-green-500/10"
                onClick={() => onPaySalary(tx)}
                data-testid={`tx-row-pay-salary-${tx.id}`}
              >
                {t`Розрахуватися`}
              </Button>
            )}
            {canAddSalaryPart && onAddSalaryPart && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/60"
                onClick={() => onAddSalaryPart(tx)}
                data-testid={`tx-row-add-salary-part-${tx.id}`}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                {t`Додати частину зарплати`}
              </Button>
            )}
            {canSettleSeniorPayout && onSettleSeniorPayout && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-green-400 hover:text-green-300 hover:bg-green-500/10"
                onClick={() => onSettleSeniorPayout(tx)}
                data-testid={`tx-row-settle-senior-payout-${tx.id}`}
              >
                {t`Розрахуватися`}
              </Button>
            )}
            {!locked && isAdmin && onEditManagerAttribution && isManagerAttributionRow(tx) && (
              <ManagerAttributionAction tx={tx} onEdit={onEditManagerAttribution} />
            )}
            {canAdminEdit && onAdminEdit && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground hover:bg-muted/60"
                onClick={() => onAdminEdit(tx)}
                title={t`Редагувати`}
              >
                <Edit2 className="h-3.5 w-3.5" />
              </Button>
            )}
            {canAdminDelete && onDelete && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                onClick={() => onDelete(tx)}
                title={t`Видалити`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
            {/* task-receipts-frontend. Attach/replace-receipt affordance —
                hidden below md (768px), the row's actions cell is already a
                tight horizontal-scroll strip on mobile; the primary mobile
                entry is the button inside TransactionDetailDialog instead. */}
            <div className="hidden md:inline-flex">
              {showAttachReceipt ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn(
                    'h-7 w-7 p-0',
                    hasReceipt
                      ? 'text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted/60',
                  )}
                  onClick={() => onAttachReceipt?.(tx)}
                  title={hasReceipt ? t`Замінити чек` : t`Прикріпити чек`}
                  aria-label={hasReceipt ? t`Замінити чек` : t`Прикріпити чек`}
                  data-testid={`tx-row-attach-receipt-${tx.id}`}
                >
                  <Receipt className="h-3.5 w-3.5" />
                </Button>
              ) : hasReceipt ? (
                <span
                  className="inline-flex h-7 w-7 items-center justify-center text-emerald-400/60"
                  title={t`Чек прикріплено`}
                  aria-label={t`Чек прикріплено`}
                  data-testid={`tx-row-receipt-indicator-${tx.id}`}
                >
                  <Receipt className="h-3.5 w-3.5" />
                </span>
              ) : null}
            </div>
          </div>
        </td>
      </m.tr>
    )
  },
)

TransactionRow.displayName = 'TransactionRow'
