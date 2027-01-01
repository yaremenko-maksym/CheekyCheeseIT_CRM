import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { StickyPageHeader } from '@/components/crm/StickyPageHeader'
import { useQuery } from '@tanstack/react-query'
import { CalendarX2, Hash, Plus } from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { cn } from '@/lib/utils'
import { DOCK_ROOM } from '@/components/ui/responsive-sheet'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

import { api } from '@/lib/axios'
import { financeApi } from './api'
import { todayRateStaleTime, type ExchangeRates } from './constants'
import { TransactionsTable } from './components/TransactionsTable'
import { forgetRowFailures } from './row-failures'
import { DeskDetailPanel, DOCK_QUERY } from './components/DeskDetailPanel'
import { TransactionList } from './components/TransactionList'
import { MissingDetailNotice } from './components/ListStateNotices'
import type { RowActionHandlers } from './components/RowActionButtons'
import { PullToRefresh } from '@/components/ui/pull-to-refresh'
import { useDeviceClass } from '@/hooks/use-device-class'
import { PANE_QUERY, useMediaQuery } from '@/hooks/use-media-query'
import { TwoPane } from '@/components/ui/two-pane'
import {
  isValidateQueueRow,
  parseFinanceSearch,
  patchSearch,
  roleEffectiveSearch,
  type FinanceSearch,
} from './finance-search'
import {
  CreateTransactionDialog,
  type LeaveSheet,
} from './components/dialogs/CreateTransactionDialog'
import { resolveSalaryPrefillCurrency } from './components/dialogs/create-transaction/shared'
import { ValidateDialog } from './components/dialogs/ValidateDialog'
import { EditSeniorIncomeDialog } from './components/dialogs/EditSeniorIncomeDialog'
import { PaySalaryDialog } from './components/dialogs/PaySalaryDialog'
import { SettleSeniorPayoutDialog } from './components/dialogs/SettleSeniorPayoutDialog'
// CompanySharePayoutModal (batch payout) — re-activated by
// feat/finance-payout-flow (#7), replaced task-company-share-cta. SENIOR
// manually creates a payout request by selecting one or more VALIDATED
// SENIOR_INCOME rows. The old auto-create path on receipt validation has been
// removed to eliminate duplicate payouts.
import { CompanySharePayoutModal } from './components/dialogs/CompanySharePayoutModal'
import { PayoutDetailDialog } from './components/dialogs/PayoutDetailDialog'
import {
  TransactionDetailDialog,
  TransactionDetailPane,
} from './components/dialogs/TransactionDetailDialog'
import { DeleteTransactionDialog } from './components/dialogs/DeleteTransactionDialog'
import { CheckHashDialog } from './components/dialogs/CheckHashDialog'
import { ManagerAttributionDialog } from './components/dialogs/ManagerAttributionDialog'
import { SalaryMonthGapDialog } from './components/dialogs/SalaryMonthGapDialog'
import { RestoreTransactionDialog } from './components/dialogs/RestoreTransactionDialog'
import { AdminEditTransactionDialog } from './components/dialogs/AdminEditTransactionDialog'
import { AttachReceiptSheet } from './components/dialogs/AttachReceiptSheet'
import type { EditKind } from './edit-request'
import { openEdit, useEditRequest, type EditWrite } from './edit-writes'
import { DropFinancePage } from './components/DropFinancePage'
import { ConfirmPayoutDialog } from '@/components/finance/ConfirmPayoutDialog'
import { CompanySharePayoutStrip } from './components/CompanySharePayoutStrip'
import { SalaryList } from './components/SalaryList'
import { SalaryTable } from './components/SalaryTable'
import { DraftsBadge } from './components/PinnedDrafts'
import { LostSendsDialog } from './components/LostSendsDialog'
import { getRowActions } from './row-actions'
import { useAllUsers } from './components/transaction-row/manager-attribution'
import { draftIdOfRow } from './draft-view'
import { useSheetRequest } from './create-drafts'
import { useDraftRows, useOpenSavedRow } from './use-draft-rows'
import { useDetailAddress } from './use-detail-address'
import { useListedDetail } from './use-listed-detail'
import { settleRowWrites } from './row-writes'

/** The header does not scroll, but keeps the room of the scrollbar that the list under it has. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
const LIST_GUTTER = 'overflow-hidden [scrollbar-gutter:stable]'
/** A button of the header takes a second line before it is wider than the page (large text). */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
const HEADER_BUTTON = 'h-auto max-w-full py-1 whitespace-normal'
/** Split (≥ 900 tablet): each pane scrolls on its own. On a phone the pull gesture does. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
const PANED_COLUMN = 'flex min-h-0 min-w-0 flex-1 flex-col'
/** By touch the padding above is inside, or the search field would stick under it. */
const SCROLL_COLUMN =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
  'min-h-0 min-w-0 flex-1 overflow-y-auto pb-[calc(24px+var(--corner-room,0px))] [scrollbar-gutter:stable]'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
const DESK_COLUMN = `${SCROLL_COLUMN} px-6 pt-4`

