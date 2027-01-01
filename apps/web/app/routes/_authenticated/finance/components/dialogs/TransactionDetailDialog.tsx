import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { RowWriteUnknownBanner } from '../RowWriteUnknownBanner'
import { settleRowWriteWithLists } from '../../row-writes'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatMonthLabel, type TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { ChevronLeft, Paperclip, Wallet, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  fmtAmount,
  STATUS_COLORS,
  statusLabelMessage,
  typeLabelMessage,
  todayRateStaleTime,
  type ExchangeRates,
} from '../../constants'
import { financeApi } from '../../api'
import { useCheckRow } from '../../hooks/useCheckRow'
import { amountFigure, counterpartyTitle } from '../../list-view'
import {
  DetailFooterActions,
  DetailHeaderActions,
  DetailKey,
  heldProps,
  useDetailActions,
  type DetailActionItems,
} from '../DetailActions'
import type { RowActionHandlers } from '../RowActionButtons'
import { SharedTransferNote } from '../transaction-row/SharedTransfer'
import { ReceiptPanel } from './receipt-panel'
import { AttachReceiptSheet } from './AttachReceiptSheet'
import { PayoutDetailDialog } from './PayoutDetailDialog'
import { canAttachReceipt } from '../receipt-permissions'
import { AdminPeriodBadge } from '../TransactionRow'
import { FACT_INNER, FACT_ROW, FactCard, FactsPlaceholder, TransactionFacts } from './detail-facts'

// task-receipts-frontend (design-spec §5.6): types eligible for the
// split-view receipt panel. Extends the pre-existing set with SALARY /
// ADMIN_TRANSFER / DIVIDEND_TO_ADMIN (now mandatory-receipt flows) and fixes
// a pre-existing gap — DROP_INCOME could already carry a receipt (mandatory
// since day one, same as SENIOR_INCOME) but never got the split-view
// preview. PAYOUT / PAYOUT_ADMIN are deliberately NOT added — out of scope
// (A5 — they use the on-chain txHash mechanism via payout-requests instead).
const RECEIPT_ELIGIBLE_TYPES = new Set<TransactionDto['type']>([
  'ADMIN_INCOME',
  'SENIOR_INCOME',
  'DROP_INCOME',
  'EXPENSE',
  'SALARY',
  'ADMIN_TRANSFER',
  'DIVIDEND_TO_ADMIN',
])

// ── Containers ─────────────────────────────────────────────────────────────────

/**
 * The detail of one record away from a list pane. Phone and tablet: a screen of its own over the list,
 * which stays mounted under it, so the way back is to the same place. Desktop: a dialog.
 */
