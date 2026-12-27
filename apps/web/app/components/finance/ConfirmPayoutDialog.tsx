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
import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Banknote, Gem } from 'lucide-react'
import { toast } from 'sonner'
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
import { useRowMutation } from '@/hooks/use-row-mutation'
import { Button } from '@/components/ui/button'
import { txHashError, useCheckedError } from '@/lib/tx-hash'
import { focusFirstInvalidInDialog, keepFieldFocus } from '@/lib/focus-first-invalid'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { useLoadError } from '@/hooks/use-load-error'
import { DatePickerField } from '@/components/ui/date-picker'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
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
import { fmtAmount } from '@/routes/_authenticated/finance/constants'
import { BackdateReasonField } from '@/routes/_authenticated/finance/components/dialogs/BackdateReasonField'
import { displayCounterpartyLabel } from '@/routes/_authenticated/finance/components/counterparty-label'
import {
  useCashParties,
  useManagerPartyOptions,
} from '@/routes/_authenticated/finance/hooks/useCashParties'
import { lateNote } from '@/routes/_authenticated/finance/utils/late-answer'

type ConfirmPayoutDialogProps = {
  /** PAYOUT transaction being confirmed. `null` = dialog closed. */
  tx: TransactionDto | null
  onClose: () => void
}

export function ConfirmPayoutDialog({ tx, onClose }: ConfirmPayoutDialogProps) {
  const { t } = useLingui()
  const locale = useLocale()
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
  const recipientsError = useLoadError(cashParties, isOpen)
  const managerParties = useManagerPartyOptions(isOpen)
  const recipientOptions = isManager ? managerParties : (cashParties.data ?? [])

  // Backlog 338: the PAYOUT row's business day (`txDate` day, or the KYIV day
  // of `createdAt`) — the floor `PayoutConfirmationService` enforces. `null`
  // for an unparseable row: no bound, and no RangeError.
  const sourceDateKey = tx ? transactionBusinessDay(tx.txDate, tx.createdAt) : kyivToday()

  useEffect(() => {
    setPayoutDate(sourceDateKey ? latestSettleBusinessDay(sourceDateKey) : kyivToday())
  }, [sourceDateKey])

  const mutation = useRowMutation(tx?.id, {
    mutationFn: async (): Promise<void> => {
      // `tx` is guaranteed non-null here: `if (!tx) return null` above the
      // Dialog renders nothing when tx is null, so mutationFn is never called.
      // The explicit check removes any implicit reliance on `!`-assertion.
      // Never reaches the user — kept in English, a developer-facing
      // assertion, not a copy string.
      if (!tx) {
        throw new Error('No transaction selected')
      }
      await financeApi.confirmPayout(tx.id, {
        recipientAdminId,
        method,
        ...(method === 'CRYPTO' ? { txHash: txHash.trim() } : {}),
        txDate: payoutDate,
        ...(needsBackdateReason && { backdateReason: backdateReason.trim() }),
      })
    },
    onSuccess: (_data, row) => {
      toast.success(t`Оплату підтверджено`, ...lateNote(row, tx))
      void qc.invalidateQueries({ queryKey: ['transactions'] })
      void qc.invalidateQueries({ queryKey: ['finance-summary'] })
      // The confirmation also settles the payout request and books what it leaves owed.
      void qc.invalidateQueries({ queryKey: ['payout-requests'] })
      void qc.invalidateQueries({ queryKey: ['payout-request'] })
      void qc.invalidateQueries({ queryKey: ['pending-obligations'] })
      if (row === 'open') handleClose()
    },
    onError: (err, row) => {
      toast.error(getApiErrorMessage(err, t`Не вдалося підтвердити оплату`), ...lateNote(row, tx))
      // A refusal often means the row has changed since it was loaded (560): show what it is now.
      void qc.invalidateQueries({ queryKey: ['transactions'] })
      void qc.invalidateQueries({ queryKey: ['pending-obligations'] })
    },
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
    const wrongHash = method !== 'CASH' && hashField.check()
    const lacksReason = needsBackdateReason && !backdateReason.trim()
    if (lacksReason) setBackdateReasonError(t`Вкажіть, чому дата така давня`)
    if (wrongHash || lacksReason) {
      focusFirstInvalidInDialog()
      return
    }
    mutation.mutate()
  }

  if (!tx) return null

  const senderDisplay =
    tx.senderName ?? displayCounterpartyLabel(tx.senderLabel, t`Рахунок компанії`) ?? '—'
  const amountLabel = fmtAmount(tx.amount, tx.currency)
  // The field takes a bare hash or a pasted explorer link; the link below needs the hash alone.
  const onChainHash = extractOnChainTxHash(txHash)
  // Submit gating: a recipient is always required; CRYPTO also needs a txHash.
  // A malformed one keeps the button alive: the click shows the error under the field.
  const canSubmit =
    !mutation.isPending && !!recipientAdminId && (method === 'CASH' || txHash.trim() !== '')

  return (
    <Dialog
      open={!!tx}
      onOpenChange={(v) => {
        if (!v) handleClose()
      }}
    >
      <CrmDialogContent maxWidth="sm:max-w-md" data-testid="confirm-payout-dialog">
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
              <span className="font-medium text-right truncate max-w-44" title={senderDisplay}>
                {senderDisplay}
              </span>
            </div>
            {tx.projectName && (
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">
                  <Trans>Проєкт</Trans>
                </span>
                <span className="font-medium text-right truncate max-w-44" title={tx.projectName}>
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
              }}
              {...(sourceDateKey ? { minDate: sourceDateKey } : {})}
              className="h-9 text-sm"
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
                className="h-9 text-sm"
              >
                <SelectValue placeholder={t`— оберіть отримувача —`} />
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
            {recipientsError ? (
              <CashPartiesLoadError
                testId="confirm-payout-recipients-error"
                message={<Trans>Не вдалося завантажити список отримувачів.</Trans>}
                retrying={cashParties.isFetching}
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
                className="h-9 text-xs font-mono"
              />
              {onChainHash && (
                <a
                  href={`https://etherscan.io/tx/${onChainHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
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

        <CrmDialogFooter onMouseDown={keepFieldFocus}>
          <Button variant="outline" onClick={handleClose} data-testid="confirm-payout-cancel">
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={!canSubmit}
            data-testid="confirm-payout-submit"
            data-track="confirm-payout"
          >
            {mutation.isPending ? <Trans>Збереження…</Trans> : <Trans>Підтвердити</Trans>}
          </Button>
        </CrmDialogFooter>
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
        'flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-sm font-medium transition-colors',
        active
          ? 'border-primary bg-primary/10 text-foreground'
          : 'border-border bg-muted/30 text-muted-foreground hover:bg-muted/60',
      )}
    >
      <span className="shrink-0">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  )
}
