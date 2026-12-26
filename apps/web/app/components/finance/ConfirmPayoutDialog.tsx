/**
 * ConfirmPayoutDialog — manual confirmation of an off-platform PAYOUT.
 *
 * Trigger: «Підтвердити оплату» button on a PAYOUT row in PENDING_PAYMENT
 * (see `TransactionRow.tsx`). Amount is read-only — taken from the PAYOUT row.
 *
 * CRYPTO / CASH → `financeApi.confirmPayout`. Credits the chosen recipient
 * (recipientAdmin selector is required). Backend atomically flips PAYOUT → PAID
 * and inserts a PAYOUT_CONFIRMED row crediting that recipient.
 *
 * Errors go through `getApiErrorMessage` (QA-LOW-1, #1689), like the sibling finance dialogs: the
 * API's `code` is translated from the catalog, its English `message` is only a fallback.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Banknote, Gem } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { PayoutMethod, TransactionDto } from '@crm/shared'
import {
  extractOnChainTxHash,
  formatDate,
  kyivToday,
  latestSettleBusinessDay,
  oldestUnexplainedDay,
  transactionBusinessDay,
} from '@crm/shared'
import { Button } from '@/components/ui/button'
import { FIELD, FIELD_MONO } from './write-dialog-styles'
import { WriteButton, WriteDialogFooter } from './WriteDialog'
import { focusRefusedField } from '@/lib/focus-first-invalid'
import { txHashError, useCheckedError } from '@/lib/tx-hash'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { DatePickerField } from '@/components/ui/date-picker'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { financeApi } from '@/routes/_authenticated/finance/api'
import {
  ROW_WRITE_NETWORK_MODE,
  afterFailedWrite,
  isUnknownOutcome,
  trackRowWrite,
  refreshRows,
} from '@/routes/_authenticated/finance/row-writes'
import { useFormSession } from '@/routes/_authenticated/finance/hooks/useFormSession'
import { useTellWritten } from '@/routes/_authenticated/finance/hooks/useTellWritten'
import { fmtAmount } from '@/routes/_authenticated/finance/constants'
import { BackdateReasonField } from '@/routes/_authenticated/finance/components/dialogs/BackdateReasonField'
import { displayCounterpartyLabel } from '@/routes/_authenticated/finance/components/counterparty-label'
import {
  useCashParties,
  useManagerPartyOptions,
} from '@/routes/_authenticated/finance/hooks/useCashParties'

type ConfirmPayoutDialogProps = {
  /** PAYOUT transaction being confirmed. `null` = dialog closed. */
  tx: TransactionDto | null
  onClose: () => void
}