export function TransactionDetailDialog({
  tx,
  isPending = false,
  onClose,
  canQuickPayout = false,
  onQuickPayout,
  actions,
}: {
  tx: TransactionDto | null
  /** An address asks for a record the list has not brought yet: the screen opens with a placeholder. */
  isPending?: boolean
  onClose: () => void
  /**
   * If true and `tx` is a VALIDATED SENIOR_INCOME owned by the viewer, the
   * footer surfaces a primary «Выплатить» button. RBAC is enforced by the
   * caller (only SENIOR receives `true` here).
   */
  canQuickPayout?: boolean
  onQuickPayout?: (tx: TransactionDto) => void
  /** Phone / tablet: the row's gated actions (§3.4 «detail buttons»). */
  actions?: RowActionHandlers
}) {
  const { t } = useLingui()
  const isPage = useDeviceClass() !== 'desktop'
  // Without `actions` (a profile, a project) the detail opens the receipt sheet itself.
  const [attachOpen, setAttachOpen] = useState(false)
  const d = useTransactionDetail(tx)
  const { row } = d
  // The payout window with the manual confirmation, where the page has none of its own.
  const [payoutId, setPayoutId] = useState<string | null>(null)
  // It opens once the detail is gone and focus is back on the row, so that the payout window returns
  // focus there and not to the button that left with the detail.
  const nextPayoutId = useRef<string | null>(null)
  const openNextPayout = () => {
    setPayoutId(nextPayoutId.current)
    nextPayoutId.current = null
  }
  const openPayoutHere = (id: string) => {
    nextPayoutId.current = id
    onClose()
  }
  const items = useDetailActions(
    d.readOnly ? null : row,
    actions,
    actions ? actions.onOpenPayoutDetail : openPayoutHere,
  )
  // The receipt sheet takes the place of the detail: two modals would fight over focus and Esc.
  const open = (!!tx || isPending) && !attachOpen
  const onOpenChange = (o: boolean) => !o && onClose()
  const onAttach = actions ? undefined : () => setAttachOpen(true)
  const quickPayout =
    row && !d.readOnly && canQuickPayout && onQuickPayout ? (
      <Button
        className="h-11 w-full sm:w-auto"
        onClick={() => onQuickPayout(row)}
        data-testid="detail-quick-payout"
      >
        <Wallet className="h-3.5 w-3.5 mr-1" />
        {t`Сплатити компанії`}
      </Button>
    ) : null
  const title = t`Деталі транзакції`
  const description = t`Повна інформація про фінансову транзакцію, статус і прикріплений чек.`

  return (
    <>
      {isPage ? (
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetContent
            side="right"
            showCloseButton={false}
            onCloseAutoFocus={openNextPayout}
            data-testid="transaction-detail-page"
            // Under the page lies the list, not a scrim. On a tablet the rail stays in view (§3.2).
            overlayClassName="bg-background backdrop-blur-none sm:left-20"
            // It leaves at once: an emptied record must not be seen sliding away.
            className="bottom-[var(--safe-bottom)] w-full max-w-none gap-0 overflow-y-auto border-0 bg-background p-0 shadow-none [scrollbar-gutter:stable] data-[state=closed]:hidden data-[state=open]:duration-300 sm:w-[calc(100%-80px)] sm:max-w-none"
          >
            <SheetTitle className="sr-only">{title}</SheetTitle>
            <SheetDescription className="sr-only">{description}</SheetDescription>
            {/* The screen and its bars fill the width; what is read keeps a column in the middle. */}
            <div data-testid="detail-column" className="flex min-h-full flex-col">
              <header
                data-testid="detail-header"
                className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-1 bg-background px-1.5"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="mr-auto size-11 [&_svg]:size-6"
                  onClick={onClose}
                  aria-label={t`Назад`}
                  data-testid="back-button"
                >
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <DetailHeaderActions items={items} dense={false} />
              </header>
              <div
                data-testid="detail-content"
                className="mx-auto w-full max-w-[640px] flex-1 px-4 pt-2 pb-6 min-[375px]:px-8"
              >
                <TransactionDetailBody d={d} items={items} onAttach={onAttach} />
              </div>
              <DetailFooter items={items} column="mx-auto w-full max-w-[640px] px-4 sm:px-8">
                {quickPayout}
              </DetailFooter>
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <Dialog open={open} onOpenChange={onOpenChange}>
          <CrmDialogContent
            // Stryker disable next-line StringLiteral,ConditionalExpression: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
            maxWidth={d.isReceiptShown ? 'sm:max-w-5xl' : 'sm:max-w-lg'}
            onCloseAutoFocus={openNextPayout}
          >
            <CrmDialogHeader>
              <DialogTitle className="pr-10 text-base">{title}</DialogTitle>
              <DialogDescription className="sr-only">{description}</DialogDescription>
            </CrmDialogHeader>
            <CrmDialogBody className="pb-4">
              <TransactionDetailBody d={d} items={items} onAttach={onAttach} isWide />
            </CrmDialogBody>
            {/* A read-only (ADMIN-period) row gets the footer with only an explicit close button. */}
            {row && (d.readOnly || quickPayout || items.footer.length > 0) && (
              <CrmDialogFooter>
                <Button
                  variant="outline"
                  className="pointer-coarse:h-11"
                  onClick={onClose}
                  data-testid="detail-close"
                >
                  {t`Закрити`}
                </Button>
                {quickPayout}
                {items.footer.length > 0 ? <DetailFooterActions items={items} /> : null}
              </CrmDialogFooter>
            )}
          </CrmDialogContent>
        </Dialog>
      )}
      <AttachReceiptSheet tx={tx && attachOpen ? row : null} onClose={() => setAttachOpen(false)} />
      {actions ? null : (
        <PayoutDetailDialog
          open={!!payoutId}
          onClose={() => setPayoutId(null)}
          payoutId={payoutId}
        />
      )}
    </>
  )
}

/** The money actions, pinned to the lower edge; nothing at all when the viewer has none. */
function DetailFooter({
  items,
  column,
  children,
}: {
  items: DetailActionItems
  /** The bar fills its container; the buttons keep the column of the text above them. */
  column: string
  children?: ReactNode
}) {
  const hasActions = items.footer.length > 0 || !!items.held
  if (!hasActions && !children) return null
  return (
    <footer
      data-testid="detail-footer"
      className="sticky bottom-0 border-t border-border bg-background pt-3 pb-[calc(env(safe-area-inset-bottom)+16px)]"
    >
      <div className={column}>
        {hasActions ? <DetailFooterActions items={items} /> : null}
        {children}
      </div>
    </footer>
  )
}