export const Route = createFileRoute('/_authenticated/finance/')({
  component: FinancePage,
  // Full width at ≥ 1440: the docked detail panel sits flush right (spec §3.3).
  staticData: { fullWidth: true },
  // URL schema §6.1 (finance-list spec): every invalid value is dropped, never thrown;
  // `?status=PENDING` deep links keep working.
  // The router puts the raw search under the checked one, so a dropped key has to be there, empty.
  validateSearch: (raw: Record<string, unknown>): FinanceSearch => ({
    ...Object.fromEntries(Object.keys(raw).map((key) => [key, undefined])),
    ...parseFinanceSearch(raw),
  }),
})

// ── Main page ──────────────────────────────────────────────────────────────────

/** The form of the row is open beside the list already. */
function focusDockedForm() {
  requestAnimationFrame(() =>
    // Stryker disable next-line OptionalChaining: the form that is open is mounted.
    document.querySelector<HTMLElement>('[data-docked][data-state=open]')?.focus(),
  )
}

/** SOL-M-7: focus the row, else the table's tab stop, else the toolbar search. */
function focusAfterDeskDetail(id?: string | null) {
  requestAnimationFrame(() => {
    const target =
      // Stryker disable next-line ConditionalExpression: opening the detail focuses its row, so that row is also the table's tab stop the next query finds
      (id && document.querySelector<HTMLElement>(`tr[data-tx-id="${CSS.escape(id)}"]`)) ||
      document.querySelector<HTMLElement>('tr[data-tx-id][tabindex="0"]') ||
      document.querySelector<HTMLElement>('[data-testid="finance-search-field"] input')
    // Stryker disable next-line OptionalChaining: the toolbar search is always mounted, so a target is always found
    target?.focus()
  })
}

function focusAfterDroppedDetail() {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body || !document.activeElement) focusAfterDeskDetail()
  })
}

