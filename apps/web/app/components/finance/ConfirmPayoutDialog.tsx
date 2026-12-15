/**
 * ConfirmPayoutDialog — manual confirmation of an off-platform PAYOUT.
 *
 * Trigger: «Підтвердити оплату» button on a PAYOUT row in PENDING_PAYMENT
 * (see `TransactionRow.tsx`). Amount is read-only — taken from the PAYOUT row.
 *
 * Two confirmation mechanisms live side by side here:
 *   - CRYPTO / CASH → legacy `financeApi.confirmPayout`. Credits one of the
 *     admin partners (recipientAdmin selector is required). Backend atomically
 *     flips PAYOUT → PAID and inserts a PAYOUT_CONFIRMED row crediting the
 *     chosen admin.
 *   - COMPANY_ACCOUNT → `financeApi.manualConfirmPayout`. Credits the shared
 *     company USDT account — NOT an individual admin — so the recipient
 *     selector is hidden. The Statistics company-account balance updates.
 *
 * task-i18n-stage3d-pr4 (COPY-M-fin-7 periphery, known limitation — see the
 * task file / plan "Опасность"): `onError` below prints
 * `err.response.data.message` VERBATIM when the backend supplies one — this
 * screen stays mixed-language until every finance/invoices endpoint this
 * dialog can hit is migrated to the api-error catalog (#704 covers some, not
 * all, of `confirmPayout`/`manualConfirmPayout`'s failure branches). The
 * LOGIC of that passthrough is deliberately UNCHANGED by this PR — only the
 * dialog's own static text (title, labels, method names, hints, the
 * NEVER-reached fallback) is translated.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import { ExternalLink, Coins, Banknote, Gem } from 'lucide-react'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import type { PayoutMethod, TransactionDto } from '@crm/shared'
import { formatDate, kyivToday, latestSettleBusinessDay, transactionBusinessDay } from '@crm/shared'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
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
import { cn } from '@/lib/utils'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { financeApi } from '@/routes/_authenticated/finance/api'
import { fmtAmount } from '@/routes/_authenticated/finance/constants'
import { displayCounterpartyLabel } from '@/routes/_authenticated/finance/components/counterparty-label'
import {
  useCashParties,
  useManagerPartyOptions,
} from '@/routes/_authenticated/finance/hooks/useCashParties'

// UI method set. CRYPTO/CASH map onto the legacy `confirmPayout` flow
// (PayoutMethod). COMPANY_ACCOUNT is the new branch that routes to
// `manualConfirmPayout` and credits the shared company account instead of an
// admin partner — it is intentionally NOT a member of `PayoutMethod`.
type UiMethod = PayoutMethod | 'COMPANY_ACCOUNT'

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
  // "must fill" field that the backend will ignore. COMPANY_ACCOUNT hides the
  // recipient selector instead (the company account is credited, not an admin).
  const [method, setMethod] = useState<UiMethod>('CRYPTO')
  const [txHash, setTxHash] = useState<string>('')
  const [payoutDate, setPayoutDate] = useState(kyivToday)
  // Manager finance parity (A1): recipients come from `/finance/cash-parties` (active ADMINs) for
  // every role; a MANAGER sees himself first. The backend re-validates the recipient.
  const { user } = useAuth()
  const isManager = user?.role === 'MANAGER'
  // One flag for both hooks: they share the query key, so a separate `!!tx` per call would leave
  // the manager-options flag unobservable (the dialog's own query already fetches the key).
  const isOpen = !!tx
  const cashParties = useCashParties(isOpen)
  const managerParties = useManagerPartyOptions(isOpen)
  const recipientOptions = isManager ? managerParties : (cashParties.data ?? [])

  const isCompanyAccount = method === 'COMPANY_ACCOUNT'
  // Backlog 338: the PAYOUT row's business day (`txDate` day, or the KYIV day
  // of `createdAt`) — the floor `PayoutConfirmationService` enforces. `null`
  // for an unparseable row: no bound, and no RangeError.
  const sourceDateKey = tx ? transactionBusinessDay(tx.txDate, tx.createdAt) : kyivToday()

  useEffect(() => {
    setPayoutDate(sourceDateKey ? latestSettleBusinessDay(sourceDateKey) : kyivToday())
  }, [sourceDateKey])

  // Return type is `void` on purpose — the two branches resolve to different
  // DTOs (`confirmPayout` → {payout, confirmed}; `manualConfirmPayout` →
  // PayoutRequestDto) and `onSuccess` ignores the payload, so we await + drop
  // the result to give `useMutation` a single, unambiguous mutationFn type.
  const mutation = useMutation({
    mutationFn: async (): Promise<void> => {
      const trimmed = txHash.trim()
      // Compare on `method` directly (not the `isCompanyAccount` alias) so TS
      // narrows `method` to `PayoutMethod` in the else branch below.
      if (method === 'COMPANY_ACCOUNT') {
        // New branch — credits the shared company account. Routed off the
        // payout REQUEST id (not the tx id), matching the #252 backend
        // contract. txHash is optional here; only attach it when populated.
        //
        // Explicit guard instead of double-non-null: `canSubmit` already
        // gates submission when `tx.payoutRequestId` is absent, but a
        // defensive check here makes the money-path safe against any future
        // caller that bypasses the form gate (#253 review code MED fix).
        // Never reaches the user (the submit button is disabled by the same
        // guard) — kept in English, a developer-facing assertion, not a copy
        // string (see the file docstring's COPY-M-fin-7 note).
        if (!tx || !tx.payoutRequestId) {
          throw new Error('Payout is not linked to a payout request — cannot confirm')
        }
        await financeApi.manualConfirmPayout(tx.payoutRequestId, {
          method: 'COMPANY_ACCOUNT',
          ...(trimmed.length > 0 ? { txHash: trimmed } : {}),
          txDate: payoutDate,
        })
        return
      }
      // Legacy CRYPTO/CASH branch — credits the chosen admin partner.
      // `tx` is guaranteed non-null here: `if (!tx) return null` above the
      // Dialog renders nothing when tx is null, so mutationFn is never called.
      // The explicit check removes any implicit reliance on `!`-assertion.
      // Same "never reaches the user" note as above.
      if (!tx) {
        throw new Error('No transaction selected')
      }
      await financeApi.confirmPayout(tx.id, {
        recipientAdminId,
        method,
        ...(method === 'CRYPTO' ? { txHash: trimmed } : {}),
        txDate: payoutDate,
      })
    },
    onSuccess: () => {
      toast.success(
        isCompanyAccount ? t`Оплату зараховано на рахунок компанії` : t`Оплату підтверджено`,
      )
      void qc.invalidateQueries({ queryKey: ['transactions'] })
      void qc.invalidateQueries({ queryKey: ['finance-summary'] })
      // Company-account balance feeds the Statistics KPI — refresh it so the
      // balance reflects the new credit immediately.
      void qc.invalidateQueries({ queryKey: ['company-account'] })
      handleClose()
    },
    onError: (err: unknown) => {
      // Surface backend message when available — covers 400 (wrong type /
      // already confirmed / unknown recipient / missing txHash for crypto),
      // 403 (RBAC). Falls back to the generic copy when the error has no
      // useful body. See the file docstring's COPY-M-fin-7 note: the
      // backend-supplied `message` below is printed VERBATIM and is NOT
      // translated by this PR — only the fallback (never a real backend
      // response) is.
      let message = t`Не вдалося підтвердити оплату`
      if (err instanceof AxiosError) {
        const data = err.response?.data as { message?: string | string[] } | undefined
        const backendMessage = data?.message
        if (typeof backendMessage === 'string' && backendMessage.length > 0) {
          message = backendMessage
        } else if (Array.isArray(backendMessage) && backendMessage.length > 0) {
          message = backendMessage[0] ?? message
        }
      }
      toast.error(message)
    },
  })

  function handleClose() {
    setRecipientAdminId('')
    setMethod('CRYPTO')
    setTxHash('')
    setPayoutDate(kyivToday())
    onClose()
  }

  if (!tx) return null

  const senderDisplay =
    tx.senderName ?? displayCounterpartyLabel(tx.senderLabel, t`Рахунок компанії`) ?? '—'
  const amountLabel = fmtAmount(tx.amount, tx.currency)
  const trimmedHash = txHash.trim()
  const cryptoTxHashOk = trimmedHash.length >= 10
  // Submit gating branches by method:
  //   - COMPANY_ACCOUNT — no recipient, txHash optional → only the in-flight
  //     guard applies (plus a present payoutRequestId, asserted below).
  //   - CRYPTO — recipient required + txHash ≥ 10 chars.
  //   - CASH — recipient required only.
  const canSubmit =
    !mutation.isPending &&
    (isCompanyAccount
      ? !!tx.payoutRequestId
      : !!recipientAdminId && (method === 'CASH' || cryptoTxHashOk))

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
              Підтвердження ручної виплати партнеру або зарахування на рахунок компанії із
              зазначенням методу та хешу транзакції.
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
              onChange={setPayoutDate}
              {...(sourceDateKey ? { minDate: sourceDateKey } : {})}
              className="h-9 text-sm"
            />
            {sourceDateKey && (
              <p className="text-[11px] text-muted-foreground">
                <Trans>
                  Не раніше дати транзакції: {formatDate(sourceDateKey, locale, 'shortYYUtc')}
                </Trans>
              </p>
            )}
          </div>

          {/* AC10 — payment method radio. Three options: crypto / cash credit an
              admin partner; «Рахунок компанії» credits the shared company account.
              task-i18n-stage3d-pr4 (COPY-M-fin-10): the emoji markers moved
              to lucide icons (Gem/Banknote), matching COMPANY_ACCOUNT's own
              Coins icon — the label text itself carries no emoji. */}
          <div className="space-y-1.5" data-testid="confirm-payout-method-radio">
            <Label className="text-xs">
              <Trans>Метод оплати</Trans>
            </Label>
            <div
              className={cn('grid gap-2', isManager ? 'grid-cols-2' : 'grid-cols-3')}
              data-testid="confirm-payout-method-grid"
            >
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
              {/* The company account stays ADMIN-only (a MANAGER never credits it). */}
              {!isManager && (
                <MethodOption
                  value="COMPANY_ACCOUNT"
                  active={isCompanyAccount}
                  onSelect={() => setMethod('COMPANY_ACCOUNT')}
                  icon={<Coins className="h-4 w-4" />}
                  label={<Trans>Рахунок компанії</Trans>}
                />
              )}
            </div>
            {isCompanyAccount && (
              <p
                className="text-[11px] text-muted-foreground"
                data-testid="confirm-payout-company-account-hint"
              >
                <Trans>Поповнює баланс рахунку компанії.</Trans>
              </p>
            )}
          </div>

          {/* Recipient selector — required for CRYPTO/CASH only. Hidden for
              COMPANY_ACCOUNT (no admin is credited there). Default empty so the
              user must explicitly choose. */}
          {!isCompanyAccount && (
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
                  <SelectValue placeholder={t`— оберіть адміна —`} />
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
                <Alert variant="destructive" data-testid="confirm-payout-recipients-error">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <Trans>Не вдалося завантажити список отримувачів.</Trans>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void cashParties.refetch()}
                    >
                      <Trans>Спробувати ще раз</Trans>
                    </Button>
                  </AlertDescription>
                </Alert>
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
          )}

          {/* txHash input — shown for CRYPTO (required ≥ 10) and COMPANY_ACCOUNT
              (optional). CASH skips it entirely. */}
          {method !== 'CASH' && (
            <div className="space-y-1.5">
              <Label className="text-xs" htmlFor="confirm-payout-tx-hash">
                <Trans>Хеш транзакції</Trans>
                {isCompanyAccount && (
                  <span className="text-muted-foreground">
                    {' '}
                    <Trans>(необов’язково)</Trans>
                  </span>
                )}
              </Label>
              <Input
                id="confirm-payout-tx-hash"
                data-testid="confirm-payout-tx-hash"
                value={txHash}
                onChange={(e) => setTxHash(e.target.value)}
                placeholder="0x..."
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                className="h-9 text-xs font-mono"
              />
              {cryptoTxHashOk && (
                <a
                  href={`https://etherscan.io/tx/${trimmedHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                >
                  <Trans>Відкрити в Etherscan</Trans> <ExternalLink className="h-3 w-3" />
                </a>
              )}
              {/* The min-10 warning only applies to the CRYPTO branch where the
                  hash is required. For COMPANY_ACCOUNT the hash is optional. */}
              {method === 'CRYPTO' && !cryptoTxHashOk && txHash.length > 0 && (
                <p className="text-[11px] text-amber-500">
                  <Trans>Хеш транзакції має містити щонайменше 10 символів</Trans>
                </p>
              )}
            </div>
          )}

          {/* Amount — explicit read-only badge so the user sees what amount
              they're confirming. Mirrors the info block; spec requires both. */}
          <div className="space-y-1.5">
            <Label className="text-xs">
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

        <CrmDialogFooter>
          <Button variant="outline" onClick={handleClose} data-testid="confirm-payout-cancel">
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            onClick={() => mutation.mutate()}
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
  value: UiMethod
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