/**
 * The detail as a pane, not a dialog: the tablet list + detail split at ≥ 900 (§3.2) and the
 * desktop panel (§3.3). Top bar «Транзакція», the body scrolls, the money actions sit in a
 * sticky footer.
 */
export function TransactionDetailPane({
  tx,
  actions,
  onClose,
}: {
  tx: TransactionDto
  /** The page opens every form of the row, the receipt sheet too: one at a time. */
  actions?: RowActionHandlers
  /** The desktop panel (§3.3) closes; the tablet split pane has no close button. */
  onClose?: () => void
}) {
  const { t } = useLingui()
  const d = useTransactionDetail(tx)
  const items = useDetailActions(d.readOnly ? null : d.row, actions, actions?.onOpenPayoutDetail)
  const isPanel = !!onClose
  // `E` on the row in the table edits too; this is the same key once focus is in the panel.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!isPanel || !items.edit || e.key !== 'e' || e.metaKey || e.ctrlKey || e.altKey) return
    // Keys of a portalled menu or sheet bubble here through React; they are not the panel's.
    if (!e.currentTarget.contains(e.target as Node)) return
    e.preventDefault()
    items.edit.run()
  }
  return (
    <section
      aria-labelledby="transaction-detail-pane-title"
      data-testid="transaction-detail-pane"
      className="flex min-h-full flex-col"
      onKeyDown={onKeyDown}
    >
      <header
        data-testid="detail-header"
        data-panel={isPanel}
        className="sticky top-0 z-10 flex h-15 shrink-0 items-center gap-1 border-border bg-background pr-3 pl-6 data-[panel=true]:border-b"
      >
        <h2 id="transaction-detail-pane-title" className="mr-auto text-[17px] font-semibold">
          {t`Транзакція`}
        </h2>
        <DetailHeaderActions items={items} dense={isPanel} />
        {isPanel ? (
          <>
            <DetailKey>Esc</DetailKey>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 pointer-coarse:size-11"
              onClick={onClose}
              aria-label={t`Закрити`}
              data-testid="transaction-detail-pane-close"
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </>
        ) : null}
      </header>
      <div className="flex-1 px-10 pt-6 pb-6">
        <TransactionDetailBody d={d} items={items} />
      </div>
      <DetailFooter items={items} column="px-6" />
    </section>
  )
}

type TransactionDetailState = ReturnType<typeof useTransactionDetail>

/**
 * The list may have been read after the single record: then its row says what is true now, and the
 * record adds only what a list does not carry.
 */
function newestOf(
  tx: TransactionDto | null,
  detail: TransactionDto | undefined,
  detailUpdatedAt: number,
  client: QueryClient,
): TransactionDto | null {
  if (!tx || !detail) return detail ?? tx
  // Whichever list brought this very row, also the one of a profile.
  const isListNewer = client
    .getQueryCache()
    .getAll()
    .some(
      ({ state }) =>
        state.dataUpdatedAt > detailUpdatedAt &&
        Array.isArray(state.data) &&
        state.data.includes(tx),
    )
  return isListNewer
    ? { ...detail, ...tx, payoutRequest: detail.payoutRequest ?? tx.payoutRequest }
    : detail
}