export function ConfirmPayoutDialog({ tx, onClose }: ConfirmPayoutDialogProps) {
  const { t } = useLingui()
  const locale = useLocale()
  const tellWritten = useTellWritten()
  const qc = useQueryClient()
  const [recipientAdminId, setRecipientAdminId] = useState<string>('')
  // AC10 — Phase 4 refactor. Default = crypto (legacy contract); switching
  // to cash hides the txHash row entirely so the form doesn't surface a
  // "must fill" field that the backend will ignore.
  const [method, setMethod] = useState<PayoutMethod>('CRYPTO')
  const [txHash, setTxHash] = useState<string>('')
  const [payoutDate, setPayoutDate] = useState(kyivToday)
  const [backdateReason, setBackdateReason] = useState('')
  const [backdateReasonError, setBackdateReasonError] = useState<string | null>(null)
  // Manager finance parity (A1): recipients come from `/finance/cash-parties` (active ADMINs) for
  // every role; a MANAGER sees himself first. The backend re-validates the recipient.
  const { user } = useAuth()
  const isManager = user?.role === 'MANAGER'
  // Only an ADMIN may go past the backdating window; a MANAGER is refused with or without a reason.
  const needsBackdateReason =
    user?.role === 'ADMIN' && payoutDate < oldestUnexplainedDay(kyivToday())
  // One flag for both hooks: they share the query key, so a separate `!!tx` per call would leave
  // the manager-options flag unobservable (the dialog's own query already fetches the key).
  const isOpen = !!tx
  const cashParties = useCashParties(isOpen)
  const managerParties = useManagerPartyOptions(isOpen)
  const recipientOptions = isManager ? managerParties : (cashParties.data ?? [])

  // Backlog 338: the PAYOUT row's business day (`txDate` day, or the KYIV day
  // of `createdAt`) — the floor `PayoutConfirmationService` enforces. `null`
  // for an unparseable row: no bound, and no RangeError.
  const sourceDateKey = tx ? transactionBusinessDay(tx.txDate, tx.createdAt) : kyivToday()

  useEffect(() => {
    setPayoutDate(sourceDateKey ? latestSettleBusinessDay(sourceDateKey) : kyivToday())
  }, [sourceDateKey])

  // Two clicks in one tick never see the disabled button.
  const submittingRef = useRef(false)
  const mutation = useMutation({
    // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
    networkMode: ROW_WRITE_NETWORK_MODE,
    mutationFn: (sent: {
      tx: TransactionDto
      payload: Parameters<typeof financeApi.confirmPayout>[1]
      isCurrent: () => boolean
    }) =>
      trackRowWrite(sent.tx, () => financeApi.confirmPayout(sent.tx.id, sent.payload), {
        form: { action: 'confirm', rows: [sent.tx], isCurrent: sent.isCurrent },
      }),
    onSuccess: (_data, sent) => {
      tellWritten('payoutConfirmed', sent.tx)
      refreshRows(qc)
      void qc.invalidateQueries({ queryKey: ['finance-summary'] })
      // The confirmation also settles the payout request and books what it leaves owed.
      void qc.invalidateQueries({ queryKey: ['payout-requests'] })
      void qc.invalidateQueries({ queryKey: ['payout-request'] })
      void qc.invalidateQueries({ queryKey: ['pending-obligations'] })
      if (sent.isCurrent()) handleClose()
    },
    // §9.2 unknown outcome: close without a toast; the row carries the marker. A definite failure
    // shows inline above the primary, from `mutation.error` below.
    onError: (err, sent) => afterFailedWrite(err, qc, sent.isCurrent, handleClose),
    // Any answer may clear it: once rendered, the pending write of the form on screen disables submit.
    onSettled: () => {
      submittingRef.current = false
    },
  })

  // SOL4-L-1: a failure belongs to its payout; closing or switching rows clears it.
  const startWrite = useFormSession(tx?.id, () => {
    mutation.reset()
    // The next payout can be confirmed while this one is still on its way.
    submittingRef.current = false
  })

  function handleClose() {
    setRecipientAdminId('')
    setMethod('CRYPTO')
    setTxHash('')
    setPayoutDate(kyivToday())
    setBackdateReason('')
    setBackdateReasonError(null)
    onClose()
  }

  const hashField = useCheckedError(txHash, txHashError)

  function handleSubmit() {
    if (!tx || submittingRef.current) return
    const wrongHash = method !== 'CASH' && hashField.check()
    const lacksReason = needsBackdateReason && !backdateReason.trim()
    if (lacksReason) setBackdateReasonError(t`Вкажіть, чому дата така давня`)
    if (wrongHash || lacksReason) {
      focusRefusedField()
      return
    }
    submittingRef.current = true
    mutation.mutate({
      tx,
      payload: {
        recipientAdminId,
        method,
        ...(method === 'CRYPTO' ? { txHash: txHash.trim() } : {}),
        txDate: payoutDate,
        ...(needsBackdateReason && { backdateReason: backdateReason.trim() }),
      },
      isCurrent: startWrite(),
    })
  }

  if (!tx) return null

  const senderDisplay =
    tx.senderName ?? displayCounterpartyLabel(tx.senderLabel, t`Рахунок компанії`) ?? t`Не вказано`
  const amountLabel = fmtAmount(tx.amount, tx.currency)
  // The field takes a bare hash or a pasted explorer link; the link below needs the hash alone.
  const onChainHash = extractOnChainTxHash(txHash)
  // Submit gating: a recipient is always required; CRYPTO also needs a txHash.
  // A malformed one keeps the button alive: the click shows the error under the field.
  const canSubmit = !!recipientAdminId && (method === 'CASH' || txHash.trim() !== '')

  return (
    <Dialog
      open={!!tx}
      onOpenChange={(v) => {
        if (!v) handleClose()
      }}
    >
      <CrmDialogContent quietStart maxWidth="sm:max-w-md" data-testid="confirm-payout-dialog">
        <CrmDialogHeader>
          <DialogTitle>
            <Trans>Підтвердити оплату</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>
              Підтвердження ручної виплати партнеру із зазначенням методу та хешу транзакції.
            </Trans>
          </DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody className="space-y-4 pb-4">
          {/* Read-only info block — payer + amount that's being confirmed. */}
          <div
            className="rounded-lg border border-border bg-muted/30 p-3 space-y-2 text-sm"
            data-testid="confirm-payout-info"
          >
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">
                <Trans>Транзакція виплати</Trans>
              </span>
              <span className="font-medium tabular-nums" data-testid="confirm-payout-amount">
                {amountLabel}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">
                <Trans>Від</Trans>
              </span>
              <span
                className="min-w-0 text-right font-medium [overflow-wrap:anywhere]"
                title={senderDisplay}
              >
                {senderDisplay}
              </span>
            </div>
            {tx.projectName && (
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">
                  <Trans>Проєкт</Trans>
                </span>
                <span className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">
                  {tx.projectName}
                </span>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs" htmlFor="confirm-payout-txdate">
              <Trans>Дата виплати</Trans>
            </Label>
            <DatePickerField
              id="confirm-payout-txdate"
              data-testid="confirm-payout-txdate"
              value={payoutDate}
              onChange={(day) => {
                setPayoutDate(day)
                setBackdateReasonError(null)
                // The server may have refused the old day.
                if (mutation.isError) mutation.reset()
              }}
              {...(sourceDateKey ? { minDate: sourceDateKey } : {})}
              className={FIELD}
            />
            {sourceDateKey && (
              <p className="text-[11px] text-muted-foreground">
                <Trans>Не раніше дати транзакції: {formatDate(sourceDateKey, locale)}</Trans>
              </p>
            )}
          </div>
          {needsBackdateReason && (
            <BackdateReasonField
              idPrefix="confirm-payout"
              look="dialog"
              value={backdateReason}
              onChange={(reason) => {
                setBackdateReason(reason)
                setBackdateReasonError(null)
              }}
              error={backdateReasonError}
            />
          )}

          {/* AC10 — payment method radio: crypto / cash, both credit the chosen
              recipient. task-i18n-stage3d-pr4 (COPY-M-fin-10): the emoji markers
              moved to lucide icons (Gem/Banknote) — the label text itself carries
              no emoji. */}
          <div className="space-y-1.5" data-testid="confirm-payout-method-radio">
            <Label className="text-xs">
              <Trans>Спосіб виплати</Trans>
            </Label>
            <div className="grid grid-cols-2 gap-2" data-testid="confirm-payout-method-grid">
              <MethodOption
                value="CRYPTO"
                active={method === 'CRYPTO'}
                onSelect={() => setMethod('CRYPTO')}
                icon={<Gem className="h-4 w-4" />}
                label={<Trans>USDT</Trans>}
              />
              <MethodOption
                value="CASH"
                active={method === 'CASH'}
                onSelect={() => setMethod('CASH')}
                icon={<Banknote className="h-4 w-4" />}
                label={<Trans>Готівка</Trans>}
              />
            </div>
          </div>

          {/* Recipient selector — required. Default empty so the user must
              explicitly choose. */}
          <div className="space-y-1.5">
            <Label className="text-xs" htmlFor="confirm-payout-admin-select">
              <Trans>Кому надійшла оплата</Trans>
            </Label>
            <Select
              value={recipientAdminId}
              onValueChange={(v) => setRecipientAdminId(v)}
              disabled={cashParties.isLoading}
            >
              <SelectTrigger
                id="confirm-payout-admin-select"
                data-testid="confirm-payout-admin-select"
                className={FIELD}
              >
                <SelectValue placeholder={t`Виберіть отримувача`} />
              </SelectTrigger>
              <SelectContent>
                {recipientOptions.map((admin) => (
                  <SelectItem
                    key={admin.id}
                    value={admin.id}
                    data-testid={`confirm-payout-admin-option-${admin.id}`}
                    className="text-sm"
                  >
                    {admin.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* CR-L-2: a failed or empty recipient list says why the submit is blocked. A
                  MANAGER's list always holds himself, so only an ADMIN can see the empty state. */}
            {cashParties.isError ? (
              <CashPartiesLoadError
                testId="confirm-payout-recipients-error"
                message={<Trans>Не вдалося завантажити список отримувачів.</Trans>}
                onRetry={() => void cashParties.refetch()}
              />
            ) : (
              cashParties.isSuccess &&
              recipientOptions.length === 0 && (
                <p
                  className="text-[11px] text-muted-foreground"
                  data-testid="confirm-payout-recipients-empty"
                >
                  <Trans>Немає доступних отримувачів.</Trans>
                </p>
              )
            )}
          </div>

          {/* txHash input — CRYPTO only (required). CASH skips it entirely. */}
          {method !== 'CASH' && (
            <div className="space-y-1.5">
              <Label className="text-xs" htmlFor="confirm-payout-tx-hash">
                <Trans>Хеш транзакції</Trans>
              </Label>
              <Input
                id="confirm-payout-tx-hash"
                data-testid="confirm-payout-tx-hash"
                value={txHash}
                onChange={(e) => setTxHash(e.target.value)}
                onBlur={hashField.check}
                aria-invalid={!!hashField.error}
                aria-describedby={hashField.error ? 'confirm-payout-tx-hash-error' : undefined}
                placeholder="0x..."
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                className={FIELD_MONO}
              />
              {onChainHash && (
                <a
                  href={`https://etherscan.io/tx/${onChainHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline pointer-coarse:min-h-11"
                >
                  <Trans>Відкрити в Etherscan</Trans> <ExternalLink className="h-3 w-3" />
                </a>
              )}
              {hashField.error && (
                <p id="confirm-payout-tx-hash-error" className="text-[11px] text-destructive">
                  {hashField.error}
                </p>
              )}
            </div>
          )}

          {/* Amount — explicit read-only badge so the user sees what amount
              they're confirming. Mirrors the info block; spec requires both. */}
          <div className="space-y-1.5">
            <Label className="block text-xs">
              <Trans>Сума</Trans>
            </Label>
            <div
              className="inline-flex items-center rounded-md border border-border bg-muted/40 px-3 py-1.5 text-sm font-medium tabular-nums"
              data-testid="confirm-payout-amount-readonly"
            >
              {amountLabel}
            </div>
          </div>
        </CrmDialogBody>

        {/* Outside the scrolling body, beside the buttons: the answer is in view on any screen. */}
        {mutation.error && !isUnknownOutcome(mutation.error) ? (
          <p
            role="alert"
            data-testid="confirm-payout-error"
            className="shrink-0 px-6 pt-3 text-sm text-destructive"
          >
            {getApiErrorMessage(mutation.error, t`Не вдалося підтвердити оплату`)}
          </p>
        ) : null}

        <WriteDialogFooter>
          <Button variant="outline" onClick={handleClose} data-testid="confirm-payout-cancel">
            <Trans>Скасувати</Trans>
          </Button>
          <WriteButton
            onClick={handleSubmit}
            isPending={mutation.isPending}
            disabled={!canSubmit}
            data-testid="confirm-payout-submit"
            data-track="confirm-payout"
          >
            <Trans>Підтвердити</Trans>
          </WriteButton>
        </WriteDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}

// Small visual radio button — keyboard-friendly via the underlying <button>
// element, no third-party radio component needed.
function MethodOption({
  value,
  active,
  onSelect,
  icon,
  label,
}: {
  value: PayoutMethod
  active: boolean
  onSelect: () => void
  icon: ReactNode
  label: ReactNode
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onSelect}
      data-testid={`confirm-payout-method-${value.toLowerCase()}`}
      className={cn(
        'flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-sm font-medium transition-colors pointer-coarse:min-h-11',
        active
          ? 'border-primary bg-primary/10 text-foreground'
          : 'border-border bg-muted/30 text-muted-foreground hover:bg-muted/60',
      )}
    >
      <span className="shrink-0">{icon}</span>
      <span>{label}</span>
    </button>
  )
}
