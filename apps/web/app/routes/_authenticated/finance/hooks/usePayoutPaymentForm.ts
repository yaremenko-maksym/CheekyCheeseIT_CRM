import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import {
  kyivToday,
  oldestUnexplainedDay,
  transactionBusinessDay,
  type ManualPayoutMethod,
} from '@crm/shared'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { focusFirstInvalidInDialog } from '@/lib/focus-first-invalid'
import { txHashError, useCheckedError } from '@/lib/tx-hash'
import { financeApi } from '../api'
import { payoutName } from '../utils/late-answer'

/**
 * usePayoutPaymentForm — extracted from `PayoutDetailDialog.tsx`
 * (task-company-share-cta). ALL state/mutation logic for "step 2" of the
 * payout flow (submit the on-chain txHash, or an ADMIN manual
 * override) lives here so it can be shared, unchanged, between:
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

// On-chain submit state machine (Phase 8 v2 design spec §3.5).
export type OnChainStatus = 'idle' | 'validating' | 'confirmed' | 'rejected'

/** Manual-confirm methods the web offers (the whole shared enum: cash or the admin's USDT wallet). */
export type ManualMethod = ManualPayoutMethod

// Auto-close delay after a confirmed on-chain payout (design spec §3.5).
export const CONFIRMED_AUTOCLOSE_MS = 1500