/** The fresh single transaction and what the body derives from it; shared by dialog and pane. */
function useTransactionDetail(tx: TransactionDto | null) {
  const { user } = useAuth()
  // Fetch fresh single transaction (includes payoutRequest details)
  const {
    data: detail,
    isLoading,
    dataUpdatedAt: detailUpdatedAt,
  } = useQuery({
    queryKey: ['transaction', tx?.id],
    queryFn: () => financeApi.getTransaction(tx!.id),
    enabled: !!tx,
    staleTime: 30_000,
  })
  // SOL3-M-6: «Оновити» re-reads the detail too; a fresh answer in another state ends the marker,
  // also for a row the list no longer returns (deleted with the switch off).
  const client = useQueryClient()
  useEffect(() => {
    // Stryker disable next-line LogicalOperator: TanStack sets data and dataUpdatedAt together, so `||` takes the same branch
    if (detail && detailUpdatedAt) void settleRowWriteWithLists(detail, detailUpdatedAt, client)
  }, [detail, detailUpdatedAt, client])

  const { data: rates, isLoading: isRatePending } = useQuery<ExchangeRates>({
    queryKey: ['exchange-rate', 'today'],
    queryFn: () => api.get<ExchangeRates>('/finance/exchange-rate').then((r) => r.data),
    enabled: !!tx,
    staleTime: todayRateStaleTime,
  })

  // Renamed from bare `t` (pre-existing) — `useLingui()`'s own `t` macro
  // occupies that name in this function's scope now.
  const row = newestOf(tx, detail, detailUpdatedAt, client)

  // Transactions that can carry a receipt — split view applies only when a
  // receipt is meaningful. For purely on-chain transactions (PAYOUT,
  // PAYOUT_ADMIN) the receipt panel becomes an «Open in Etherscan» surface
  // via TX hash links inline instead.
  const hasExistingReceipt = !!(row?.receiptDocumentId || row?.receiptExternalUrl)
  // Former partner history §2: an ADMIN-era row is read-only here too (no attach, no payout).
  const readOnly = !!row?.adminPeriod
  // A read-only row without a receipt has nothing to show in the panel: no empty split view.
  const showReceiptPanel = row
    ? RECEIPT_ELIGIBLE_TYPES.has(row.type) && !(readOnly && !hasExistingReceipt)
    : // Stryker disable next-line BooleanLiteral: the `false` alternative only
      // matters when `row` is falsy, and `row` is falsy exactly when `tx` is
      // (`<Dialog open={!!tx}>`) — the dialog is closed and its content
      // unmounted, so `showReceiptPanel` never reaches any JSX a test could
      // observe on that branch.
      false
  const showAttachButton = row
    ? !readOnly &&
      canAttachReceipt(
        row,
        user?.id,
        // Stryker disable next-line StringLiteral: canAttachReceipt only compares
        // role against the literal 'ADMIN' — any other string
        // (the '' fallback or the mutant's "Stryker was here!") is equally
        // non-matching, so no test can observe a difference between them.
        user?.role ?? '',
      )
    : // Stryker disable next-line BooleanLiteral: same reasoning as
      // `showReceiptPanel` above — reached only when `row` is falsy, i.e. the
      // dialog is closed and unmounted.
      false
  // Same audience the server already uses for the audit fields on this DTO.
  const privileged = user?.role === 'ADMIN'

  return {
    row,
    rates,
    isRatePending,
    isLoading,
    readOnly,
    showReceiptPanel,
    showAttachButton,
    hasExistingReceipt,
    /** A preview to show, not only the place for one. */
    isReceiptShown: showReceiptPanel && hasExistingReceipt,
    privileged,
  }
}

function TransactionDetailBody({
  d,
  items,
  onAttach,
  // Stryker disable next-line BooleanLiteral: only picks a two-column grid class; jsdom computes no layout
  isWide = false,
}: {
  d: TransactionDetailState
  items: DetailActionItems
  /** Set where the detail opens the receipt sheet itself, not through the row's actions. */
  onAttach?: (() => void) | undefined
  /** A dialog with a receipt: the facts beside the preview. */
  isWide?: boolean
}) {
  const { t } = useLingui()
  const { row } = d
  const checkRow = useCheckRow(row)
  if (!row)
    return (
      <>
        <div aria-hidden="true" className="mb-4 flex flex-col gap-1">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-10 w-52" />
          <Skeleton className="h-7 w-28 rounded-full" />
        </div>
        <FactsPlaceholder />
      </>
    )
  const attach = items.receipt
    ? { label: items.receipt.label, run: items.receipt.run, props: heldProps(items.receipt) }
    : onAttach && d.showReceiptPanel && d.showAttachButton
      ? {
          label: d.hasExistingReceipt ? t`Замінити чек` : t`Прикріпити чек`,
          run: onAttach,
          props: {},
        }
      : null
  return (
    <div
      className={cn(
        // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
        'grid grid-cols-1 gap-6',
        // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
        isWide && d.isReceiptShown && 'md:grid-cols-[40%_1fr]',
      )}
    >
      <div className="min-w-0">
        <RowWriteUnknownBanner txId={row.id} onRefresh={checkRow} />
        <DetailHead tx={row} rates={d.rates} isRatePending={d.isRatePending} />
        {row.isTransferShared && (
          <div className="mb-4">
            <SharedTransferNote />
          </div>
        )}
        <TransactionFacts
          tx={row}
          rates={d.rates}
          isRatePending={d.isRatePending}
          isPending={d.isLoading}
          privileged={d.privileged}
        />
        {/* COPY: the full id, for a word to an admin (SOL-L-1). */}
        <p
          data-testid="detail-id"
          className="mt-3 px-4 text-xs text-balance text-muted-foreground tabular-nums"
        >
          <Trans>ID:</Trans>{' '}
          {row.id.split('-').map((part, i) => (
            // A line ends after a hyphen only, and the two lines come out even.
            <Fragment key={i}>
              {i > 0 ? (
                <>
                  -<wbr />
                </>
              ) : null}
              <span className="whitespace-nowrap">{part}</span>
            </Fragment>
          ))}
        </p>
      </div>
      {d.showReceiptPanel || attach ? (
        <section aria-labelledby="detail-receipt-title" className="min-w-0">
          <h3
            id="detail-receipt-title"
            className="mb-2 px-1 text-xs font-medium tracking-wider text-muted-foreground uppercase"
          >
            {t`Чек`}
          </h3>
          {d.isReceiptShown ? (
            <div className="not-last:mb-3">
              <ReceiptPanel tx={row} />
            </div>
          ) : null}
          {attach ? (
            <FactCard>
              <button
                type="button"
                className={cn(
                  FACT_ROW,
                  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                  'w-full text-left text-primary transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-disabled:opacity-50',
                )}
                onClick={attach.run}
                data-testid={items.receipt ? 'row-action-receipt' : 'detail-attach-receipt'}
                {...attach.props}
              >
                <span className={FACT_INNER}>
                  <Paperclip aria-hidden="true" className="size-4.5 shrink-0" />
                  {attach.label}
                </span>
              </button>
            </FactCard>
          ) : d.isReceiptShown ? null : (
            <FactCard>
              <p
                data-testid="receipt-panel-empty"
                className="flex min-h-[52px] items-center px-4 text-muted-foreground"
              >
                {t`Немає прикріпленого чека`}
              </p>
            </FactCard>
          )}
        </section>
      ) : null}
    </div>
  )
}