function FinancePage() {
  const { t } = useLingui()
  // Manager-role plan PR 7a (item 9): a MANAGER reads the list the API scopes to him
  // (`managerReadScope`), parties masked; he creates entries, `getRowActions` decides his row actions.
  const { denied } = useRoleGuard(['ADMIN', 'SENIOR', 'HR', 'DROP', 'JUNIOR', 'MANAGER'])
  const { user } = useAuth()
  // Filters live in the URL (§6.1). useSearch / useNavigate are hook-order-safe (called
  // before the early returns below). Every change writes with `replace`, so Back leaves the
  // screen instead of stepping through filter history.
  const urlSearch = Route.useSearch()
  const navigate = useNavigate()
  const onSearchChange = useCallback(
    (next: FinanceSearch) => {
      void navigate({ to: '/finance', search: next, replace: true })
    },
    // Stryker disable next-line ArrayDeclaration: the router's navigate is stable, so a constant deps array keeps the same callback
    [navigate],
  )
  const role = user?.role ?? ''
  const userId = user?.id ?? ''
  // Parsed once more: the router hands back a dropped value from the raw address of the root route.
  const search = useMemo(
    () => roleEffectiveSearch(parseFinanceSearch(urlSearch), role),
    [urlSearch, role],
  )

  const isAdmin = role === 'ADMIN'
  const isSenior = role === 'SENIOR'
  const isJunior = role === 'JUNIOR'
  const isHr = role === 'HR'
  // Drop role - phase 2. DROP user reaches the normal finance table and
  // can register new income via «Новая транзакция» (which renders the
  // DROP_INCOME card from CreateTransactionDialog).
  const isDrop = role === 'DROP'

  const [showCreate, setShowCreate] = useState(false)
  const leaveForm = useRef<LeaveSheet>(null)
  const [salaryPartSource, setSalaryPartSource] = useState<TransactionDto | null>(null)
  const [validateTx, setValidateTx] = useState<TransactionDto | null>(null)
  /** The transaction whose edit form is open; one form at a time. */
  const [editing, setEditing] = useState<{ kind: EditKind; tx: TransactionDto } | null>(null)
  const leaveAdminEdit = useRef<LeaveSheet>(null)
  const leaveSeniorEdit = useRef<LeaveSheet>(null)
  const leaveReceipt = useRef<LeaveSheet>(null)
  const [deleteTx, setDeleteTx] = useState<TransactionDto | null>(null)
  // task-soft-delete-and-money-audit (AC3). ADMIN-only «показать
  // удалённые» toggle — default OFF, matching the server's default-hidden
  // list. Now URL state (`?deleted=1`, §6.1); ignored for non-ADMIN below.
  const showDeleted = search.deleted === '1'
  // task-soft-delete-and-money-audit (AC6). ADMIN-only restore dialog target.
  const [restoreTx, setRestoreTx] = useState<TransactionDto | null>(null)
  // Issue #1697. ADMIN-only «Перевірити хеш» window.
  const [checkHashOpen, setCheckHashOpen] = useState(false)
  // ADMIN-only: the salary month gap window and the row whose manager attribution is edited.
  const [salaryGapOpen, setSalaryGapOpen] = useState(false)
  const [attributionTx, setAttributionTx] = useState<TransactionDto | null>(null)
  const [paySalaryTx, setPaySalaryTx] = useState<TransactionDto | null>(null)
  // task-senior-settle-owner. SENIOR_PENDING_PAYOUT row whose «Выплатить» funding
  // dialog is open (ADMIN). null = closed.
  const [settleSeniorTx, setSettleSeniorTx] = useState<TransactionDto | null>(null)
  // PayoutDialog state — feat/finance-payout-flow (#7). SENIOR selects one or
  // more VALIDATED SENIOR_INCOME rows → POST /api/payout-requests creates a
  // single payout_request + PAYOUT row (PENDING_PAYMENT).
  const [payoutDialogOpen, setPayoutDialogOpen] = useState(false)
  // Holds the one row whose inline «Выплатить» pill SENIOR clicked (quick single-tx path).
  // Cleared on close. State, not an array built per render: SOL-R2-M-1.
  // Stryker disable next-line ArrayDeclaration: an id that no income has preselects nothing.
  const [payoutPreselect, setPayoutPreselect] = useState<string[]>([])

  // Payout detail dialog — opened from the inline «Оплатить» pill on the
  // «Выплата» (PAYOUT) row (PENDING_PAYMENT). null = closed.
  const [payoutDetailId, setPayoutDetailId] = useState<string | null>(null)
  // Drop role - phase 3 (spec §8.4). PAYOUT row whose manual confirmation
  // dialog is currently open. Visible to ADMIN and MANAGER (the row
  // button itself is hidden for other roles — see TransactionRow).
  const [confirmPayoutTx, setConfirmPayoutTx] = useState<TransactionDto | null>(null)

  const openPayoutDetail = useCallback((payoutRequestId: string) => {
    setPayoutDetailId(payoutRequestId)
  }, [])

  const openSalaryPart = useCallback((tx: TransactionDto) => {
    setSalaryPartSource(tx)
    setShowCreate(true)
  }, [])

  const closeCreate = useCallback(() => {
    setShowCreate(false)
    setSalaryPartSource(null)
  }, [])

  const closePayoutDetail = useCallback(() => {
    setPayoutDetailId(null)
  }, [])

  // feat/finance-payout-flow (#7): inline row «Выплатить» on a VALIDATED
  // SENIOR_INCOME opens PayoutDialog with that tx pre-selected.
  const openPayoutDialogForTx = useCallback((txId: string) => {
    setPayoutPreselect([txId])
    setPayoutDialogOpen(true)
  }, [])

  // task-senior-settle-owner. Pay the senior their drop-project share directly
  // from the SENIOR_PENDING_PAYOUT row (ADMIN only). The «Выплатить»
  // button now opens SettleSeniorPayoutDialog — the SAME payer picker as
  // the SALARY pay flow (an admin's personal funds + currency). The
  // dialog owns the settle mutation + the idempotent backend cascade; here we
  // just track which row's dialog is open.
  const onSettleSeniorPayout = useCallback((tx: TransactionDto) => {
    setSettleSeniorTx(tx)
  }, [])

  // Manager-role plan PR 7b: a MANAGER creates ADMIN_INCOME and SALARY (CreateTransactionDialog).
  const canCreate = isAdmin || isSenior || isDrop || role === 'MANAGER'
  // task-soft-delete-and-money-audit (AC2/AC3). Only ADMIN may
  // ever request `includeDeleted` — the server ignores it for every other
  // role regardless, but gating the toggle's very existence here means a
  // SENIOR/JUNIOR/HR/DROP never even sees the affordance.
  const canSeeDeleted = isAdmin
  const effectiveShowDeleted = canSeeDeleted && showDeleted

  // DROP has its own self-scoped API endpoints (drop-incomes / drop-payments)
  // rendered via DropFinancePage below. Disabling the privileged /transactions
  // query for DROP avoids an unnecessary request with a different data shape.
  const {
    data: transactions = [],
    isLoading: txLoading,
    isFetching: txFetching,
    isError: txError,
    refetch: refetchTx,
    dataUpdatedAt: txUpdatedAt,
  } = useQuery({
    queryKey: ['transactions', effectiveShowDeleted ? 'with-deleted' : 'active'],
    queryFn: () =>
      financeApi.getTransactions(effectiveShowDeleted ? { includeDeleted: 'true' } : undefined),
    enabled: !isDrop,
  })
  // §9.2 «Marker ends»: a refetch that returns a row in another state ends its unknown marker.
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression: with no fetch yet (0) no marker set at a positive time can end, so settling is a no-op
    if (txUpdatedAt) settleRowWrites(transactions, txUpdatedAt)
  }, [transactions, txUpdatedAt])
  // CR-FIN-M-1: the detail keeps an id and reads the current row, so docked / split actions refresh it.
  // SOL2-M-2: a row that left the list (deleted from the panel) closes it with the same fallback,
  // only when the unmount dropped focus to <body>.
  // A list that failed to load says nothing about the row: the detail an address asks for waits.
  const [detailTx, setDetailTx, detailId, { isMissing, forgetMissing }] = useListedDetail(
    transactions,
    // A first read that waits for the connection says nothing about the row either.
    txError || (!isDrop && !txUpdatedAt),
    focusAfterDroppedDetail,
    urlSearch.tx ?? null,
    txFetching,
  )
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression: with no detail open there is no failure to forget.
    if (detailId) forgetRowFailures([detailId])
  }, [detailId])
  // The menu of a salary asks this list whether its receiver is a JUNIOR: read ahead of the first menu.
  useAllUsers(
    transactions.some((tx) => tx.type === 'SALARY' && getRowActions(tx, role, userId).attribution),
  )
  const { rows: listedRows, onOpen: openRow } = useDraftRows(transactions, search, setDetailTx)
  const docked = useMediaQuery(DOCK_QUERY)
  const isCreateWanted = useSheetRequest() !== null || showCreate
  const isBesideForm = docked && (isCreateWanted || editing !== null)
  // Beside the open form the list stays in use: what a row opens takes the place of the form.
  const instead =
    <T,>(run: (arg: T) => void) =>
    (arg: T) => {
      // Stryker disable next-line ConditionalExpression: a form that is not open lets everything through at once.
      if (!isBesideForm) return run(arg)
      if (!editing) {
        // Stryker disable next-line OptionalChaining: the dialog is mounted wherever the form can open.
        leaveForm.current?.(() => run(arg))
        return
      }
      const leaves = { admin: leaveAdminEdit, senior: leaveSeniorEdit, receipt: leaveReceipt }
      // Stryker disable next-line OptionalChaining: the form of `editing` is mounted.
      leaves[editing.kind].current?.(() => {
        setEditing(null)
        run(arg)
      })
    }
  const openEditOf = (kind: EditKind) => {
    const openInstead = instead((tx: TransactionDto) => setEditing({ kind, tx }))
    return (tx: TransactionDto) =>
      editing?.kind === kind && editing.tx.id === tx.id ? focusDockedForm() : openInstead(tx)
  }
  const closeEdit = () => setEditing(null)
  const editOf = (kind: EditKind) => (editing?.kind === kind ? editing.tx : null)
  // «Відкрити» of the pill: the form of the edit it stands for, on the row that edit started from.
  const requestedEdit = useEditRequest()
  const openRequestedEdit = useEffectEvent((write: EditWrite) => openEditOf(write.kind)(write.tx))
  useEffect(() => {
    if (!requestedEdit) return
    openEdit(null)
    openRequestedEdit(requestedEdit)
  }, [requestedEdit])
  const openNewForm = instead(() => setShowCreate(true))
  const openListed = (tx: TransactionDto) => {
    openRow(tx)
    if (isBesideForm && draftIdOfRow(tx.id) === null) focusAfterDeskDetail(tx.id)
  }
  useOpenSavedRow(
    transactions,
    txFetching,
    instead(setDetailTx),
    canSeeDeleted && !showDeleted
      ? () => onSearchChange(patchSearch(search, { deleted: '1' }))
      : undefined,
  )

  const {
    data: rates,
    isError: isRatesError,
    refetch: refetchRates,
  } = useQuery<ExchangeRates>({
    queryKey: ['exchange-rate', 'today'],
    queryFn: () => api.get<ExchangeRates>('/finance/exchange-rate').then((r) => r.data),
    staleTime: todayRateStaleTime,
  })

  // Payout-requests query is not needed here — the SENIOR initiates a payout
  // by clicking «Выплатить» on a VALIDATED row, which opens PayoutDialog.
  // PAYOUT rows (after creation) are surfaced in the main transactions table.

  // AC2 / AC3: validatable pending-транзакции — SENIOR_INCOME и DROP_INCOME со
  // статусом PENDING. Это те же строки, что считает дашборд «ожидают валидации».
  // Используются для очереди в ValidateDialog.
  // useMemo: filters run once when transactions change, not on every render.
  const validateQueue = useMemo(() => transactions.filter(isValidateQueueRow), [transactions])

  // VALIDATED SENIOR_INCOME rows available for batching into a new payout.
  // Used by PayoutDialog to populate the multi-select list.
  const validatedSeniorIncomes = useMemo(
    () =>
      transactions.filter(
        (t) => t.type === 'SENIOR_INCOME' && t.status === 'VALIDATED' && !t.payoutRequestId,
      ),
    [transactions],
  )

  // Rules of Hooks: every hook above must run on every render regardless of
  // `denied`, so the guard-return moved here — after the last hook call —
  // instead of sitting between `useAuth`/`useSearch` and the ~24 hooks below
  // it (useState/useQuery/useMemo/useMutation). `denied` flips false→true
  // mid-mount once `useAuth`'s `isLoading` resolves to a disallowed role; a
  // guard sitting in the middle of the hook list made that transition change
  // the hook count between renders — "Rendered fewer hooks than expected."
  // useRoleGuard's own effect below still redirects; this route is also
  // gated at the layout level (see use-role-guard.ts), so this is
  // defense-in-depth, not the only line standing between a denied viewer and
  // this page.
  const { pending: pendingTransactions, showSkeleton } = useRoutePending(txLoading)
  // One layout mounted at a time (§3): phone and tablet get the list, desktop keeps the table.
  const device = useDeviceClass()
  const touchList = device !== 'desktop'
  const isPhone = device === 'mobile'
  // Shell v2 §3: from 900 px the tablet shows the detail beside the list (ADMIN / SENIOR only).
  const wide = useMediaQuery(PANE_QUERY)
  const split = device === 'tablet' && wide
  const isPaned = split || isPhone
  // HR and JUNIOR keep one pane at every width of a tablet (§3.2).
  const isDetailPage = touchList && (!split || isHr || isJunior)
  useDetailAddress({
    id: detailId,
    // Stryker disable next-line ConditionalExpression: a detail whose id is null is no detail.
    open: (id) => setDetailTx(id === null ? null : { id }),
    search: urlSearch,
    isPage: isDetailPage,
  })
  // A page that begins inside a detail has no place in the list: the row of that detail gives it one.
  const [firstId] = useState(urlSearch.tx ?? null)
  const isPlaced = useRef(false)
  useEffect(() => {
    if (detailId !== firstId) isPlaced.current = true
    if (isPlaced.current || !isDetailPage || !detailTx) return
    const row = document.querySelector(`li[data-tx-id="${CSS.escape(detailTx.id)}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    isPlaced.current = true
  }, [detailId, detailTx, firstId, isDetailPage, pendingTransactions])
  const isDetailPending = isDetailPage && detailId !== null && txFetching
  const missingNotice = isMissing ? <MissingDetailNotice onDismiss={forgetMissing} /> : null
  // §3.3 / OP-20: the desktop panel docks (non-modal) from 1440, else it is a modal overlay.
  // One panel at a time: the form stands in the place of the detail.
  const deskDetail = !touchList && !isBesideForm ? detailTx : null
  // Closing returns focus to the row, docked or overlay (§3.3). SOL-M-7: when that row left
  // the results, the table's tab stop takes focus, else the toolbar search.
  const closeDeskDetail = () => {
    // Stryker disable next-line OptionalChaining: closeDeskDetail is reachable only while the desk detail is open
    const id = detailTx?.id
    setDetailTx(null)
    focusAfterDeskDetail(id)
  }

  // Wraps every detail action so it first closes the detail (one modal at a time).
  const closeDetailThen = (handlers: RowActionHandlers): RowActionHandlers =>
    Object.fromEntries(
      Object.entries(handlers).map(([key, run]) => [
        key,
        (arg: never) => {
          setDetailTx(null)
          ;(run as (a: never) => void)(arg)
        },
      ]),
    ) as RowActionHandlers

  if (denied) return null

  // Drop role - phase 2. DROP gets their own dedicated finance cabinet that
  // shows only their own incomes/payments via self-scoped API endpoints.
  // Must return BEFORE loading transactions — DROP doesn't use the shared
  // transactions query (different data shape + API path).
  if (isDrop)
    return (
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">
          <DropFinancePage search={search} onSearchChange={onSearchChange} />
        </div>
      </div>
    )

  // HR / JUNIOR on phone and tablet: one salary card, one pane at every tablet width (§3.2, §5).
  if ((isHr || isJunior) && touchList) {
    return (
      <div className="flex h-full flex-col" data-corner-start data-testid="finance-page">
        {missingNotice}
        <div className="min-h-0 flex-1 overflow-y-auto pt-4">
          <SalaryList
            rows={transactions.filter((t) => t.type === 'SALARY' && t.receiverId === userId)}
            loading={pendingTransactions}
            error={txError}
            onRetry={() => void refetchTx()}
            updatedAt={txUpdatedAt}
            onDetail={setDetailTx}
            showProject={isJunior}
          />
        </div>
        <TransactionDetailDialog
          tx={detailTx}
          isPending={isDetailPending}
          onClose={() => setDetailTx(null)}
        />
      </div>
    )
  }

  // HR and JUNIOR: their own salaries
  if (isHr || isJunior) {
    return (
      <div className="flex flex-col h-full" data-corner-start data-testid="finance-page">
        {missingNotice}
        <div
          className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6"
          style={{ scrollbarGutter: 'stable' }}
        >
          <SalaryTable
            rows={transactions.filter((t) => t.type === 'SALARY' && t.receiverId === userId)}
            loading={pendingTransactions}
            isSkeletonShown={showSkeleton}
            error={txError}
            onRetry={() => void refetchTx()}
            updatedAt={txUpdatedAt}
            onDetail={setDetailTx}
            showProject={isJunior}
            showHash={isJunior}
          />
          <TransactionDetailDialog tx={detailTx} onClose={() => setDetailTx(null)} />
        </div>
      </div>
    )
  }

  // The §1.2 row actions, reached from the detail on phone / tablet (gates live in getRowActions).
  const rowActionHandlers: RowActionHandlers = {
    onValidate: setValidateTx,
    onEdit: openEditOf('senior'),
    onAdminEdit: openEditOf('admin'),
    onDelete: setDeleteTx,
    onPaySalary: setPaySalaryTx,
    onAddSalaryPart: instead(openSalaryPart),
    onSettleSeniorPayout,
    onOpenPayoutDetail: openPayoutDetail,
    onConfirmPayout: setConfirmPayoutTx,
    onAttachReceipt: openEditOf('receipt'),
    ...(isSenior ? { onInitiatePayout: openPayoutDialogForTx } : {}),
    ...(isAdmin ? { onRestore: setRestoreTx, onEditManagerAttribution: setAttributionTx } : {}),
  }

  // task-company-share-cta. SENIOR only — task boundary excludes ADMIN here since /finance's
  // `transactions` query is UNSCOPED for them (would otherwise show every senior's share).
  const seniorStrip = isSenior ? (
    <CompanySharePayoutStrip
      transactions={transactions}
      // Grey for as long as the rows under it are.
      isLoading={touchList ? pendingTransactions : showSkeleton}
      currentUserId={userId}
      onOpen={() => {
        // Stryker disable next-line ArrayDeclaration: an id that no income has preselects nothing.
        setPayoutPreselect([])
        setPayoutDialogOpen(true)
      }}
    />
  ) : null

  const ratesState = {
    ratesFailed: isRatesError && !rates,
    onRetryRates: () => void refetchRates(),
  }
  const list = (
    <TransactionList
      transactions={listedRows}
      loading={pendingTransactions}
      error={txError}
      onRetry={() => void refetchTx()}
      role={role}
      rates={rates}
      currentUserId={userId}
      // Stryker disable next-line OptionalChaining: the list renders only for a signed-in viewer
      currentUserName={user?.displayName}
      search={search}
      onSearchChange={onSearchChange}
      onDetail={openRow}
      selectedId={split ? (detailTx?.id ?? null) : null}
      firstId={firstId}
      actionHandlers={rowActionHandlers}
      hasRowMenus={device === 'tablet' && !split}
      updatedAt={txUpdatedAt}
      {...ratesState}
    />
  )

  // Stryker disable next-line ConditionalExpression,StringLiteral: layout only; happy-dom computes no layout.
  const headerButton = cn(HEADER_BUTTON, touchList ? 'min-h-11 min-w-11' : 'min-h-9')
  const createButton = canCreate && (
    <Button
      onClick={openNewForm}
      data-testid="finance-create-transaction-button"
      className={cn(
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
        'relative',
        isPhone
          ? // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
            'h-12 w-full gap-2 text-base font-semibold [@media(max-height:599px)]:h-11'
          : headerButton,
      )}
      aria-keyshortcuts={touchList ? undefined : 'C'}
    >
      <Plus className="h-4 w-4 sm:mr-1" />
      <span>{t`Нова транзакція`}</span>
      {/* §3.3 / §6.3: the `C` key hint, desktop only (the shortcut lives on the table). */}
      <kbd
        aria-hidden="true"
        className="ml-2 hidden rounded border border-primary-foreground/30 px-1 font-mono text-[11px] leading-4 opacity-80 lg:inline"
      >
        C
      </kbd>
      <DraftsBadge />
    </Button>
  )

  return (
    <div
      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
      className={cn('flex flex-col h-full', DOCK_ROOM)}
      data-corner-start
      data-testid="finance-page"
    >
      {/* On the phone only the tools of the ADMIN are left here. */}
      {(!isPhone || isAdmin) && (
        // The same gutter as the search and the cards under it, the room of their scrollbar included.
        <StickyPageHeader
          // Stryker disable next-line ConditionalExpression,LogicalOperator,BooleanLiteral,StringLiteral: layout only; happy-dom computes no layout.
          className={cn(touchList && 'px-4', !isPaned && LIST_GUTTER)}
        >
          {/* Header */}
          <div
            className={cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
              'flex items-start justify-between',
              // The column of the list under it, without its gutters.
              // Stryker disable next-line ConditionalExpression,LogicalOperator,BooleanLiteral,StringLiteral: layout only; happy-dom computes no layout.
              touchList && !isPaned && 'max-w-[calc(560px-2rem)]',
            )}
          >
            <div />
            {/* Icon-only below `sm`, and `flex-wrap` as the safety net (foundation.md §10). The senior pays
              from the strip above the list: one payout call to action (R3-18). */}
            <div className="flex flex-wrap justify-end gap-2">
              {isAdmin && (
                <Button
                  variant="outline"
                  onClick={() => setSalaryGapOpen(true)}
                  className={headerButton}
                  data-testid="finance-salary-gap-button"
                  aria-label={t`Пропущені зарплати`}
                >
                  <CalendarX2 className="h-4 w-4 sm:mr-1" />
                  <span className="hidden sm:inline">{t`Пропущені зарплати`}</span>
                </Button>
              )}
              {isAdmin && (
                <Button
                  variant="outline"
                  onClick={() => setCheckHashOpen(true)}
                  className={headerButton}
                  data-testid="finance-check-hash-button"
                  aria-label={t`Перевірити хеш`}
                >
                  {/* A narrow tablet has no room for three labels in one row. */}
                  <Hash className="h-4 w-4 min-[900px]:mr-1" />
                  <span className="hidden min-[900px]:inline">{t`Перевірити хеш`}</span>
                </Button>
              )}
              {!isPhone && createButton}
            </div>
          </div>
        </StickyPageHeader>
      )}
      {missingNotice}

      {/* Desktop ≥ 1440: the docked panel sits beside the page column and narrows it (§3.3). */}
      <div
        className="flex min-h-0 flex-1"
        onKeyDown={(e) => {
          // Docked: focus stays in the table, so `Esc` on a row closes the panel too.
          const target = e.target as HTMLElement
          if (e.key !== 'Escape' || !deskDetail || !docked) return
          if (!e.currentTarget.contains(target) || !target.matches('tr[data-tx-id]')) return
          e.preventDefault()
          closeDeskDetail()
        }}
      >
        <div className={isPaned ? PANED_COLUMN : touchList ? SCROLL_COLUMN : DESK_COLUMN}>
          <div
            className={
              split
                ? // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
                  'flex min-h-0 flex-1'
                : isPhone
                  ? // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
                    'min-h-0 flex-1'
                  : touchList
                    ? // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
                      'space-y-3 pt-4'
                    : // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
                      'space-y-6'
            }
          >
            {/* task-senior-settle-in-tx-row. The two senior-settlement cards
          («Ожидают зачисления» + «Долги компании перед синьорами») were
          removed — they carried no info beyond what the transactions table
          already shows. The senior IOU is now paid straight from its
          SENIOR_PENDING_PAYOUT row in the table
          (ADMIN only), mirroring the salary pay flow. */}

            {/* task-company-share-cta: first element, right above the list (spec §4.2). */}
            {isPaned || !seniorStrip ? null : touchList ? (
              // Same 560 column and 16 px gutter as the list below it (§3.2 «SENIOR strip at 768»).
              <div className="px-4 sm:max-w-[560px]">{seniorStrip}</div>
            ) : (
              seniorStrip
            )}

            {/* Transactions: phone / tablet list (§3.1, §3.2), desktop table (§3.3). */}
            {split ? (
              <TwoPane
                list={
                  <div className="flex flex-col gap-3 pt-4 pb-[var(--corner-room,0px)]">
                    {seniorStrip ? <div className="px-4">{seniorStrip}</div> : null}
                    {list}
                  </div>
                }
                detail={
                  detailTx ? (
                    <TransactionDetailPane
                      key={detailTx.id}
                      tx={detailTx}
                      actions={rowActionHandlers}
                    />
                  ) : null
                }
                emptyDetail={
                  <div className="flex flex-col gap-1 px-6 py-10">
                    <p className="text-base font-medium">{t`Виберіть транзакцію`}</p>
                    <p className="text-sm text-muted-foreground">
                      {t`Тут з’являться її деталі та дії.`}
                    </p>
                  </div>
                }
              />
            ) : isPhone ? (
              // §6.2: the pull is a phone gesture. A failed refetch must reject, or the line would
              // say «Оновлено щойно» over old rows.
              <PullToRefresh
                onRefresh={() => Promise.all([refetchTx({ throwOnError: true }), refetchRates()])}
              >
                <div
                  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                  className="space-y-3 pt-4 pb-[calc(24px+var(--corner-room,0px))]"
                >
                  {seniorStrip ? <div className="px-4">{seniorStrip}</div> : null}
                  {list}
                </div>
              </PullToRefresh>
            ) : touchList ? (
              list
            ) : (
              <Card>
                <CardContent className="p-0">
                  {(!pendingTransactions || showSkeleton) && (
                    <TransactionsTable
                      transactions={listedRows}
                      loading={pendingTransactions}
                      error={txError}
                      updatedAt={txUpdatedAt}
                      {...ratesState}
                      onRetry={() => void refetchTx()}
                      role={role}
                      canCreate={canCreate}
                      rates={rates}
                      currentUserId={userId}
                      search={search}
                      onSearchChange={onSearchChange}
                      onValidate={setValidateTx}
                      onEdit={openEditOf('senior')}
                      onAdminEdit={openEditOf('admin')}
                      onDelete={setDeleteTx}
                      onPaySalary={setPaySalaryTx}
                      onAddSalaryPart={instead(openSalaryPart)}
                      onSettleSeniorPayout={onSettleSeniorPayout}
                      onOpenPayoutDetail={openPayoutDetail}
                      {...(isSenior ? { onInitiatePayout: openPayoutDialogForTx } : {})}
                      onConfirmPayout={setConfirmPayoutTx}
                      onAttachReceipt={openEditOf('receipt')}
                      onDetail={instead(openListed)}
                      {...(canCreate ? { onCreate: () => openNewForm(undefined) } : {})}
                      selectedId={deskDetail?.id ?? null}
                      foldDeleted={isBesideForm || (docked && !!deskDetail)}
                      // Docked panel: ↑ / ↓ retarget it to the focused row (§3.3).
                      onMove={(tx) => {
                        if (docked && deskDetail && draftIdOfRow(tx.id) === null) setDetailTx(tx)
                      }}
                      {...(isAdmin
                        ? { onRestore: setRestoreTx, onEditManagerAttribution: setAttributionTx }
                        : {})}
                      {...(canSeeDeleted
                        ? {
                            showDeleted,
                            onToggleShowDeleted: () =>
                              onSearchChange(
                                patchSearch(search, { deleted: showDeleted ? undefined : '1' }),
                              ),
                          }
                        : {})}
                    />
                  )}
                </CardContent>
              </Card>
            )}

            {/* Dialogs */}
            <CreateTransactionDialog
              open={showCreate}
              onClose={closeCreate}
              leaveRef={leaveForm}
              {...(salaryPartSource?.receiverId && salaryPartSource.salaryMonth
                ? {
                    salaryPrefill: {
                      receiverId: salaryPartSource.receiverId,
                      salaryMonth: salaryPartSource.salaryMonth,
                      currency: resolveSalaryPrefillCurrency(salaryPartSource),
                    },
                  }
                : {})}
            />
            {canCreate && <LostSendsDialog key={userId} userId={userId} />}
            <ValidateDialog
              tx={validateTx}
              queue={validateQueue}
              onClose={() => setValidateTx(null)}
              onAdvance={(nextTx) => setValidateTx(nextTx)}
            />
            <EditSeniorIncomeDialog
              tx={editOf('senior')}
              onClose={closeEdit}
              leaveRef={leaveSeniorEdit}
            />
            <AdminEditTransactionDialog
              tx={editOf('admin')}
              onClose={closeEdit}
              leaveRef={leaveAdminEdit}
            />
            <PaySalaryDialog tx={paySalaryTx} onClose={() => setPaySalaryTx(null)} />
            {/* task-senior-settle-owner: senior IOU pay dialog (salary-style funding). */}
            <SettleSeniorPayoutDialog tx={settleSeniorTx} onClose={() => setSettleSeniorTx(null)} />
            {/* feat/finance-payout-flow (#7): batch-payout re-activated, now
          via CompanySharePayoutModal (task-company-share-cta). SENIOR
          selects one or more VALIDATED SENIOR_INCOME rows → single payout. */}
            <CompanySharePayoutModal
              open={payoutDialogOpen}
              onClose={() => {
                setPayoutDialogOpen(false)
                // Stryker disable next-line ArrayDeclaration: an id that no income has preselects nothing.
                setPayoutPreselect([])
              }}
              validatedTxs={validatedSeniorIncomes}
              preselectedTxIds={payoutPreselect}
            />
            <PayoutDetailDialog
              open={!!payoutDetailId}
              onClose={closePayoutDetail}
              payoutId={payoutDetailId}
            />
            <ConfirmPayoutDialog tx={confirmPayoutTx} onClose={() => setConfirmPayoutTx(null)} />
            <TransactionDetailDialog
              tx={touchList && !split ? detailTx : null}
              isPending={isDetailPending}
              onClose={() => setDetailTx(null)}
              // §3.4: on phone and tablet the row's actions live in its detail. Opening an action
              // closes the detail so the two modals never stack.
              actions={closeDetailThen(rowActionHandlers)}
            />
            {/* task-receipts-frontend: attach / replace from a row or its detail. */}
            <AttachReceiptSheet
              tx={editOf('receipt')}
              onClose={closeEdit}
              leaveRef={leaveReceipt}
            />

            {/* Delete confirmation — soft delete with a mandatory reason. */}
            <DeleteTransactionDialog tx={deleteTx} onClose={() => setDeleteTx(null)} />

            {/* Restore — ADMIN-only; reason mandatory. */}
            <RestoreTransactionDialog tx={restoreTx} onClose={() => setRestoreTx(null)} />

            {/* ADMIN-only: find what holds a tx hash and release it. */}
            {isAdmin && (
              <CheckHashDialog open={checkHashOpen} onClose={() => setCheckHashOpen(false)} />
            )}
            {isAdmin && salaryGapOpen && (
              <SalaryMonthGapDialog onClose={() => setSalaryGapOpen(false)} />
            )}
            {isAdmin && (
              <ManagerAttributionDialog tx={attributionTx} onClose={() => setAttributionTx(null)} />
            )}
          </div>
        </div>
        <DeskDetailPanel
          tx={deskDetail}
          docked={docked}
          onClose={closeDeskDetail}
          // Docked is not modal, so an action keeps it open; the overlay closes before its dialog.
          actions={docked ? rowActionHandlers : closeDetailThen(rowActionHandlers)}
        />
      </div>
      {/* D-8: on the phone it is docked above the tab bar, so no amount rests under it. */}
      {isPhone && createButton && (
        <div
          data-docked-action
          className="shrink-0 border-t border-border bg-background px-4 py-2 [@media(max-height:599px)]:py-1"
        >
          {createButton}
        </div>
      )}
    </div>
  )
}
