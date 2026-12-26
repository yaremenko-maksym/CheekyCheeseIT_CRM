import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import {
  kyivToday,
  transactionBusinessDay,
  type ManualPayoutMethod,
  type PayoutRequestDto,
} from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { txHashError, useCheckedError } from '@/lib/tx-hash'
import { financeApi } from '../api'
import { fmtAmount } from '../constants'
import { ROW_WRITE_NETWORK_MODE, isUnknownOutcome, refreshRows, trackRowWrite } from '../row-writes'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useFormSession } from './useFormSession'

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
    }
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

  const refusalOf = (err: unknown, sent: Pick<Attempt<unknown>, 'name' | 'isCurrent'>) =>
    [!sent.isCurrent() && sent.name, getApiErrorMessage(err)].filter(Boolean).join(': ')

  function invalidatePayoutQueries(id: string) {
    refreshRows(qc)
    void qc.invalidateQueries({ queryKey: ['payout-requests'] })
    void qc.invalidateQueries({ queryKey: ['payout-request', id] })
    void qc.invalidateQueries({ queryKey: ['finance-summary'] })
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }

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
      invalidatePayoutQueries(sent.id)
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
      // Unknown outcome: close without a toast; the linked rows carry «Результат невідомий».
      if (isUnknownOutcome(err)) {
        if (!current) return
        setOnChainStatus('idle')
        onAutoCloseRef.current?.()
        return
      }
      refreshRows(qc)
      // The form is closed: the row and the pill say it (`row-failures`), if there is a row.
      if (!current && sent.rows.length) return
      if (current) setOnChainStatus('rejected')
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
      invalidatePayoutQueries(sent.id)
      toast.success(t`Виплату підтверджено вручну`, {
        description: sent.isCurrent() ? t`Виплату переведено в статус «Оплачено».` : sent.name,
      })
      if (sent.isCurrent()) onAutoCloseRef.current?.()
    },
    onError: (err, sent) => {
      if (isUnknownOutcome(err)) {
        if (sent.isCurrent()) onAutoCloseRef.current?.()
        return
      }
      refreshRows(qc)
      if (!sent.isCurrent() && sent.rows.length) return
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

  const payError =
    payMutation.error && !isUnknownOutcome(payMutation.error)
      ? getApiErrorMessage(payMutation.error)
      : null
  const isPaid = payout?.status === 'PAID'
  // The payment and the manual confirmation settle the same payout: one at a time, also when it has
  // no linked rows for `trackRowWrite` to hold.
  const isBusy = payMutation.isPending || manualMutation.isPending

  // Submit gate (PR #56 logic preserved) — shared so callers' footer buttons
  // never re-derive/duplicate this condition (design spec §7.6).
  const isSimulate = SHOW_DEV_SIMULATE && (simulateMode === 'success' || simulateMode === 'error')
  const realModeBlocked = SHOW_DEV_SIMULATE && simulateMode === 'real'
  // A malformed hash keeps the button enabled: the attempt to submit shows the error.
  const submitDisabled =
    realModeBlocked || manualMutation.isPending || (!isSimulate && !txHash.trim())

  function submitPayment() {
    if (!payoutId || isBusy || payHash.check()) return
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
    // A cash confirmation sends no hash.
    if (!payoutId || isBusy || (manualMethod !== 'CASH' && manualHash.check())) return
    const trimmedNote = manualNote.trim()
    const trimmedHash = manualTxHash.trim()
    manualMutation.mutate({
      id: payoutId,
      name: payout && payoutName(payout),
      rows: linkedRows,
      payload: {
        method: manualMethod,
        ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
        ...(manualMethod !== 'CASH' && trimmedHash.length > 0 ? { txHash: trimmedHash } : {}),
        txDate: payoutDate,
      },
      isCurrent: startWrite(),
    })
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
    setPayoutDate,
    payoutMinDate,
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
