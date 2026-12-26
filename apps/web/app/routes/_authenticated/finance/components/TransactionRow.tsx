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
  statusLabelMessage,
  STATUS_COLORS,
  fmtAmount,
  fmtInUsd,
  type ExchangeRates,
} from '../constants'
import { settlementSplit } from '../cascade-preview'
import { getRowActions } from '../row-actions'
import { HELD_PENDING, HELD_UNKNOWN, acknowledgeRowWrite, useRowWrite } from '../row-writes'
import { useRowFailure } from '../row-failures'
import { useEdit } from '../edit-writes'
import { RowStatusPill } from './RowStatusPill'
import { FromTo } from './transaction-row/FromTo'
import { SalaryConflictBadge, hasSalaryConflict } from './transaction-row/SalaryConflictBadge'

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

function StatusBadge({ status, type }: Pick<TransactionDto, 'status' | 'type'>) {
  const { i18n } = useLingui()
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        STATUS_COLORS[status],
      )}
      data-testid={`tx-status-badge-${status.toLowerCase()}`}
    >
      {i18n._(statusLabelMessage(status, type))}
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
      hideActions = false,
    },
    ref,
  ) {
    const { t, i18n } = useLingui()
    const locale = useLocale()
    const { user } = useAuth()
    const isAdmin = role === 'ADMIN'
    const isSenior = role === 'SENIOR'
    // task-soft-delete-and-money-audit. This row can only ever be a deleted
    // one when the viewer is ADMIN AND explicitly toggled
    // «показать удалённые» — every other viewer never receives it (AC2/AC3).
    // No further mutating action is available on it (must restore first) —
    // every `can*`/`show*` gate below is additionally guarded by `!locked`.
    const isDeleted = !!tx.deletedAt
    // §9.2: while a write runs or its result is unknown, the row offers nothing more to do.
    const write = useRowWrite(tx.id)
    const isRefused = useRowFailure(tx.id) !== undefined
    const isEdited = useEdit(tx.id) !== undefined
    const usd = fmtInUsd(tx.amount, tx.currency, rates)
    const heldId = `tx-row-held-${tx.id}`
    const held = write ? { 'aria-disabled': true, 'aria-describedby': heldId } : undefined
    // The masked MANAGER participant cell, except on an ADMIN-period row (both parties, spec §5.1).
    const managerLayout = role === 'MANAGER' && !tx.adminPeriod

    // task-cascade-preview-ui (task 5). `null` on every row without a settle
    // accumulator — which is nearly all of them, so the list is unchanged for
    // the ordinary case.
    const settlement = settlementSplit(tx)
    const remainingToPay = settlement?.remaining ?? 0

    // The §1.2 gates live in `getRowActions` (shared with the phone / tablet detail).
    const actions = getRowActions(tx, role, currentUserId)
    const canValidate = actions.validate
    const showInitiatePayout = actions.initiatePayout
    const canEdit = actions.editRejected
    const canPaySalary = actions.paySalary
    const canAddSalaryPart = actions.addSalaryPart
    const canSettleSeniorPayout = actions.settle
    const canAdminEdit = actions.adminEdit
    const canAdminDelete = actions.delete
    const canRestore = actions.restore
    const showPayPayout = actions.payPayout
    const showConfirmPayout = actions.confirmPayout
    // Gated on the handler too: read-only consumers (the dashboard) render no inert button.
    const hasReceipt = !!(tx.receiptDocumentId || tx.receiptExternalUrl)
    const showAttachReceipt = !!onAttachReceipt && actions.attachReceipt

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
          {/* The figures of the list in Фінанси: USD / USDT as stored, any other currency «≈» in USD. */}
          <span>{usd === null ? fmtAmount(tx.amount, tx.currency) : `≈ ${usd}`}</span>
          {usd !== null && (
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
              {remainingToPay > 0 && t`, до сплати ${fmtAmount(remainingToPay, tx.currency)}`}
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
            (isAdmin || (isSenior && !!currentUserId && tx.receiverId === currentUserId)) && (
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
            {write || isRefused || isEdited ? (
              <RowStatusPill tx={tx} />
            ) : (
              <StatusBadge status={tx.status} type={tx.type} />
            )}
            {isDeleted && <DeletedBadge reason={tx.deletionReason} />}
            {tx.adminPeriod && <AdminPeriodBadge />}
            {hasSalaryConflict(tx, role) && <SalaryConflictBadge />}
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
          <div
            className="flex items-center gap-1 [&_[aria-disabled]]:opacity-50"
            onClickCapture={write ? (e) => e.stopPropagation() : undefined}
          >
            {/* task-soft-delete-and-money-audit. A deleted row shows ONLY the
                restore action (ADMIN) — every other action above is gated
                `!isDeleted`, so this is the sole affordance left. */}
            {canRestore && onRestore && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10"
                onClick={() => onRestore(tx)}
                data-testid={`tx-row-restore-${tx.id}`}
              >
                <RotateCcw className="h-3.5 w-3.5 mr-1" />
                {t`Відновити`}
              </Button>
            )}
            {canValidate && onValidate && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 text-blue-400 hover:text-blue-300 hover:bg-blue-500/10"
                onClick={() => onValidate(tx)}
                data-testid={`tx-row-validate-${tx.id}`}
              >
                <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                {t`Перевірити`}
              </Button>
            )}
            {showInitiatePayout && onInitiatePayout && (
              <Button
                {...held}
                variant="default"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 bg-primary/90 text-primary-foreground hover:bg-primary"
                onClick={() => onInitiatePayout(tx.id)}
                data-testid={`tx-row-initiate-payout-${tx.id}`}
              >
                <Wallet className="h-3.5 w-3.5 mr-1" />
                {t`Сплатити компанії`}
              </Button>
            )}
            {showPayPayout && onOpenPayoutDetail && tx.payoutRequestId && (
              <Button
                {...held}
                variant="default"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 bg-primary/90 text-primary-foreground hover:bg-primary"
                onClick={() => onOpenPayoutDetail(tx.payoutRequestId!)}
                data-testid={`row-pay-payout-${tx.id}`}
              >
                <Wallet className="h-3.5 w-3.5 mr-1" />
                {t`Оплатити`}
              </Button>
            )}
            {showConfirmPayout && onConfirmPayout && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10"
                onClick={() => onConfirmPayout(tx)}
                data-testid={`confirm-payout-button-${tx.id}`}
              >
                <BadgeCheck className="h-3.5 w-3.5 mr-1" />
                {t`Підтвердити оплату`}
              </Button>
            )}
            {canEdit && onEdit && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 text-amber-400 hover:text-amber-300 hover:bg-amber-500/10"
                onClick={() => onEdit(tx)}
                data-testid={`tx-row-edit-${tx.id}`}
              >
                <Edit2 className="h-3.5 w-3.5 mr-1" />
                {t`Виправити`}
              </Button>
            )}
            {canPaySalary && onPaySalary && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 text-green-400 hover:text-green-300 hover:bg-green-500/10"
                onClick={() => onPaySalary(tx)}
                data-testid={`tx-row-pay-salary-${tx.id}`}
              >
                {t`Розрахуватися`}
              </Button>
            )}
            {canAddSalaryPart && onAddSalaryPart && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 text-muted-foreground hover:text-foreground hover:bg-muted/60"
                onClick={() => onAddSalaryPart(tx)}
                data-testid={`tx-row-add-salary-part-${tx.id}`}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                {t`Додати частину зарплати`}
              </Button>
            )}
            {canSettleSeniorPayout && onSettleSeniorPayout && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs pointer-coarse:h-11 text-green-400 hover:text-green-300 hover:bg-green-500/10"
                onClick={() => onSettleSeniorPayout(tx)}
                data-testid={`tx-row-settle-senior-payout-${tx.id}`}
              >
                {t`Розрахуватися`}
              </Button>
            )}
            {canAdminEdit && onAdminEdit && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 pointer-coarse:size-11 text-muted-foreground hover:text-foreground hover:bg-muted/60"
                onClick={() => onAdminEdit(tx)}
                title={t`Редагувати`}
              >
                <Edit2 className="h-3.5 w-3.5" />
              </Button>
            )}
            {canAdminDelete && onDelete && (
              <Button
                {...held}
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 pointer-coarse:size-11 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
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
                  {...held}
                  variant="ghost"
                  size="sm"
                  className={cn(
                    'h-7 w-7 p-0 pointer-coarse:size-11',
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
          {write && (
            <p id={heldId} className="max-w-56 text-xs text-muted-foreground">
              {i18n._(write.phase === 'pending' ? HELD_PENDING : HELD_UNKNOWN)}
            </p>
          )}
          {/* Without a detail to open, this is the only place where the person can end the marker. */}
          {write?.phase === 'unknown' && !write.isEdit && !onClick && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs pointer-coarse:h-11"
              onClick={() => acknowledgeRowWrite(tx.id)}
            >
              {t`Зрозуміло`}
            </Button>
          )}
        </td>
      </m.tr>
    )
  },
)

TransactionRow.displayName = 'TransactionRow'
