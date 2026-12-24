import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { StickyPageHeader } from '@/components/crm/StickyPageHeader'
import { useQuery } from '@tanstack/react-query'
import { Hash, Plus, Wallet } from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { formatMonthLabel } from '@crm/shared'
import { formatTxOrCreated } from './utils/tx-date'
import { useLocale } from '@/lib/i18n'
import { useAuth } from '@/context/auth'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { cn } from '@/lib/utils'
import { DOCK_ROOM } from '@/components/ui/responsive-sheet'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipProvider } from '@/components/ui/tooltip'

import { api } from '@/lib/axios'
import { financeApi } from './api'
import { fmtAmount, STATUS_COLORS, STATUS_LABEL_MESSAGES, type ExchangeRates } from './constants'
import { TransactionsTable } from './components/TransactionsTable'
import { DeskDetailPanel, DOCK_QUERY } from './components/DeskDetailPanel'
import { TransactionList } from './components/TransactionList'
import { RowActionButtons, type RowActionHandlers } from './components/RowActionButtons'
import { useDeviceClass } from '@/hooks/use-device-class'
import { PANE_QUERY, useMediaQuery } from '@/hooks/use-media-query'
import { TwoPane } from '@/components/ui/two-pane'
import {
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
import { RestoreTransactionDialog } from './components/dialogs/RestoreTransactionDialog'
import { AdminEditTransactionDialog } from './components/dialogs/AdminEditTransactionDialog'
import { AttachReceiptSheet } from './components/dialogs/AttachReceiptSheet'
import type { EditKind } from './edit-request'
import { openEdit, useEditRequest, type EditWrite } from './edit-writes'
import { DropFinancePage } from './components/DropFinancePage'
import { ConfirmPayoutDialog } from '@/components/finance/ConfirmPayoutDialog'
import { CompanySharePayoutStrip } from './components/CompanySharePayoutStrip'
import { SalaryList } from './components/SalaryList'
import { DraftsBadge, useCreateLabel } from './components/PinnedDrafts'
import { LostSendsDialog } from './components/LostSendsDialog'
import { draftIdOfRow } from './draft-view'
import { useSheetRequest } from './create-drafts'
import { useDraftRows, useOpenSavedRow } from './use-draft-rows'
import { useListedDetail } from './use-listed-detail'
import { settleRowWrites } from './row-writes'

export const Route = createFileRoute('/_authenticated/finance/')({
  component: FinancePage,
  // Full width at ≥ 1440: the docked detail panel sits flush right (spec §3.3).
  staticData: { fullWidth: true },
  // URL schema §6.1 (finance-list spec): every invalid value is dropped, never thrown;
  // `?status=PENDING` deep links keep working.
  validateSearch: parseFinanceSearch,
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
  const { t, i18n } = useLingui()
  const locale = useLocale()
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
  const search = useMemo(() => roleEffectiveSearch(urlSearch, role), [urlSearch, role])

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
  const [detailTx, setDetailTx] = useListedDetail(transactions, txLoading, focusAfterDroppedDetail)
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
  useOpenSavedRow(transactions, txFetching, instead(setDetailTx))
  const createLabel = useCreateLabel(t`Нова транзакція`)

  const { data: rates } = useQuery<ExchangeRates>({
    queryKey: ['exchange-rate', 'today'],
    queryFn: () => api.get<ExchangeRates>('/finance/exchange-rate').then((r) => r.data),
    staleTime: 1000 * 60 * 60,
  })

  // Payout-requests query is not needed here — the SENIOR initiates a payout
  // by clicking «Выплатить» on a VALIDATED row, which opens PayoutDialog.
  // PAYOUT rows (after creation) are surfaced in the main transactions table.

  // AC2 / AC3: validatable pending-транзакции — SENIOR_INCOME и DROP_INCOME со
  // статусом PENDING. Это те же строки, что считает дашборд «ожидают валидации».
  // Используются для очереди в ValidateDialog.
  // useMemo: filters run once when transactions change, not on every render.
  const validateQueue = useMemo(
    () =>
      transactions.filter(
        (t) => (t.type === 'SENIOR_INCOME' || t.type === 'DROP_INCOME') && t.status === 'PENDING',
      ),
    [transactions],
  )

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
  // Shell v2 §3: from 900 px the tablet shows the detail beside the list (ADMIN / SENIOR only).
  const wide = useMediaQuery(PANE_QUERY)
  const split = device === 'tablet' && wide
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
  if (isDrop) return <DropFinancePage search={urlSearch} onSearchChange={onSearchChange} />

  // HR / JUNIOR on phone and tablet: one salary card, one pane at every tablet width (§3.2, §5).
  if ((isHr || isJunior) && touchList) {
    return (
      <div className="flex h-full flex-col" data-testid="finance-page">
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
        <TransactionDetailDialog tx={detailTx} onClose={() => setDetailTx(null)} />
      </div>
    )
  }

  // HR view
  if (isHr) {
    const mySalaries = transactions.filter((t) => t.type === 'SALARY' && t.receiverId === userId)
    return (
      <div className="flex flex-col h-full" data-testid="finance-page">
        <div
          className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6"
          style={{ scrollbarGutter: 'stable' }}
        >
          <div className="space-y-6">
            <Card>
              <CardContent className="p-0">
                {pendingTransactions && !showSkeleton ? null : pendingTransactions ? (
                  <div className="p-6 space-y-3">
                    {Array.from({ length: 3 }).map((_, i) => (
                      <Skeleton key={i} className="h-12 rounded-lg" />
                    ))}
                  </div>
                ) : mySalaries.length === 0 ? (
                  <div className="py-16 text-center text-sm text-muted-foreground">
                    <Trans>Виплат ще немає</Trans>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border text-xs text-muted-foreground">
                          <th className="py-3 px-4 text-left font-medium">{t`Сума`}</th>
                          <th className="py-3 px-4 text-left font-medium">{t`Місяць`}</th>
                          <th className="py-3 px-4 text-left font-medium">{t`Дата`}</th>
                          <th className="py-3 px-4 text-left font-medium">{t`Статус`}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {mySalaries.map((salaryTx) => (
                          <tr
                            key={salaryTx.id}
                            className="border-b border-border/50 hover:bg-muted/30 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            tabIndex={0}
                            aria-label={t`Відкрити транзакцію за ${salaryTx.salaryMonth ?? salaryTx.createdAt}`}
                            onClick={() => setDetailTx(salaryTx)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                setDetailTx(salaryTx)
                              }
                            }}
                          >
                            <td className="py-3 px-4 text-sm tabular-nums font-medium text-green-500">
                              {fmtAmount(salaryTx.amount, salaryTx.currency)}
                            </td>
                            <td className="py-3 px-4 text-sm text-muted-foreground">
                              {formatMonthLabel(salaryTx.salaryMonth, locale)}
                            </td>
                            <td className="py-3 px-4 text-xs text-muted-foreground">
                              {formatTxOrCreated(salaryTx.txDate, salaryTx.createdAt, locale)}
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={cn(
                                  'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
                                  STATUS_COLORS[salaryTx.status],
                                )}
                              >
                                {i18n._(STATUS_LABEL_MESSAGES[salaryTx.status])}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
            <TransactionDetailDialog tx={detailTx} onClose={() => setDetailTx(null)} />
          </div>
        </div>
      </div>
    )
  }

  // Junior view
  if (isJunior) {
    const mySalaries = transactions.filter((t) => t.type === 'SALARY' && t.receiverId === userId)
    return (
      <TooltipProvider>
        <div className="flex flex-col h-full" data-testid="finance-page">
          <div
            className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6"
            style={{ scrollbarGutter: 'stable' }}
          >
            <div className="space-y-6">
              <Card>
                <CardContent className="p-0">
                  {pendingTransactions && !showSkeleton ? null : pendingTransactions ? (
                    <div className="p-6 space-y-3">
                      {Array.from({ length: 3 }).map((_, i) => (
                        <Skeleton key={i} className="h-12 rounded-lg" />
                      ))}
                    </div>
                  ) : mySalaries.length === 0 ? (
                    <div className="py-16 text-center text-sm text-muted-foreground">
                      <Trans>Виплат ще немає</Trans>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead>
                          <tr className="border-b border-border text-xs text-muted-foreground">
                            <th className="py-3 px-4 text-left font-medium">{t`Сума`}</th>
                            <th className="py-3 px-4 text-left font-medium">{t`Проєкт`}</th>
                            <th className="py-3 px-4 text-left font-medium">{t`Місяць`}</th>
                            <th className="py-3 px-4 text-left font-medium">{t`Дата`}</th>
                            <th className="py-3 px-4 text-left font-medium">{t`Статус`}</th>
                            <th className="py-3 px-4 text-left font-medium">{t`Хеш транзакції`}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {mySalaries.map((salaryTx) => (
                            <tr
                              key={salaryTx.id}
                              className="border-b border-border/50 hover:bg-muted/30 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              tabIndex={0}
                              aria-label={t`Відкрити транзакцію за ${salaryTx.salaryMonth ?? salaryTx.createdAt}`}
                              onClick={() => setDetailTx(salaryTx)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  setDetailTx(salaryTx)
                                }
                              }}
                            >
                              <td className="py-3 px-4 text-sm tabular-nums font-medium text-green-500">
                                {fmtAmount(salaryTx.amount, salaryTx.currency)}
                              </td>
                              <td className="py-3 px-4 text-sm text-muted-foreground">
                                {salaryTx.projectName ?? t`Без проєкту`}
                              </td>
                              <td className="py-3 px-4 text-sm text-muted-foreground">
                                {formatMonthLabel(salaryTx.salaryMonth, locale)}
                              </td>
                              <td className="py-3 px-4 text-xs text-muted-foreground">
                                {formatTxOrCreated(salaryTx.txDate, salaryTx.createdAt, locale)}
                              </td>
                              <td className="py-3 px-4">
                                <span
                                  className={cn(
                                    'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
                                    STATUS_COLORS[salaryTx.status],
                                  )}
                                >
                                  {i18n._(STATUS_LABEL_MESSAGES[salaryTx.status])}
                                </span>
                              </td>
                              <td
                                className="py-3 px-4 text-xs font-mono text-muted-foreground"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {/* SOL-L-1: the hash in full, wrapping; no «…» cut. */}
                                {salaryTx.txHash ? (
                                  <span className="break-all">{salaryTx.txHash}</span>
                                ) : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>
              <TransactionDetailDialog tx={detailTx} onClose={() => setDetailTx(null)} />
            </div>
          </div>
        </div>
      </TooltipProvider>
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
    ...(isAdmin ? { onRestore: setRestoreTx } : {}),
  }
  const renderRowActions = (handlers: RowActionHandlers) => (row: TransactionDto) => (
    <RowActionButtons tx={row} role={role} currentUserId={userId} {...handlers} />
  )

  // task-company-share-cta. SENIOR only — task boundary excludes ADMIN here since /finance's
  // `transactions` query is UNSCOPED for them (would otherwise show every senior's share).
  const seniorStrip = isSenior ? (
    <CompanySharePayoutStrip
      transactions={transactions}
      isLoading={txLoading}
      currentUserId={userId}
      onOpen={() => {
        // Stryker disable next-line ArrayDeclaration: an id that no income has preselects nothing.
        setPayoutPreselect([])
        setPayoutDialogOpen(true)
      }}
    />
  ) : null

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
      actionHandlers={rowActionHandlers}
      updatedAt={txUpdatedAt}
    />
  )

  return (
    // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
    <div className={cn('flex flex-col h-full', DOCK_ROOM)} data-testid="finance-page">
      <StickyPageHeader>
        {/* Header */}
        <div className="flex items-start justify-between">
          <div />
          {/* FIX-UX-M-1 (fix-round, PR #730): with the payout badge active
              («Виплатити (N)»), two full-width buttons overflow the right
              edge at ≤363px — reachable but past the viewport, no scroll
              indicator. `flex-wrap` is the safety net; the primary fix is
              icon-only «Нова транзакція» below `sm` (foundation.md §10
              «Фільтри / тулбари» — mobile toolbar collapses, it does not
              scroll). The `Wallet` payout button keeps its digit-count label
              at every width — it is the rarer, count-bearing action, and
              icon-only there would hide the number the badge exists for. */}
          <div className="flex flex-wrap justify-end gap-2">
            {/* feat/finance-payout-flow (#7): SENIOR can batch multiple VALIDATED
              incomes into one payout via the header button. Badge shows count. */}
            {isSenior && validatedSeniorIncomes.length > 0 && (
              <Button
                variant="outline"
                onClick={() => {
                  // Stryker disable next-line ArrayDeclaration: an id that no income has preselects nothing.
                  setPayoutPreselect([])
                  setPayoutDialogOpen(true)
                }}
                data-testid="finance-initiate-payout-button"
                // §7 Targets: 44 px buttons on phone and tablet.
                className={touchList ? 'h-11' : undefined}
              >
                <Wallet className="h-4 w-4 mr-1" />
                {t`Виплатити (${validatedSeniorIncomes.length})`}
              </Button>
            )}
            {isAdmin && (
              <Button
                variant="outline"
                onClick={() => setCheckHashOpen(true)}
                className={touchList ? 'h-11 min-w-11' : undefined}
                data-testid="finance-check-hash-button"
                aria-label={t`Перевірити хеш`}
              >
                <Hash className="h-4 w-4 sm:mr-1" />
                <span className="hidden sm:inline">{t`Перевірити хеш`}</span>
              </Button>
            )}
            {canCreate && (
              <Button
                onClick={openNewForm}
                data-testid="finance-create-transaction-button"
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
                className={cn('relative', touchList && 'h-11 min-w-11')}
                aria-label={createLabel}
                aria-keyshortcuts={touchList ? undefined : 'C'}
              >
                <Plus className="h-4 w-4 sm:mr-1" />
                <span className="hidden sm:inline">{t`Нова транзакція`}</span>
                {/* §3.3 / §6.3: the `C` key hint, desktop only (the shortcut lives on the table). */}
                <kbd
                  aria-hidden="true"
                  className="ml-2 hidden rounded border border-primary-foreground/30 px-1 font-mono text-[11px] leading-4 opacity-80 lg:inline"
                >
                  C
                </kbd>
                <DraftsBadge />
              </Button>
            )}
          </div>
        </div>
      </StickyPageHeader>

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
        {/* Split (≥ 900 tablet): each pane scrolls on its own, so the page column does not. */}
        <div
          className={
            split
              ? // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                'flex min-h-0 min-w-0 flex-1 flex-col'
              : // Stryker disable next-line ConditionalExpression,LogicalOperator,BooleanLiteral,StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                cn('flex-1 min-h-0 min-w-0 overflow-y-auto pt-4 pb-6', !touchList && 'px-6')
          }
          // Stryker disable next-line ObjectLiteral,StringLiteral: scrollbar gutter is layout; jsdom computes no layout
          style={split ? undefined : { scrollbarGutter: 'stable' }}
        >
          <div
            className={
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              split ? 'flex min-h-0 flex-1' : touchList ? 'space-y-3' : 'space-y-6'
            }
          >
            {/* task-senior-settle-in-tx-row. The two senior-settlement cards
          («Ожидают зачисления» + «Долги компании перед синьорами») were
          removed — they carried no info beyond what the transactions table
          already shows. The senior IOU is now paid straight from its
          SENIOR_PENDING_PAYOUT row in the table via the «Виплатити» button
          (ADMIN only), mirroring the salary pay flow. */}

            {/* task-company-share-cta: first element, right above the list (spec §4.2). */}
            {split || !seniorStrip ? null : touchList ? (
              // Same 560 column and 16 px gutter as the list below it (§3.2 «SENIOR strip at 768»).
              <div className="px-4 sm:max-w-[560px]">{seniorStrip}</div>
            ) : (
              seniorStrip
            )}

            {/* Transactions: phone / tablet list (§3.1, §3.2), desktop table (§3.3). */}
            {split ? (
              <TwoPane
                list={
                  <div className="flex flex-col gap-3 pt-4">
                    {seniorStrip ? <div className="px-4">{seniorStrip}</div> : null}
                    {list}
                  </div>
                }
                detail={
                  detailTx ? (
                    <TransactionDetailPane
                      key={detailTx.id}
                      tx={detailTx}
                      actions={renderRowActions(rowActionHandlers)}
                      onAttachReceipt={openEditOf('receipt')}
                    />
                  ) : null
                }
                emptyDetail={
                  <div className="flex flex-col gap-1 px-6 py-10">
                    <p className="text-base font-medium">{t`Оберіть транзакцію`}</p>
                    <p className="text-sm text-muted-foreground">
                      {t`Тут з’являться її деталі та дії.`}
                    </p>
                  </div>
                }
              />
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
                      {...(isAdmin ? { onRestore: setRestoreTx } : {})}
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
              onClose={() => setDetailTx(null)}
              {...(touchList
                ? {
                    // §3.4: on phone and tablet the row's actions live in its detail. Opening an
                    // action closes the detail so the two modals never stack.
                    actions: renderRowActions(closeDetailThen(rowActionHandlers)),
                  }
                : {})}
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
          </div>
        </div>
        <DeskDetailPanel
          tx={deskDetail}
          docked={docked}
          onClose={closeDeskDetail}
          // Docked is not modal, so an action keeps it open; the overlay closes before its dialog.
          actions={renderRowActions(
            docked ? rowActionHandlers : closeDetailThen(rowActionHandlers),
          )}
          onAttachReceipt={(tx) => {
            if (!docked) setDetailTx(null)
            openEditOf('receipt')(tx)
          }}
        />
      </div>
    </div>
  )
}
