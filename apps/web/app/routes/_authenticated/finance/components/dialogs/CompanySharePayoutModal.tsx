import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { Trans, Plural, useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import type { TransactionDto } from '@crm/shared'
import { formatDate, kyivToday, transactionBusinessDay } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { getApiErrorMessage, translateApiError } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { FIELD, TEXT_BUTTON } from '@/components/finance/write-dialog-styles'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import { DatePickerField } from '@/components/ui/date-picker'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { financeApi } from '../../api'
import {
  ROW_WRITE_NETWORK_MODE,
  acknowledgeRowWrite,
  afterFailedWrite,
  isUnknownOutcome,
  readRowAgain,
  trackRowWrite,
  useRowWritesSnapshot,
  refreshRows,
} from '../../row-writes'
import { formatTxOrCreated } from '../../utils/tx-date'
import { fmtAmount, STATUS_COLORS, STATUS_LABEL_MESSAGES } from '../../constants'
import {
  buildPreviewRows,
  groupByProject,
  isBundledIncomeTransaction,
  payableByCurrency,
  sumByCurrency,
  sumMoney,
  sumPayable,
  type ProjectIncomeGroup,
} from '../../utils/company-share'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { UnknownNotice } from '../UnknownNotice'
import { useFormSession } from '../../hooks/useFormSession'
import { payoutName, usePayoutPaymentForm } from '../../hooks/usePayoutPaymentForm'
import { PayoutPaymentForm } from './PayoutPaymentForm'
import { SubmitErrorBanner } from './SubmitErrorBanner'

type Step = 'select' | 'pay'

const IMPERSONATION_EXPLANATION_ID = 'company-share-explain-impersonating'

// Backlog 338: the income's business day — the floor `PayoutRequestService`
// enforces (`txDate` day, or the KYIV day of `createdAt`). '' for an
// unparseable row, which never raises the minimum.
function transactionDateKey(tx: TransactionDto): string {
  return transactionBusinessDay(tx.txDate, tx.createdAt) ?? ''
}

/**
 * StepDot — tiny non-clickable progress indicator (design spec §5.3). Three
 * visual states; NOT a toggle — unlike `SegmentedToggle` this is sequential
 * progress, not a mutually-exclusive selector, so there is no "go back"
 * affordance from step 2 to step 1 (the payout already exists server-side).
 */
function StepDot({ state, label }: { state: 'upcoming' | 'active' | 'done'; label: string }) {
  return (
    <span
      data-testid={`company-share-step-${label}`}
      data-state={state}
      className={cn(
        'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold',
        state === 'active' && 'border-primary bg-primary text-primary-foreground',
        state === 'done' && 'border-emerald-500/30 bg-emerald-500/15 text-emerald-400',
        state === 'upcoming' && 'border-border text-muted-foreground',
      )}
    >
      {state === 'done' ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : label}
    </span>
  )
}

/**
 * ProjectRow — one project group in step 1. A separate component (not an
 * inline `.map()` closure) because the tri-state checkbox needs its own
 * `useRef`/`useEffect` for the native `.indeterminate` DOM property — calling
 * hooks inside an array-map callback would violate the Rules of Hooks.
 */
function ProjectRow({
  project,
  selected,
  onToggleProject,
  onToggleTx,
  disabled,
}: {
  project: ProjectIncomeGroup
  selected: Set<string>
  onToggleProject: (ids: string[]) => void
  onToggleTx: (id: string) => void
  disabled: boolean
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const projectRef = useRef<HTMLInputElement>(null)
  const incomeIds = project.incomes.map((income) => income.id)
  const selectedCount = incomeIds.filter((id) => selected.has(id)).length
  const allSelected = selectedCount === incomeIds.length
  const noneSelected = selectedCount === 0

  useEffect(() => {
    if (projectRef.current) projectRef.current.indeterminate = !allSelected && !noneSelected
  }, [allSelected, noneSelected])

  return (
    <div
      className="overflow-hidden rounded-lg border border-border"
      data-testid={`company-share-project-row-${project.projectId}`}
    >
      <label className="flex min-h-11 cursor-pointer items-center gap-3 p-3 hover:bg-muted/30">
        <input
          ref={projectRef}
          type="checkbox"
          checked={allSelected}
          onChange={() => onToggleProject(incomeIds)}
          disabled={disabled}
          className="h-4 w-4 shrink-0 accent-primary"
          aria-label={t`Вибрати всі доходи проєкту ${project.projectName}`}
          data-testid={`company-share-project-checkbox-${project.projectId}`}
        />
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
          {/* min-w-0 on the name itself, not just its flex
              parent — a flex item's default min-width is `auto` (its
              content's intrinsic width), so without this the name refuses
              to shrink below its full text width and pushes the amount
              off-screen (fidelity-review finding #1). */}
          <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
            {project.projectName}
          </span>
          <span
            className="flex shrink-0 flex-col items-end tabular-nums text-sm font-medium"
            data-testid={`company-share-project-totals-${project.projectId}`}
          >
            {[...sumByCurrency(project.incomes)].map(([currency, total]) => (
              <span key={currency}>{fmtAmount(total, currency)}</span>
            ))}
          </span>
        </span>
      </label>
      {project.incomes.map((tx) => (
        <label
          key={tx.id}
          className="flex min-h-11 cursor-pointer items-center gap-3 border-t border-border py-2.5 pl-10 pr-3 hover:bg-muted/20"
        >
          <input
            type="checkbox"
            checked={selected.has(tx.id)}
            onChange={() => onToggleTx(tx.id)}
            disabled={disabled}
            className="h-4 w-4 shrink-0 accent-primary"
            aria-label={t`Дохід від ${formatTxOrCreated(tx.txDate, tx.createdAt, locale)}`}
            data-testid={`company-share-income-checkbox-${tx.id}`}
          />
          <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <span
              className="min-w-0 text-xs text-muted-foreground"
              data-testid={`company-share-income-date-${tx.id}`}
            >
              <Trans>Дохід від {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}</Trans>
            </span>
            <span className="shrink-0 tabular-nums text-xs">
              {fmtAmount(tx.amount, tx.currency)}
            </span>
          </span>
        </label>
      ))}
    </div>
  )
}

/**
 * CompanySharePayoutModal — two-step payout modal (task-company-share-cta,
 * design spec §5-§7). Replaces `PayoutDialog.tsx`.
 *
 * Step 1 ("select"): projects grouped with their unpaid VALIDATED incomes,
 * tri-state project checkbox + per-income checkboxes, live total.
 * Step 2 ("pay"): the SAME mounted `<Dialog>`/`<CrmDialogContent>` switches
 * its inner content to `PayoutPaymentForm` for the just-created payout — this
 * (NOT a re-mount) is the mechanism behind "the modal does not close" after
 * submit (owner's explicit requirement, design spec §5/§7.1).
 *
 * Prop shape mirrors the old `PayoutDialog` 1:1 (`open` / `onClose` /
 * `validatedTxs` / `preselectedTxIds`) so every existing call site — the
 * finance page header button, the per-row «Виплатити» button, and
 * `InProgressPanel`'s toolbar/row buttons (SENIOR *and* DROP, see design spec
 * §9) — swaps in with a rename only.
 */
export function CompanySharePayoutModal({
  open,
  onClose,
  validatedTxs,
  preselectedTxIds,
}: {
  open: boolean
  onClose: () => void
  validatedTxs: TransactionDto[]
  /**
   * Pre-checked transaction ids. A NON-EMPTY list means a specific row asked
   * for itself only (row-level «Виплатити» — kept exactly as before). An
   * EMPTY/absent list means a generic multi-select entry point (banner,
   * header button, toolbar batch button) — those now default to "everything
   * selected" (design spec §6.6): the banner already promised "N projects,
   * amount X", so opening to an empty list would contradict its own claim.
   */
  preselectedTxIds?: string[]
}) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const { user } = useAuth()
  const locale = useLocale()
  // Backlog 216: POST /payout-requests answers 403 under "log in as".
  const impersonating = Boolean(user?.impersonating)

  const [step, setStep] = useState<Step>('select')
  const [selected, setSelected] = useState<Set<string>>(() => new Set(preselectedTxIds ?? []))
  const [payoutId, setPayoutId] = useState<string | null>(null)
  const [payoutDate, setPayoutDate] = useState(kyivToday)

  const step2Ref = useRef<HTMLDivElement>(null)

  // Sync selection whenever the modal (re-)opens. Same "select all" default
  // for every generic entry point; a non-empty preselect (single-row) wins.
  // SOL-R2-M-1: keyed on the ids, not the array, so a caller that builds the array per render
  // cannot throw the person from the payment step back to the selection.
  const preselectKey = preselectedTxIds?.join()
  useEffect(() => {
    if (open) {
      setStep('select')
      setPayoutId(null)
      setPayoutDate(kyivToday())
      setSelected(
        new Set(
          preselectedTxIds && preselectedTxIds.length > 0
            ? preselectedTxIds
            : validatedTxs.map((tx) => tx.id),
        ),
      )
    }
    // validatedTxs is intentionally excluded from deps: it's a fresh array
    // reference every parent render, and re-syncing on every such render
    // would blow away in-progress selection edits. Only re-sync on an actual
    // open/preselect transition — same pattern the old PayoutDialog used.
  }, [open, preselectKey])

  // A11y (design spec §5.4): move focus to step 2's content when we switch to
  // it — the "Створити заявку на виплату" button the user just clicked has logically
  // disappeared under new content.
  useEffect(() => {
    if (step === 'pay') step2Ref.current?.focus()
  }, [step])

  function handleClose() {
    onClose()
    setStep('select')
    setSelected(new Set())
    setPayoutId(null)
  }

  const paymentState = usePayoutPaymentForm(payoutId, step === 'pay', {
    onAutoClose: handleClose,
  })

  const createMutation = useOneAtATime(
    useMutation({
      // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
      networkMode: ROW_WRITE_NETWORK_MODE,
      // §9.2: one request over every selected income; they share its pending / unknown life.
      mutationFn: (sent: { txs: TransactionDto[]; txDate: string; isCurrent: () => boolean }) =>
        trackRowWrite(
          sent.txs,
          () =>
            financeApi.createPayoutRequest({
              // SOL5-M-3: send exactly the guarded rows; a selected id a refetch dropped is not sent.
              transactionIds: sent.txs.map((tx) => tx.id),
              txDate: sent.txDate,
            }),
          { form: { action: 'payoutRequest', rows: sent.txs, isCurrent: sent.isCurrent } },
        ),
      onError: (err, sent) => afterFailedWrite(err, qc, sent.isCurrent, handleClose),
      onSuccess: (payout, sent) => {
        // Seed the cache with the mutation response so step 2 renders
        // instantly (no skeleton flash) while staying independently
        // refetch-able (design spec §7.1).
        qc.setQueryData(['payout-request', payout.id], payout)
        refreshRows(qc)
        void qc.invalidateQueries({ queryKey: ['payout-requests'] })
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
        if (!sent.isCurrent()) {
          toast.success(t`Заявку на виплату створено`, { description: payoutName(payout) })
          return
        }
        toast.success(t`Заявку на виплату створено`)
        setPayoutId(payout.id)
        setStep('pay') // NOT onClose() — the modal stays open (owner's requirement).
      },
    }),
  )
  const startWrite = useFormSession(open, createMutation.reset)

  const projects = useMemo(() => groupByProject(validatedTxs), [validatedTxs])

  const selectedTxs = validatedTxs.filter((tx) => selected.has(tx.id))
  const minPayoutDate = selectedTxs.reduce((latest, tx) => {
    const date = transactionDateKey(tx)
    return [latest, date].sort()[1]!
  }, '')

  useEffect(() => {
    const clamped = [payoutDate, minPayoutDate].sort()[1]!
    setPayoutDate(clamped)
  }, [minPayoutDate, payoutDate])
  // selectedTxs is a derived array (new reference per render); depending on
  // `selected` + `validatedTxs` directly keeps this memo correct without an
  // extra dep-churn workaround.
  const previewRows = useMemo(() => buildPreviewRows(selectedTxs), [selected, validatedTxs])
  const selectedCurrencies = new Set(selectedTxs.map((tx) => tx.currency))
  const hasMixedCurrencies = selectedCurrencies.size > 1
  const batchCurrency =
    selectedCurrencies.size === 1 ? ([...selectedCurrencies][0] as string) : 'USDT'
  const payable = sumPayable(previewRows)
  const totalOwn = sumMoney(previewRows.map((r) => r.ownShare))
  const totalIncome = sumMoney(selectedTxs.map((tx) => tx.amount))

  const incomeByCurrency = sumByCurrency(selectedTxs)
  const perCurrencyBreakdown = [...payableByCurrency(previewRows)].map(([cur, total]) => ({
    cur,
    income: incomeByCurrency.get(cur)!,
    payable: total,
  }))

  /** The person changes what was refused: its reason goes. A list read again keeps it. */
  function forgetRefusal() {
    if (createMutation.isError) createMutation.reset()
  }

  function toggleTx(id: string) {
    forgetRefusal()
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleProject(incomeIds: string[]) {
    forgetRefusal()
    setSelected((prev) => {
      const next = new Set(prev)
      const allSelected = incomeIds.every((id) => next.has(id))
      for (const id of incomeIds) {
        if (allSelected) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  // SOL5-M-4: a request whose outcome is unknown holds its incomes; the dashboards that open this
  // modal show no row marker, so the hold is named here, with «Оновити» / «Зрозуміло» (A-3).
  const writes = useRowWritesSnapshot()
  const heldUnknown = selectedTxs.filter((tx) => writes.get(tx.id)?.phase === 'unknown')
  const createError =
    createMutation.error && !isUnknownOutcome(createMutation.error)
      ? getApiErrorMessage(createMutation.error)
      : null

  const { isSettled } = paymentState
  // `PayoutRequestDto.status` is its OWN 'PENDING' | 'PAID' enum — distinct
  // from `TransactionStatus`. The badge deliberately reuses the transaction
  // table's PENDING_PAYMENT/PAID visual language (design spec §7.2) so it
  // reads consistently with everything else the SENIOR already sees, not the
  // payout_request's internal status wording.
  const payoutStatusKey = isSettled ? 'PAID' : 'PENDING_PAYMENT'
  // Step-2 summary line (fidelity-review finding #2) — derived from the
  // CREATED payout's own `transactions` (server-authoritative), not the
  // local `selected` set, which is stale/cleared by the time step 2 renders.
  //
  // MUST filter to income rows (isBundledIncomeTransaction) BEFORE counting
  // either number — `payout.transactions` also carries the PAYOUT ledger row
  // itself (projectId NULL), which otherwise inflates projectsCount by
  // exactly 1 on EVERY payout (regression: fidelity-review re-audit,
  // confirmed against the DB on both a 3-project and a 1-project payout).
  // The same filter covers DROP payouts too — a type-specific filter here
  // would silently zero out incomesCount for DROP (this modal's other
  // caller, design spec §9).
  //
  // task-split-payouts-and-obligations (backlog 174): isIncomeTransaction
  // alone ALSO matched a settled COMPANY→recipient obligation recovered onto
  // this payout (settleByAdmin flips SENIOR_PENDING_PAYOUT → SENIOR_INCOME
  // in place) — money flowing the OPPOSITE direction, which silently
  // inflated this same summary line. isBundledIncomeTransaction adds the
  // `payoutRequestId === payout.id` check that excludes it (a recovered
  // obligation's own FK is reset to null on settle — task-settle-in-place).
  // NOT named `payoutId` — that identifier is already the step-1→2 id state
  // above (line ~180); shadowing it here would be a duplicate `const` in the
  // same scope (a build error), not merely confusing.
  //
  // Stryker disable next-line StringLiteral: the '' fallback is an
  // EQUIVALENT mutant — it is only ever consulted when `paymentState.payout`
  // itself is nullish, and in that exact case `payoutTxs` below is ALSO `[]`
  // regardless of `currentPayoutId`'s value (filtering an empty array is a
  // no-op for any id argument). No observable output can ever depend on
  // which fallback string is used here.
  const currentPayoutId = paymentState.payout?.id ?? ''
  const payoutTxs = paymentState.payout?.transactions ?? []
  const payoutIncomeTxs = payoutTxs.filter((tx) => isBundledIncomeTransaction(tx, currentPayoutId))
  const payoutSummary = {
    projectsCount: new Set(payoutIncomeTxs.map((tx) => tx.projectId)).size,
    incomesCount: payoutIncomeTxs.length,
  }
  const stepAriaLabel =
    step === 'pay'
      ? t`Крок 2 з 2: оплата створеної заявки`
      : t`Крок 1 з 2: вибір доходів до виплати`

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) handleClose()
      }}
    >
      <CrmDialogContent
        quietStart
        maxWidth="sm:max-w-lg"
        className="max-h-[min(90dvh,calc(var(--modal-height)-1rem))]"
        data-testid="company-share-payout-modal"
      >
        <CrmDialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {step === 'select' ? (
              <Trans>Оплата частки CheekyCheeseIT</Trans>
            ) : (
              <Trans>Заявка на виплату</Trans>
            )}
            {step === 'pay' && paymentState.payout && (
              // Both labels have their room, one is unseen: the title breaks the same way with either.
              <span className="grid justify-items-start *:col-start-1 *:row-start-1">
                {(['PENDING_PAYMENT', 'PAID'] as const).map((status) => (
                  <span
                    key={status}
                    className={cn(
                      // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                      'inline-flex items-center self-center rounded-full border px-2 py-0.5 text-[10px] font-medium',
                      STATUS_COLORS[status],
                      status !== payoutStatusKey && 'invisible',
                    )}
                    data-testid={`company-share-status-${status}`}
                  >
                    {i18n._(STATUS_LABEL_MESSAGES[status])}
                  </span>
                ))}
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {step === 'select' ? (
              <Trans>Виберіть проєкти та доходи, які увійдуть до заявки на виплату.</Trans>
            ) : isSettled ? (
              <Trans>Деталі виплати</Trans>
            ) : (
              <Trans>Переведіть суму на гаманець адміністратора та підтвердьте оплату.</Trans>
            )}
          </DialogDescription>
          {/* fidelity-review finding #2: at-a-glance payout-id/project/income
              summary line — matches modal-step2-fresh-1440.png. Derived from
              the created payout's own transactions, not from the (now stale)
              local `selected` set. */}
          {step === 'pay' && paymentState.payout && (
            <p
              className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground"
              data-testid="company-share-payout-summary"
            >
              <span>№{paymentState.payout.id.slice(0, 6)}</span>{' '}
              <span>
                <ProjectsAndIncomes
                  projects={payoutSummary.projectsCount}
                  incomes={payoutSummary.incomesCount}
                />
              </span>
            </p>
          )}
          <div className="mt-3 flex items-center gap-2" role="status" aria-label={stepAriaLabel}>
            <StepDot state={step === 'select' ? 'active' : 'done'} label="1" />
            <span className="text-xs font-medium">
              <Trans>Вибір</Trans>
            </span>
            <span
              className={cn('h-px w-8', step !== 'select' ? 'bg-emerald-500/30' : 'bg-border')}
            />
            <StepDot
              state={step === 'select' ? 'upcoming' : isSettled ? 'done' : 'active'}
              label="2"
            />
            <span className="text-xs font-medium">
              <Trans>Оплата</Trans>
            </span>
          </div>
          {/* Live region — announces the step change once, not on every
              re-render (design spec §5.4, second a11y mechanism). */}
          <div aria-live="polite" className="sr-only" data-testid="company-share-step-announcer">
            {step === 'pay'
              ? t`Крок 2 з 2. Заявку на виплату створено. Гроші ще не надіслано.`
              : ''}
          </div>
        </CrmDialogHeader>

        {step === 'select' ? (
          <>
            <CrmDialogBody className="pb-4">
              <div className="space-y-4">
                {validatedTxs.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">
                    <Trans>Немає підтверджених доходів</Trans>
                  </p>
                ) : (
                  // fidelity-review finding #1 (HIGH): a bare <fieldset> gets the
                  // browser default `min-width: min-content` (an ancient
                  // <fieldset>-specific quirk it does NOT inherit from a plain
                  // <div>), which ignores its flex/block parent's width and
                  // balloons to the widest unwrapped row — every project's
                  // amount gets pushed off-screen the moment ANY project name
                  // in the list is long, not just the long-named row's own.
                  <fieldset disabled={createMutation.isPending} className="min-w-0 space-y-2">
                    {projects.map((project) => (
                      <ProjectRow
                        key={project.projectId}
                        project={project}
                        selected={selected}
                        onToggleProject={toggleProject}
                        onToggleTx={toggleTx}
                        disabled={createMutation.isPending}
                      />
                    ))}
                  </fieldset>
                )}

                <div className="space-y-1.5">
                  <Label
                    htmlFor="company-share-payout-date"
                    className="text-xs text-muted-foreground"
                  >
                    <Trans>Дата виплати</Trans>
                  </Label>
                  <DatePickerField
                    id="company-share-payout-date"
                    value={payoutDate}
                    onChange={(day) => {
                      forgetRefusal()
                      setPayoutDate(day)
                    }}
                    {...(minPayoutDate ? { minDate: minPayoutDate } : {})}
                    {...(minPayoutDate
                      ? { 'aria-describedby': 'company-share-payout-date-helper' }
                      : {})}
                    className={FIELD}
                    data-testid="company-share-payout-date"
                  />
                  {minPayoutDate && (
                    <p
                      id="company-share-payout-date-helper"
                      className="text-[11px] text-muted-foreground"
                    >
                      <Trans>
                        Найраніша доступна дата:{' '}
                        {formatDate(`${minPayoutDate}T00:00:00.000Z`, locale)}.
                      </Trans>
                    </p>
                  )}
                </div>

                {selectedTxs.length > 0 &&
                  (hasMixedCurrencies ? (
                    <div
                      className="rounded-lg border border-border bg-muted/30 p-3 space-y-2 text-sm"
                      data-testid="company-share-selection-total"
                    >
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">
                          <Trans>Вибрано</Trans>
                        </span>
                        <span className="flex flex-wrap justify-end gap-x-3 font-medium">
                          <ProjectsAndIncomes
                            projects={new Set(selectedTxs.map((tx) => tx.projectId)).size}
                            incomes={selectedTxs.length}
                          />
                        </span>
                      </div>
                      <div className="h-px bg-border/60" />
                      <p className="text-xs text-muted-foreground">
                        <Trans>Розбивка за валютами:</Trans>
                      </p>
                      {perCurrencyBreakdown.map(({ cur, ...totals }) => (
                        <div key={cur} className="space-y-0.5 pl-2 border-l-2 border-border/60">
                          <div className="flex justify-between font-medium">
                            <span>{cur}</span>
                            <span className="tabular-nums">{fmtAmount(totals.income, cur)}</span>
                          </div>
                          <div className="flex justify-between text-xs text-primary">
                            <span>
                              <Trans>Разом до сплати</Trans>
                            </span>
                            <span className="tabular-nums">{fmtAmount(totals.payable, cur)}</span>
                          </div>
                        </div>
                      ))}
                      <p className="text-xs text-muted-foreground/70">
                        <Trans>
                          Підсумкова виплата буде в USDT за курсом НБУ на момент створення
                        </Trans>
                      </p>
                    </div>
                  ) : (
                    <div
                      className="rounded-lg border border-border bg-muted/30 p-3 space-y-1 text-sm"
                      data-testid="company-share-selection-total"
                    >
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">
                          <Trans>Вибрано</Trans>
                        </span>
                        <span className="flex flex-wrap justify-end gap-x-3 font-medium">
                          <ProjectsAndIncomes
                            projects={new Set(selectedTxs.map((tx) => tx.projectId)).size}
                            incomes={selectedTxs.length}
                          />
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">
                          <Trans>Загальна сума</Trans>
                        </span>
                        <span className="font-medium tabular-nums">
                          {fmtAmount(totalIncome, batchCurrency)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">
                          <Trans>Залишається вам</Trans>
                        </span>
                        <span className="font-medium tabular-nums">
                          {fmtAmount(totalOwn, batchCurrency)}
                        </span>
                      </div>
                      <div className="flex justify-between text-primary">
                        <span>
                          <Trans>Разом до сплати</Trans>
                        </span>
                        <span className="font-bold tabular-nums">
                          {fmtAmount(payable, batchCurrency)}
                        </span>
                      </div>
                    </div>
                  ))}

                {heldUnknown.length > 0 && (
                  <UnknownNotice
                    testId="company-share-unknown"
                    advice={t`Оновіть: статус покаже, чи зміну збережено. Не повторюйте дію, доки статус не оновиться.`}
                    onCheck={() => readRowAgain(qc)}
                    onAcknowledge={() => heldUnknown.forEach((tx) => acknowledgeRowWrite(tx.id))}
                  />
                )}
                {createError && <SubmitErrorBanner message={createError} />}
                {impersonating && (
                  <div
                    id={IMPERSONATION_EXPLANATION_ID}
                    role="alert"
                    data-testid="company-share-impersonating-banner"
                    className="rounded-md border border-amber-300/30 bg-amber-300/5 p-4 text-sm text-amber-300"
                  >
                    <AlertTriangle className="mr-2 inline h-4 w-4" aria-hidden="true" />
                    {translateApiError('PAYOUT_REQUEST_IMPERSONATION', undefined)}
                  </div>
                )}
              </div>
            </CrmDialogBody>

            {/* max-sm:min-h-11: footer buttons stack full-width on mobile
                (CrmDialogFooter default) and ARE the whole touch target here
                (unlike the banner, where a larger outer <button> already
                covers it) — 44px floor only below sm, desktop unaffected. */}
            <WriteDialogFooter>
              <Button variant="outline" onClick={handleClose} className="max-sm:min-h-11">
                <Trans>Скасувати</Trans>
              </Button>
              <WriteButton
                data-testid="company-share-create-payout"
                onClick={() =>
                  createMutation.mutate({
                    txs: selectedTxs,
                    txDate: payoutDate,
                    isCurrent: startWrite(),
                  })
                }
                isPending={createMutation.isPending}
                disabled={selectedTxs.length === 0 || impersonating}
                aria-describedby={impersonating ? IMPERSONATION_EXPLANATION_ID : undefined}
                className="max-sm:min-h-11"
              >
                <Trans>Створити заявку на виплату</Trans>
              </WriteButton>
            </WriteDialogFooter>
          </>
        ) : (
          <>
            <CrmDialogBody className="pb-4">
              {/* tabIndex=-1: programmatic focus target only (§5.4), not tab-reachable. */}
              <div
                ref={step2Ref}
                tabIndex={-1}
                className="space-y-4 outline-none"
                data-testid="company-share-step2-content"
              >
                <div
                  role="status"
                  className="flex gap-2.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5"
                  data-testid="company-share-created-notice"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
                  {/* Both texts have their room, one is unseen: the amount below does not move. */}
                  <div className="grid *:col-start-1 *:row-start-1">
                    <div
                      className={cn(isSettled && 'invisible')}
                      data-testid="company-share-notice-created"
                    >
                      <p className="text-xs font-medium text-emerald-400">
                        <Trans>Заявку створено</Trans>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        <Trans>
                          Гроші ще не надіслано. Перекажіть суму та вкажіть хеш транзакції нижче.
                        </Trans>
                      </p>
                    </div>
                    <div
                      className={cn(!isSettled && 'invisible')}
                      data-testid="company-share-notice-paid"
                    >
                      <p className="text-xs font-medium text-emerald-400">
                        <Trans>Оплату підтверджено</Trans>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        <Trans>Виплату переведено у статус «Оплачено»</Trans>
                      </p>
                    </div>
                  </div>
                </div>
                <PayoutPaymentForm state={paymentState} />
              </div>
            </CrmDialogBody>

            <WriteDialogFooter>
              <Button
                variant="outline"
                onClick={handleClose}
                data-testid="company-share-close-step2"
                className="max-sm:min-h-11"
              >
                <Trans>Закрити</Trans>
              </Button>
              {!isSettled && (
                <WriteButton
                  data-testid="company-share-submit-payment"
                  onClick={paymentState.submitPayment}
                  isPending={paymentState.payMutation.isPending}
                  disabled={paymentState.submitDisabled}
                  className="max-sm:min-h-11"
                >
                  <Trans>Підтвердити оплату</Trans>
                </WriteButton>
              )}
            </WriteDialogFooter>
          </>
        )}
      </CrmDialogContent>
    </Dialog>
  )
}

/** «2 проєкти, 3 доходи» */
function ProjectsAndIncomes({ projects, incomes }: { projects: number; incomes: number }) {
  return (
    <>
      <Plural value={projects} one="# проєкт" few="# проєкти" many="# проєктів" other="# проєкту" />
      {', '}
      <Plural value={incomes} one="# дохід" few="# доходи" many="# доходів" other="# доходу" />
    </>
  )
}