/** Longer figures step down a size: the amount never breaks, «≈» never stands alone (FID-M-5). */
const LONG_FIGURE = 15

/** The other side, the signed amount in the default ink on every row (§3.5), the status under it. */
function DetailHead({
  tx,
  rates,
  isRatePending,
}: {
  tx: TransactionDto
  rates: ExchangeRates | undefined
  isRatePending: boolean
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { user } = useAuth()
  // Stryker disable next-line StringLiteral: the role is only compared with real roles, so any other fallback string reads the same
  const role = user?.role ?? ''
  // SOL-M-2: the same signed, viewer-aware figure as the row (an expense keeps its «−»).
  const figure = amountFigure(tx, role, user?.id, rates)
  // The title of the row in the list of the same viewer: an HR and a JUNIOR have a list of salaries.
  const isByMonth = tx.type === 'SALARY' && (role === 'HR' || role === 'JUNIOR')
  const monthTitle = tx.salaryMonth ? formatMonthLabel(tx.salaryMonth, locale) : t`Без місяця`
  const title = isByMonth
    ? monthTitle
    : counterpartyTitle(tx, role, user?.id, t`Рахунок компанії`) ||
      i18n._(typeLabelMessage(tx.type))
  const isConverted = tx.currency === 'EUR' || tx.currency === 'UAH'
  return (
    <div data-testid="detail-head" className="mb-4 flex flex-col items-start">
      <p
        data-testid="detail-title"
        className="max-w-full break-words text-[15px] text-muted-foreground"
      >
        {title}
      </p>
      <p
        className={cn(
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          'leading-9 font-bold tracking-tight whitespace-nowrap tabular-nums',
          // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator: layout-only classes; jsdom computes no layout, finance-detail.spec.ts measures them
          figure.text.length > LONG_FIGURE ? 'text-[22px] min-[375px]:text-[26px]' : 'text-[32px]',
        )}
        data-testid="detail-amount"
      >
        {figure.text}
      </p>
      {figure.approx || (isConverted && isRatePending) ? (
        <p data-testid="detail-original" className="text-[13px] text-muted-foreground tabular-nums">
          {fmtAmount(tx.amount, tx.currency)}
        </p>
      ) : null}
      <div className="mt-1.5 flex max-w-full flex-wrap items-center gap-2">
        <span
          data-testid={tx.deletedAt ? 'detail-deleted' : 'detail-status'}
          className={cn(
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            'inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium whitespace-nowrap min-[375px]:px-3 min-[375px]:text-[13px]',
            // As in the list, the mark takes the place of the status: the row no longer counts.
            tx.deletedAt
              ? // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                'border-border text-muted-foreground'
              : STATUS_COLORS[tx.status],
          )}
        >
          {tx.deletedAt ? t`Видалено` : i18n._(statusLabelMessage(tx.status, tx.type))}
        </span>
        {tx.adminPeriod ? <AdminPeriodBadge /> : null}
      </div>
    </div>
  )
}
