import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLoadError } from '@/hooks/use-load-error'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import {
  kyivToday,
  oldestUnexplainedDay,
  transactionBusinessDay,
  type ManualPayoutMethod,
  type PayoutRequestDto,
} from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { focusRefusedField } from '@/lib/focus-first-invalid'
import { txHashError, useCheckedError } from '@/lib/tx-hash'
import { financeApi } from '../api'
import { fmtAmount } from '../constants'
import { ROW_WRITE_NETWORK_MODE, isUnknownOutcome, trackRowWrite } from '../row-writes'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { refreshAfterFailedPayout, refreshPayoutQueries } from '../utils/refresh-payout'
import { useFormSession } from './useFormSession'

/**
 * usePayoutPaymentForm — extracted from `PayoutDetailDialog.tsx`
 * (task-company-share-cta). ALL state/mutation logic for "step 2" of the
 * payout flow (submit the on-chain txHash, or an ADMIN manual
 * confirmation) lives here so it can be shared, unchanged, between:
 *   - `PayoutDetailDialog` — the existing standalone dialog, opened from the
 *     inline «Оплатить» pill on an already-created payout row.
 *   - `CompanySharePayoutModal` — step 2 (embedded, no own <Dialog>), reached
 *     right after the SENIOR/DROP creates a new payout request.
 *
 * `active` replaces the old dialog's `open` prop — it drives the
 * enabled-state of the payout query AND the reset-on-activate effect. Each
 * caller passes whatever "this sub-screen is currently the visible one"
 * signal makes sense for it (PayoutDetailDialog: `open`; the modal's step 2:
 * `step === 'pay'`).
 */

// Dev-only escape hatch — see PayoutDetailDialog original comment. Tree-shaken
// out of `pnpm build` (import.meta.env.DEV becomes the literal `false`).
export const SHOW_DEV_SIMULATE = import.meta.env.DEV

export type SimulateMode = 'success' | 'error' | 'real'

/** Manual-confirm methods the web offers (the whole shared enum: cash or the admin's USDT wallet). */
export type ManualMethod = ManualPayoutMethod

// On-chain submit state machine (Phase 8 v2 design spec §3.5).
export type OnChainStatus = 'idle' | 'validating' | 'confirmed' | 'rejected'

const payoutFirst = ({ type }: { type: string }) => (type === 'PAYOUT' ? 0 : 1)

// Auto-close delay after a confirmed on-chain payout (design spec §3.5).
const CONFIRMED_AUTOCLOSE_MS = 1500

/** Names a payout in a message that comes when its own form is not on the screen. */
export const payoutName = (payout: Pick<PayoutRequestDto, 'seniorName' | 'payableAmount'>) =>
  `${payout.seniorName}, ${fmtAmount(payout.payableAmount, 'USDT')}`