export function usePayoutPaymentForm(
  payoutId: string | null,
  active: boolean,
  options?: { onAutoClose?: () => void },
) {
  const { t } = useLingui()
  const qc = useQueryClient()

  const [txHash, setTxHash] = useState('')
  const [copied, setCopied] = useState(false)
  const [onChainStatus, setOnChainStatus] = useState<OnChainStatus>('idle')
  // Default to «real» — see original PayoutDetailDialog comment: forces a
  // conscious dev-mode choice instead of accidentally submitting a stub.
  const [simulateMode, setSimulateMode] = useState<SimulateMode>('real')

  // Manual-override (ADMIN) local state.
  // Owner decision: manual payouts default to the single ADMIN's personal USDT wallet.
  const [manualMethod, setManualMethod] = useState<ManualMethod>('ADMIN_USDT')
  const [manualNote, setManualNote] = useState('')
  const [manualTxHash, setManualTxHash] = useState('')
  const [payoutDate, setPayoutDate] = useState(kyivToday)
  const [backdateReason, setBackdateReason] = useState('')
  const [backdateReasonError, setBackdateReasonError] = useState<string | null>(null)
  // Only the manual confirmation (ADMIN) sends it.
  const needsBackdateReason = payoutDate < oldestUnexplainedDay(kyivToday())
  const payHash = useCheckedError(txHash, txHashError)
  const manualHash = useCheckedError(manualTxHash, txHashError)

  // Counts the openings of the form. A response that comes back to a later opening must not
  // change it: it belongs to the previous payout.
  const openingRef = useRef(0)

  const autoCloseRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onAutoCloseRef = useRef(options?.onAutoClose)
  onAutoCloseRef.current = options?.onAutoClose

  const payoutQuery = useQuery({
    queryKey: ['payout-request', payoutId],
    queryFn: () => financeApi.getPayoutRequest(payoutId!),
    enabled: active && !!payoutId,
  })
  const payout = payoutQuery.data
  const payoutTx = payout?.transactions?.find((tx) => tx.type === 'PAYOUT')
  // Backlog 338: the PAYOUT row's business day — the same day the server floors
  // the payment date on (`txDate` day, or the KYIV day of `createdAt`).
  // `undefined` when there is nothing parseable to bound by.
  const payoutMinDate =
    (payoutTx
      ? transactionBusinessDay(payoutTx.txDate, payoutTx.createdAt)
      : payout && transactionBusinessDay(null, payout.createdAt)) ?? undefined

  // Reset local state whenever this sub-screen becomes active with a
  // (possibly new) payout id — mirrors the original open→open-with-new-id effect.
  useEffect(() => {
    if (active) {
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
    }
  }, [active, payoutId])

  useEffect(() => {
    if (!active || !payoutMinDate) return
    const today = kyivToday()
    setPayoutDate([today, payoutMinDate].sort()[1]!)
  }, [active, payoutId, payoutMinDate])

  useEffect(() => {
    return () => {
      if (autoCloseRef.current) clearTimeout(autoCloseRef.current)
    }
  }, [])

  /** What the press sent: at the answer the hook can already show another payout. */
  const sentNow = () => ({ opening: openingRef.current, payoutId, payout })
  type Sent = ReturnType<typeof sentNow>

  /** Names the payout when the form on the screen is not the one that sent it. */
  const lateName = (sent: Sent) =>
    sent.payout && sent.opening !== openingRef.current ? payoutName(sent.payout) : undefined

  function errorDescription(err: Error, sent: Sent) {
    return [lateName(sent), getApiErrorMessage(err)].filter(Boolean).join(': ')
  }

  function invalidatePayoutQueries(sent: Sent) {
    void qc.invalidateQueries({ queryKey: ['transactions'] })
    void qc.invalidateQueries({ queryKey: ['payout-requests'] })
    void qc.invalidateQueries({ queryKey: ['payout-request', sent.payoutId] })
    void qc.invalidateQueries({ queryKey: ['finance-summary'] })
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }

  const payRequest = useMutation({
    mutationFn: () => {
      const simulateResult = SHOW_DEV_SIMULATE && simulateMode !== 'real' ? simulateMode : undefined
      const trimmedHash = txHash.trim()
      const hashField =
        simulateResult !== undefined
          ? trimmedHash.length > 0
            ? { txHash: trimmedHash }
            : {}
          : { txHash: trimmedHash }
      return financeApi.payPayoutRequest(payoutId!, {
        ...hashField,
        ...(simulateResult !== undefined && { simulateResult }),
        txDate: payoutDate,
      })
    },
    onMutate: () => {
      setOnChainStatus('validating')
      return sentNow()
    },
    onSuccess: (_payout, _variables, sent) => {
      invalidatePayoutQueries(sent)
      toast.success(t`Оплату підтверджено`, {
        description:
          lateName(sent) ?? t`Транзакції переведено в статус «Оплачено», рахунки згенеровано.`,
      })
      if (sent.opening !== openingRef.current) return
      setOnChainStatus('confirmed')
      autoCloseRef.current = setTimeout(() => {
        onAutoCloseRef.current?.()
      }, CONFIRMED_AUTOCLOSE_MS)
    },
    // `sent!`: it is missing only when `onMutate` throws, which it cannot.
    onError: (err, _variables, sent) => {
      if (sent!.opening === openingRef.current) setOnChainStatus('rejected')
      toast.error(t`Не вдалося підтвердити оплату`, {
        description: errorDescription(err, sent!),
      })
    },
  })
  const payMutation = useOneAtATime(payRequest)

  const manualRequest = useMutation({
    mutationFn: () => {
      const trimmedNote = manualNote.trim()
      const trimmedHash = manualTxHash.trim()
      return financeApi.manualConfirmPayout(payoutId!, {
        method: manualMethod,
        ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
        ...(manualMethod !== 'CASH' && trimmedHash.length > 0 ? { txHash: trimmedHash } : {}),
        txDate: payoutDate,
        ...(needsBackdateReason && { backdateReason: backdateReason.trim() }),
      })
    },
    onMutate: sentNow,
    onSuccess: (_payout, _variables, sent) => {
      invalidatePayoutQueries(sent)
      toast.success(t`Виплату підтверджено вручну`, {
        description: lateName(sent) ?? t`Виплату переведено в статус «Оплачено».`,
      })
      if (sent.opening === openingRef.current) onAutoCloseRef.current?.()
    },
    onError: (err, _variables, sent) => {
      toast.error(t`Не вдалося підтвердити вручну`, {
        description: errorDescription(err, sent!),
      })
    },
  })
  const manualMutation = useOneAtATime(manualRequest)

  // The refusal of one payout must not greet the person in the dialog of the next one.
  const resetPayMutation = payMutation.reset
  const resetManualMutation = manualMutation.reset
  useEffect(() => {
    // Stryker disable next-line AssignmentOperator: equivalent — openings are only compared for equality, so counting down tells them apart as well.
    openingRef.current += 1
    resetPayMutation()
    resetManualMutation()
  }, [active, payoutId, resetPayMutation, resetManualMutation])

  const resetLocal = useCallback(() => {
    if (autoCloseRef.current) {
      clearTimeout(autoCloseRef.current)
      autoCloseRef.current = null
    }
    setTxHash('')
    setCopied(false)
    setOnChainStatus('idle')
  }, [])

  async function copyAddress(address: string) {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error(t`Не вдалося скопіювати. Виділіть адресу вручну.`)
    }
  }

  const payError = payMutation.error ? getApiErrorMessage(payMutation.error) : null
  const isPaid = payout?.status === 'PAID'

  // Submit gate (PR #56 logic preserved) — shared so callers' footer buttons
  // never re-derive/duplicate this condition (design spec §7.6).
  const isSimulate = SHOW_DEV_SIMULATE && (simulateMode === 'success' || simulateMode === 'error')
  const realModeBlocked = SHOW_DEV_SIMULATE && simulateMode === 'real'
  // A malformed hash keeps the button enabled: the attempt to submit shows the error.
  const submitDisabled =
    payMutation.isPending || realModeBlocked || (!isSimulate && !txHash.trim())

  function submitPayment() {
    if (payHash.check()) focusFirstInvalidInDialog('#payout-tx-hash-input')
    else payMutation.mutate()
  }

  function submitManual() {
    // A cash confirmation sends no hash.
    const hashRefused = manualMethod !== 'CASH' && manualHash.check()
    const lacksReason = needsBackdateReason && !backdateReason.trim()
    if (lacksReason) setBackdateReasonError(t`Вкажіть, чому дата така давня`)
    if (hashRefused || lacksReason) {
      focusFirstInvalidInDialog('#payout-payment-backdate-reason, #payout-manual-tx-hash')
    } else manualMutation.mutate()
  }

  return {
    payoutQuery,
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
    payError,
    manualMutation,
    isPaid,
    submitDisabled,
    submitPayment,
    submitManual,
    resetLocal,
  }
}

export type PayoutPaymentFormState = ReturnType<typeof usePayoutPaymentForm>