export function usePayoutPaymentForm(
  payoutId: string | null,
  active: boolean,
  options?: { onAutoClose?: () => void },
) {
  const { t } = useLingui()
  const qc = useQueryClient()

  // The effect below sets all of these when the form opens.
  // Stryker disable next-line StringLiteral: equivalent, the effect below sets it on mount
  const [txHash, setTxHash] = useState('')
  // Stryker disable next-line BooleanLiteral: equivalent, the effect below sets it on mount
  const [copied, setCopied] = useState(false)
  // Stryker disable next-line StringLiteral: equivalent, the effect below sets it on mount
  const [onChainStatus, setOnChainStatus] = useState<OnChainStatus>('idle')
  // Default to «real» — see original PayoutDetailDialog comment: forces a
  // conscious dev-mode choice instead of accidentally submitting a stub.
  // Stryker disable next-line StringLiteral: equivalent, the effect below sets it on mount
  const [simulateMode, setSimulateMode] = useState<SimulateMode>('real')

  // Manual confirmation (ADMIN).
  // Owner decision: manual payouts default to the single ADMIN's personal USDT wallet.
  // Stryker disable next-line StringLiteral: equivalent, the effect below sets it on mount
  const [manualMethod, setManualMethod] = useState<ManualMethod>('ADMIN_USDT')
  // Stryker disable next-line StringLiteral: equivalent, the effect below sets it on mount
  const [manualNote, setManualNote] = useState('')
  // Stryker disable next-line StringLiteral: equivalent, the effect below sets it on mount
  const [manualTxHash, setManualTxHash] = useState('')

  const [payoutDate, setPayoutDate] = useState(kyivToday)
  // Stryker disable next-line StringLiteral: equivalent, the effect below sets it on mount
  const [backdateReason, setBackdateReason] = useState('')
  const [backdateReasonError, setBackdateReasonError] = useState<string | null>(null)
  // Only the manual confirmation (ADMIN) sends it.
  const needsBackdateReason = payoutDate < oldestUnexplainedDay(kyivToday())
  const payHash = useCheckedError(txHash, txHashError)
  const manualHash = useCheckedError(manualTxHash, txHashError)

  const autoCloseRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const onAutoCloseRef = useRef(options?.onAutoClose)
  onAutoCloseRef.current = options?.onAutoClose

  const payoutQuery = useQuery({
    queryKey: ['payout-request', payoutId],
    queryFn: () => financeApi.getPayoutRequest(payoutId!),
    enabled: active && !!payoutId,
  })
  const hasPayoutFailed = useLoadError(payoutQuery, active && !!payoutId) !== null
  const payout = payoutQuery.data
  const payoutTx = payout?.transactions?.find((tx) => tx.type === 'PAYOUT')
  // Backlog 338: the PAYOUT row's business day — the same day the server floors
  // the payment date on (`txDate` day, or the KYIV day of `createdAt`).
  // `undefined` when there is nothing parseable to bound by.
  const payoutMinDate =
    (payoutTx
      ? transactionBusinessDay(payoutTx.txDate, payoutTx.createdAt)
      : payout && transactionBusinessDay(null, payout.createdAt)) ?? undefined

  // The form starts empty for every payout, and what was typed is gone once it is closed.
  useEffect(() => {
    setTxHash('')
    setCopied(false)
    setOnChainStatus('idle')
    setSimulateMode('real')
    setManualMethod('ADMIN_USDT')
    setManualNote('')
    setManualTxHash('')
    setPayoutDate(kyivToday())
    setBackdateReason('')
    setBackdateReasonError(null)
  }, [active, payoutId])

  useEffect(() => {
    if (!active || !payoutMinDate) return
    const today = kyivToday()
    setPayoutDate([today, payoutMinDate].sort()[1]!)
  }, [active, payoutId, payoutMinDate])

  // §9.2 (SOL5-M-2): a payment writes every row of the request; they share its pending / unknown life.
  const linkedRows = payout?.transactions ?? []

  /** One submit, frozen: what is sent and whose it is, whatever the form shows when it ends. */
  type Attempt<P> = {
    id: string
    /** Who and how much, for a message that comes after the form is gone. */
    name: string | undefined
    rows: typeof linkedRows
    payload: P
    isCurrent: () => boolean
  }

  /** The payout names what is paid, before the incomes it covers. */
  const named = (rows: typeof linkedRows) => rows.toSorted((a, b) => payoutFirst(a) - payoutFirst(b))

  const refusalOf = (err: unknown, sent: Pick<Attempt<unknown>, 'name'>) =>
    [sent.name, getApiErrorMessage(err)].filter(Boolean).join(': ')
  /** A refusal stands in the form that is open. An unknown outcome closes the form. */
  const shownError = (err: unknown) => (err && !isUnknownOutcome(err) ? getApiErrorMessage(err) : null)

  const payMutation = useOneAtATime(useMutation({
    networkMode: ROW_WRITE_NETWORK_MODE,
    mutationFn: (sent: Attempt<Parameters<typeof financeApi.payPayoutRequest>[1]>) =>
      trackRowWrite(sent.rows, () => financeApi.payPayoutRequest(sent.id, sent.payload), {
        form: { action: 'confirm', rows: named(sent.rows), isCurrent: sent.isCurrent },
      }),
    onMutate: () => {
      setOnChainStatus('validating')
    },
    onSuccess: (_payout, sent) => {
      refreshPayoutQueries(qc)
      toast.success(t`Оплату підтверджено`, {
        description: sent.isCurrent()
          ? t`Транзакції переведено в статус «Оплачено», рахунки згенеровано.`
          : sent.name,
      })
      if (!sent.isCurrent()) return
      setOnChainStatus('confirmed')
      autoCloseRef.current = setTimeout(() => {
        onAutoCloseRef.current?.()
      }, CONFIRMED_AUTOCLOSE_MS)
    },
    onError: (err, sent) => {
      const current = sent.isCurrent()
      refreshAfterFailedPayout(err, qc)
      // Unknown outcome: close without a toast; the linked rows carry «Результат невідомий».
      if (isUnknownOutcome(err)) {
        if (!current) return
        setOnChainStatus('idle')
        onAutoCloseRef.current?.()
        return
      }
      if (current) {
        setOnChainStatus('rejected')
        return
      }
      // The form is closed: the row and the pill say it (`row-failures`), if there is a row.
      if (sent.rows.length) return
      toast.error(t`Не вдалося підтвердити оплату`, {
        description: refusalOf(err, sent),
      })
    },
  }))

  const manualMutation = useOneAtATime(useMutation({
    networkMode: ROW_WRITE_NETWORK_MODE,
    mutationFn: (sent: Attempt<Parameters<typeof financeApi.manualConfirmPayout>[1]>) =>
      trackRowWrite(sent.rows, () => financeApi.manualConfirmPayout(sent.id, sent.payload), {
        form: { action: 'confirm', rows: named(sent.rows), isCurrent: sent.isCurrent },
      }),
    onSuccess: (_payout, sent) => {
      refreshPayoutQueries(qc)
      toast.success(t`Виплату підтверджено вручну`, {
        description: sent.isCurrent() ? t`Виплату переведено в статус «Оплачено».` : sent.name,
      })
      if (sent.isCurrent()) onAutoCloseRef.current?.()
    },
    onError: (err, sent) => {
      const current = sent.isCurrent()
      refreshAfterFailedPayout(err, qc)
      // Unknown outcome: close without a toast; the linked rows carry «Результат невідомий».
      if (isUnknownOutcome(err)) {
        if (current) onAutoCloseRef.current?.()
        return
      }
      // The form is closed: the row and the pill say it (`row-failures`), if there is a row.
      if (current || sent.rows.length) return
      toast.error(t`Не вдалося підтвердити вручну`, {
        description: refusalOf(err, sent),
      })
    },
  }))

  // The refusal of one payout must not greet the person in the dialog of the next one.
  // Nor may the timer of a confirmed payment close the payout that is shown now.
  const startWrite = useFormSession(active ? payoutId : null, () => {
    payMutation.reset()
    manualMutation.reset()
    clearTimeout(autoCloseRef.current ?? undefined)
    clearTimeout(copiedTimerRef.current)
  })

  async function copyAddress(address: string) {
    // SOL-R2-L-1: a late clipboard answer belongs to the payout it was asked for.
    const isCurrent = startWrite()
    try {
      await navigator.clipboard.writeText(address)
      if (!isCurrent()) return
      setCopied(true)
      clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      if (!isCurrent()) return
      toast.error(t`Не вдалося скопіювати. Виділіть адресу вручну.`)
    }
  }

  const payError = shownError(payMutation.error)
  const manualError = shownError(manualMutation.error)
  const isPaid = payout?.status === 'PAID'
  /** Paid, or its payment was accepted and the payout is being read again: nothing is left to send. */
  const isSettled = isPaid || onChainStatus === 'confirmed'
  // Submit gate (PR #56 logic preserved) — shared so callers' footer buttons
  // never re-derive/duplicate this condition (design spec §7.6).
  // A malformed hash keeps the button enabled: the attempt to submit shows the error.
  const submitDisabled = SHOW_DEV_SIMULATE ? simulateMode === 'real' : !txHash.trim()

  function submitPayment() {
    if (!payoutId || payMutation.isPending) return
    if (payHash.check()) {
      focusRefusedField()
      return
    }
    const simulateResult = SHOW_DEV_SIMULATE && simulateMode !== 'real' ? simulateMode : undefined
    const trimmedHash = txHash.trim()
    // Only a simulated payment can be submitted without a hash (`submitDisabled`).
    const hashField = trimmedHash ? { txHash: trimmedHash } : {}
    payMutation.mutate({
      id: payoutId,
      name: payout && payoutName(payout),
      rows: linkedRows,
      payload: {
        ...hashField,
        ...(simulateResult !== undefined && { simulateResult }),
        txDate: payoutDate,
      },
      isCurrent: startWrite(),
    })
  }

  function submitManual() {
    if (!payoutId || manualMutation.isPending) return
    // A cash confirmation sends no hash.
    const isHashRefused = manualMethod !== 'CASH' && manualHash.check()
    const lacksReason = needsBackdateReason && !backdateReason.trim()
    if (lacksReason) setBackdateReasonError(t`Вкажіть, чому дата така давня`)
    if (isHashRefused || lacksReason) {
      focusRefusedField()
      return
    }
    const note = manualNote.trim()
    const hash = manualTxHash.trim()
    manualMutation.mutate({
      id: payoutId,
      name: payout && payoutName(payout),
      rows: linkedRows,
      payload: {
        method: manualMethod,
        ...(note ? { note } : {}),
        ...(manualMethod !== 'CASH' && hash ? { txHash: hash } : {}),
        txDate: payoutDate,
        ...(needsBackdateReason && { backdateReason: backdateReason.trim() }),
      },
      isCurrent: startWrite(),
    })
  }

  return {
    payoutQuery,
    hasPayoutFailed,
    payout,
    txHash,
    setTxHash,
    txHashError: payHash.error,
    checkTxHash: payHash.check,
    copied,
    copyAddress,
    onChainStatus,
    simulateMode,
    setSimulateMode,
    manualMethod,
    setManualMethod,
    manualNote,
    setManualNote,
    manualTxHash,
    setManualTxHash,
    manualTxHashError: manualHash.error,
    checkManualTxHash: manualHash.check,
    payoutDate,
    setPayoutDate: (day: string) => {
      setPayoutDate(day)
      setBackdateReasonError(null)
      // The person picks another day: the reason was about the one before. A payout read again keeps it.
      if (manualMutation.isError) manualMutation.reset()
    },
    payoutMinDate,
    needsBackdateReason,
    backdateReason,
    setBackdateReason: (reason: string) => {
      setBackdateReason(reason)
      setBackdateReasonError(null)
    },
    backdateReasonError,
    payMutation,
    manualMutation,
    payError,
    manualError,
    isPaid,
    isSettled,
    submitDisabled,
    submitPayment,
    submitManual,
  }
}

export type PayoutPaymentFormState = ReturnType<typeof usePayoutPaymentForm>
