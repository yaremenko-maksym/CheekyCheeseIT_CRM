import { useLayoutEffect, useRef } from 'react'
import {
  Banknote,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Settings2,
  XCircle,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import {
  extractOnChainTxHash,
  formatDate,
  formatTransferAmount,
  type ApiErrorCode,
} from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { getApiErrorCode } from '@/lib/axios-utils'
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { HashLink } from '@/components/finance/HashLink'
import { FIELD, FIELD_MONO, ICON_BUTTON } from '@/components/finance/write-dialog-styles'
import { WriteButton } from '@/components/finance/WriteDialog'
import { DatePickerField } from '@/components/ui/date-picker'
import { BackdateReasonField } from './BackdateReasonField'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { fmtAmount, STATUS_COLORS, statusLabelMessage } from '../../constants'
import { formatTxOrCreated } from '../../utils/tx-date'
import {
  isBundledIncomeTransaction,
  isPayoutObligationTransaction,
} from '../../utils/company-share'
import {
  SHOW_DEV_SIMULATE,
  type ManualMethod,
  type PayoutPaymentFormState,
} from '../../hooks/usePayoutPaymentForm'

/**
 * The refusals of a payment that are about its hash or the transfer it names. `false`: the hash is
 * right, and the text of the code already says to wait or to pay again, so it is not to be checked.
 */
const HASH_REFUSALS: { readonly [code in ApiErrorCode]?: boolean } = {
  FINANCE_TX_HASH_REQUIRED: true,
  FINANCE_ETHEREUM_TX_HASH_INVALID: true,
  FINANCE_TX_LINK_TWO_TRANSFERS: true,
  FINANCE_TX_HASH_ALREADY_CONSUMED: true,
  FINANCE_TX_HASH_HELD_BY_DELETED: true,
  FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT: true,
  FINANCE_TX_NOT_FOUND_ONCHAIN: true,
  FINANCE_TX_RECIPIENT_MISMATCH_COMPANY_WALLET: true,
  FINANCE_ONCHAIN_AMOUNT_MISMATCH: true,
  FINANCE_PAYOUT_TX_BEFORE_REQUEST: true,
  FINANCE_SIMULATION_TX_NOT_CONFIRMED: true,
  FINANCE_TX_PENDING_ONCHAIN: false,
  FINANCE_TX_NOT_CONFIRMED_ONCHAIN: false,
  FINANCE_TX_REVERTED_ONCHAIN: false,
}

/** `satisfies` WITHOUT `as const`: with it Stryker skips the whole block. */
const MANUAL_METHOD_MESSAGES = {
  // Stryker disable next-line ObjectLiteral,StringLiteral: the Lingui macro reads the text at build time, so an emptied descriptor breaks the build, not a test
  CASH: msg`Готівка`,
  // Stryker disable next-line ObjectLiteral,StringLiteral: the Lingui macro reads the text at build time, so an emptied descriptor breaks the build, not a test
  ADMIN_USDT: msg`USDT`,
} satisfies Record<ManualMethod, MessageDescriptor>

const MANUAL_METHODS = [
  { value: 'CASH', icon: Banknote, testId: 'payout-detail-manual-method-cash' },
  { value: 'ADMIN_USDT', icon: Wallet, testId: 'payout-detail-manual-method-admin_usdt' },
] satisfies { value: ManualMethod; icon: LucideIcon; testId: string }[]

// The body may be scrolled away from it when the answer comes.
const showAlert = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

/**
 * PayoutPaymentForm — the BODY of "step 2" of the payout flow, extracted
 * unchanged from `PayoutDetailDialog.tsx` (task-company-share-cta §7.3 of the
 * design spec). Instruction card / transactions-in-payout list / tx-hash
 * input / dev-simulate radiogroup / on-chain status block / manual-confirm
 * section (ADMIN) — same JSX, same logic, now reading from the shared
 * `usePayoutPaymentForm` hook state instead of local closures.
 *
 * Purely presentational — does NOT own a `<Dialog>`/`<CrmDialogContent>` or a
 * footer. Callers:
 *   - `PayoutDetailDialog` wraps this in its own `<Dialog>` + header + footer
 *     (existing behaviour, unchanged).
 *   - `CompanySharePayoutModal` step 2 renders this directly inside its
 *     already-open dialog shell, with its own header/footer.
 */
export function PayoutPaymentForm({
  state,
  canManualConfirm = false,
}: {
  state: PayoutPaymentFormState
  /** The viewer confirms the payout by hand instead of paying it: an ADMIN. */
  canManualConfirm?: boolean
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const {
    payoutQuery,
    hasPayoutFailed,
    payout,
    txHash,
    setTxHash,
    txHashError,
    checkTxHash,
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
    manualTxHashError,
    checkManualTxHash,
    payoutDate,
    setPayoutDate,
    payoutMinDate,
    needsBackdateReason,
    backdateReason,
    setBackdateReason,
    backdateReasonError,
    payMutation,
    manualMutation,
    payError,
    manualError,
    isPaid,
    isSettled,
    submitManual,
  } = state
  // The field takes a bare hash or a pasted explorer link; the link below needs the hash alone.
  const onChainHash = extractOnChainTxHash(txHash)
  const formError = (isPaid && payError) || manualError
  const payErrorCode = getApiErrorCode(payMutation.error)
  // Any other answer, or none because nothing was sent, says nothing of the hash: the panel must not
  // call it refused or ask to check it.
  const hashRefusal = payErrorCode && HASH_REFUSALS[payErrorCode]

  // The window keeps the height it was sent with: what goes with an accepted payment, also the
  // button of the footer, leaves its room, and the amount stays where it is.
  const formRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const window = formRef.current!.closest<HTMLElement>('[role="dialog"]')!
    if (onChainStatus === 'idle') window.style.minHeight = ''
    if (onChainStatus === 'validating') window.style.minHeight = `${window.offsetHeight}px`
  }, [onChainStatus])

  return (
    <div ref={formRef} className="space-y-4">
      {payoutQuery.isLoading && !hasPayoutFailed && (
        <div className="space-y-2" data-testid="payout-detail-skeleton">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-20 w-full" />
        </div>
      )}

      {hasPayoutFailed && (
        <CashPartiesLoadError
          testId="payout-detail-load-error"
          message={
            <Trans>Не вдалося завантажити дані виплати. Спробуйте ще раз трохи пізніше.</Trans>
          }
          onRetry={() => void payoutQuery.refetch()}
          retrying={payoutQuery.isFetching}
        />
      )}

      {payout && (
        <>
          {/* Instruction card — PRIMARY. Combines «сколько» (amount) and
              «куда» (the sole ADMIN's USDT wallet address, company-account removal S2) so the SENIOR reads it top-down
              as a single transfer instruction (design spec §3.2). */}
          <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-3">
            {/* Amount row: a long amount goes under its label on a phone. */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span
                className="text-xs text-muted-foreground shrink-0"
                data-testid="payout-detail-payable-label"
              >
                {isSettled ? <Trans>Оплачено</Trans> : <Trans>До сплати</Trans>}
              </span>
              <span
                className="text-xl font-bold tabular-nums text-primary"
                data-testid="payout-detail-payable"
              >
                {formatTransferAmount(payout.payableAmount, 'USDT', locale)}
              </span>
            </div>

            {canManualConfirm ? (
              !isPaid && (
                <p
                  className="border-t border-border/40 pt-3 text-xs text-muted-foreground"
                  data-testid="payout-detail-manual-hint"
                >
                  <Trans>
                    Підтверджуйте лише виплату, яку ви вже отримали: переказ у мережі не
                    перевіряється. Виплата стане оплаченою вибраною датою, а спосіб, примітка й хеш
                    збережуться.
                  </Trans>
                </p>
              )
            ) : isSettled ? null : (
              <>
                {/* Divider */}
                <div className="border-t border-border/40" />

                {/* Address row */}
                <div className="space-y-1">
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="payout-detail-contract-address-label"
                  >
                    <Trans>Адреса гаманця адміністратора (USDT ERC-20):</Trans>
                  </p>
                  {payout.contractAddress ? (
                    <div className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2">
                      <code
                        className="flex-1 text-xs font-mono break-all min-w-0 text-foreground/90"
                        data-testid="payout-detail-contract-address"
                      >
                        {payout.contractAddress}
                      </code>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={cn(ICON_BUTTON, 'max-lg:size-11')}
                        onClick={() => copyAddress(payout.contractAddress)}
                        aria-label={t`Копіювати адресу`}
                        data-testid="payout-detail-copy-address"
                      >
                        {copied ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  ) : (
                    <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2">
                      <p className="text-xs text-destructive/80">
                        <Trans>Адміністратор ще не вказав гаманець</Trans>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        <Trans>Зверніться до адміністратора.</Trans>
                      </p>
                    </div>
                  )}
                  <p
                    className="text-[11px] text-muted-foreground"
                    data-testid="payout-detail-instruction"
                  >
                    <Trans>
                      Переведіть {formatTransferAmount(payout.payableAmount, 'USDT', locale)} на
                      адресу гаманця адміністратора (ERC-20), потім вставте хеш транзакції.
                    </Trans>
                  </p>
                </div>
              </>
            )}
          </div>

          {/* Transactions in this payout. Originally SENIOR_INCOME-only (PR
              #56) — fixed to the generic isIncomeTransaction filter
              (fidelity-review re-audit) because this SAME dialog is also the
              DROP payment entry point (InProgressPanel's «Оплатить» pill,
              design spec §9): the SENIOR_INCOME-only filter silently showed
              an empty list for a DROP's own payout, same root cause as the
              step-2 summary line's project-count bug.
              task-split-payouts-and-obligations (backlog 174): further
              narrowed to isBundledIncomeTransaction — isIncomeTransaction
              alone also matched a settled debtor→recipient obligation
              recovered onto this payout (see the obligations block below),
              which flows the OPPOSITE direction and must not join this
              count. */}
          {(() => {
            const incomeTxs =
              payout.transactions?.filter((tx) => isBundledIncomeTransaction(tx, payout.id)) ?? []
            if (incomeTxs.length === 0) return null
            return (
              <div className="space-y-1.5">
                <Label className="text-xs" data-testid="payout-detail-transactions-count">
                  <Trans>Транзакції у виплаті ({incomeTxs.length})</Trans>
                </Label>
                <div className="rounded-md border border-border divide-y divide-border max-h-40 overflow-y-auto">
                  {incomeTxs.map((tx) => (
                    <div
                      key={tx.id}
                      className="flex items-center justify-between px-3 py-2 text-xs"
                      data-testid={`payout-detail-tx-${tx.id}`}
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-medium [overflow-wrap:anywhere]">
                          {tx.projectName ?? t`Без проєкту`}
                        </p>
                        <p className="text-muted-foreground">
                          <Trans>
                            #{tx.id.slice(0, 6)} від{' '}
                            {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}
                          </Trans>
                        </p>
                      </div>
                      <span className="tabular-nums font-medium shrink-0">
                        {fmtAmount(tx.amount, tx.currency)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )
          })()}

          {/* task-split-payouts-and-obligations (backlog 174) — obligations
              the debtor owes this payout's recipient, the OPPOSITE money
              direction from the incomes above. Since company-account removal
              S2 the debtor is the sole ADMIN; historical rows keep the company
              debtor until S3a. `findPayoutRequest` recovers
              these via `pending_obligations.payoutRequestId` (settleByAdmin
              resets the transaction's OWN payoutRequestId to null on settle
              — task-settle-in-place ADR), so `isPayoutObligationTransaction`
              (payoutRequestId !== payout.id) is what marks a row as
              "recovered", regardless of its type or settle status. Kept in
              its own section — never folded into "Транзакції у виплаті" —
              so that counter stays strictly about incoming money. */}
          {(() => {
            const obligationTxs =
              payout.transactions?.filter((tx) => isPayoutObligationTransaction(tx, payout.id)) ??
              []
            if (obligationTxs.length === 0) return null
            return (
              <div className="space-y-1.5">
                <Label className="text-xs" data-testid="payout-detail-obligations-count">
                  <Trans>Зобов’язання адміністратора ({obligationTxs.length})</Trans>
                </Label>
                {/* design-audit PR #592 (LOW): the debtor is named once, here,
                    not on every row below (see the HIGH note on the name
                    line). The verb has an object ("ці суми") and the second
                    clause an explicit subject ("вони"), so neither half is a
                    fragment. S2: the debtor is the sole admin, not the
                    company (OD-2). */}
                <p
                  className="text-[11px] text-muted-foreground"
                  data-testid="payout-detail-obligations-caption"
                >
                  <Trans>Адміністратор винен ці суми. Вони не входять до виплати вище</Trans>
                </p>
                <div className="rounded-md border border-amber-500/30 divide-y divide-amber-500/20 max-h-40 overflow-y-auto">
                  {obligationTxs.map((tx) => (
                    <div
                      key={tx.id}
                      className="flex items-center justify-between px-3 py-2 text-xs"
                      data-testid={`payout-detail-obligation-${tx.id}`}
                    >
                      <div className="flex-1 min-w-0">
                        {/* design-audit PR #592 (HIGH): the row used to read
                            "Компанія винна {Ім'я}" — measured on a real 320px
                            DOM (getBoundingClientRect): the "Компанія винна "
                            prefix alone ate ~118px of the ~118-203px this
                            column has, so the name — the one thing this row
                            exists to show — was cut before printing a single
                            letter. The direction is already said once, in the
                            section title AND the caption above; repeating it
                            per row was also pure duplication. Name-only here,
                            AND `line-clamp-2` (not `truncate`) so a long name
                            wraps instead of losing the surname to an
                            ellipsis — the list already scrolls
                            (`max-h-40 overflow-y-auto`), vertical space is
                            cheaper than a silently-hidden name. */}
                        <p
                          className="font-medium line-clamp-2 break-words"
                          data-testid={`payout-detail-obligation-name-${tx.id}`}
                        >
                          {tx.receiverName ?? t`Не вказано`}
                        </p>
                        <p className="text-muted-foreground">
                          <Trans>
                            {tx.projectName ?? t`Без проєкту`}, #{tx.id.slice(0, 6)} від{' '}
                            {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}
                          </Trans>
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-0.5">
                        <span className="tabular-nums font-medium">
                          {fmtAmount(tx.amount, tx.currency)}
                        </span>
                        <span
                          className={cn(
                            // Stryker disable next-line StringLiteral: cosmetic Tailwind
                            // badge styling — testing-library discourages asserting
                            // implementation-detail CSS classes; the badge's TEXT
                            // (i18n._(statusLabelMessage(tx.status, tx.type))) and its
                            // data-testid are both asserted directly (see the
                            // obligations-split tests).
                            'rounded-full border px-1.5 py-0 text-[9px] font-medium leading-4',
                            STATUS_COLORS[tx.status],
                          )}
                          data-testid={`payout-detail-obligation-status-${tx.id}`}
                        >
                          {i18n._(statusLabelMessage(tx.status, tx.type))}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )
          })()}

          {/* The block dates a verified transfer; a typed date counts only for a manual confirmation
              (ADMIN) and for the dev simulation. */}
          {!isPaid && (canManualConfirm || simulateMode !== 'real') && (
            <div className="space-y-1.5">
              <Label htmlFor="payout-payment-date" className="text-xs text-muted-foreground">
                <Trans>Дата виплати</Trans>
              </Label>
              <DatePickerField
                id="payout-payment-date"
                value={payoutDate}
                onChange={setPayoutDate}
                {...(payoutMinDate ? { minDate: payoutMinDate } : {})}
                {...(payoutMinDate ? { 'aria-describedby': 'payout-payment-date-helper' } : {})}
                className={cn(FIELD, 'max-lg:h-11')}
                data-testid="payout-detail-txdate"
              />
              {payoutMinDate && (
                <p id="payout-payment-date-helper" className="text-[11px] text-muted-foreground">
                  <Trans>
                    Найраніша доступна дата: {formatDate(`${payoutMinDate}T00:00:00.000Z`, locale)}.
                  </Trans>
                </p>
              )}
            </div>
          )}

          {!isPaid && canManualConfirm && needsBackdateReason && (
            <BackdateReasonField
              idPrefix="payout-payment"
              look="dialog"
              value={backdateReason}
              onChange={setBackdateReason}
              error={backdateReasonError}
            />
          )}

          {/* TX hash: the payer's input (PENDING) or read-only display (PAID).
              An ADMIN cannot pay for the payer: the manual section has its own hash. */}
          {isPaid ? (
            <div className="space-y-1.5">
              <Label className="text-xs">
                <Trans>Хеш транзакції</Trans>
              </Label>
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted/20 p-2">
                <code className="flex-1 text-xs font-mono break-all">
                  {payout.txHash ?? t`Не вказано`}
                </code>
                {payout.txHash && (
                  <a
                    href={`https://etherscan.io/tx/${payout.txHash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center justify-center text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                    aria-label={t`Відкрити в Etherscan`}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
          ) : canManualConfirm ? null : (
            <div className="space-y-1.5">
              <Label className="text-xs" htmlFor="payout-tx-hash-input">
                <Trans>Хеш транзакції</Trans>
                {SHOW_DEV_SIMULATE && (simulateMode === 'success' || simulateMode === 'error') ? (
                  <span className="text-muted-foreground">
                    {' '}
                    <Trans>(необов’язково в dev-режимі)</Trans>
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    {' '}
                    <Trans>(після оплати)</Trans>
                  </span>
                )}
              </Label>
              <Input
                id="payout-tx-hash-input"
                data-testid="payout-detail-tx-hash-input"
                value={txHash}
                onChange={(e) => setTxHash(e.target.value)}
                onBlur={checkTxHash}
                aria-invalid={txHashError ? true : undefined}
                aria-describedby={txHashError ? 'payout-tx-hash-error' : undefined}
                placeholder="0x..."
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                className={cn(FIELD_MONO, 'max-lg:h-11')}
                disabled={payMutation.isPending || onChainStatus === 'confirmed'}
              />
              {txHashError && (
                <p id="payout-tx-hash-error" className="text-[11px] text-destructive">
                  {txHashError}
                </p>
              )}
              <HashLink hash={onChainHash} />
            </div>
          )}

          {SHOW_DEV_SIMULATE && !isPaid && !canManualConfirm && (
            <div
              className="space-y-1.5 rounded-md border border-dashed border-amber-500/40 bg-amber-500/5 p-2.5"
              data-testid="payout-detail-dev-simulate"
              role="radiogroup"
              aria-label={t`Dev-режим: результат валідації`}
            >
              <Label className="text-xs flex items-center gap-1.5">
                <Settings2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                <Trans>Dev-режим: результат валідації</Trans>
              </Label>
              <div className="flex flex-col gap-1.5">
                {(
                  [
                    {
                      value: 'success' as const,
                      icon: <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />,
                      label: <Trans>Симулювати успіх</Trans>,
                    },
                    {
                      value: 'error' as const,
                      icon: <XCircle className="h-3 w-3 shrink-0" aria-hidden="true" />,
                      label: <Trans>Симулювати помилку</Trans>,
                    },
                    {
                      value: 'real' as const,
                      icon: <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />,
                      // COPY-M-fin-10: «Реальна перевірка (недоступно в dev)» read
                      // as internal jargon leaking to the operator — the honest
                      // sentence says WHAT is unavailable and WHERE.
                      label: (
                        <Trans>Перевірка в блокчейні (недоступна в тестовому середовищі)</Trans>
                      ),
                    },
                  ] as const
                ).map((opt) => {
                  const selected = simulateMode === opt.value
                  return (
                    <label
                      key={opt.value}
                      className={cn(
                        'flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs cursor-pointer transition-colors',
                        selected
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-background hover:bg-muted/40 text-muted-foreground',
                      )}
                      data-testid={`payout-detail-dev-simulate-${opt.value}`}
                    >
                      <input
                        type="radio"
                        name="payout-simulate-mode"
                        value={opt.value}
                        checked={selected}
                        onChange={() => setSimulateMode(opt.value)}
                        disabled={payMutation.isPending}
                        className="h-3 w-3 accent-primary shrink-0"
                      />
                      {opt.icon}
                      <span>{opt.label}</span>
                    </label>
                  )
                })}
              </div>
              <p className="text-[11px] text-muted-foreground">
                <Trans>
                  Доступно лише в dev-збірці. Виберіть «успіх» або «помилку», щоб розблокувати
                  «Підтвердити оплату».
                </Trans>
              </p>
            </div>
          )}

          {/* On-chain validation status block (design spec §3.5). */}
          {!isPaid && onChainStatus !== 'idle' && (
            <div
              data-testid="payout-detail-on-chain-status"
              data-status={onChainStatus}
              className="animate-in fade-in-0 slide-in-from-bottom-1 duration-200"
            >
              {onChainStatus === 'validating' && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2.5 rounded-md border border-border bg-muted/30 px-3 py-2.5"
                >
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground shrink-0" />
                  <div>
                    <p className="text-xs font-medium">
                      <Trans>Перевіряємо в блокчейні</Trans>
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      <Trans>Запит до Etherscan, займе кілька секунд</Trans>
                    </p>
                  </div>
                </div>
              )}
              {onChainStatus === 'confirmed' && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5"
                >
                  <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                  <div>
                    <p className="text-xs font-medium text-emerald-400">
                      <Trans>Транзакцію підтверджено</Trans>
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      <Trans>Виплату переведено у статус «Оплачено»</Trans>
                    </p>
                  </div>
                </div>
              )}
              {onChainStatus === 'rejected' && (
                <div
                  ref={showAlert}
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 space-y-1"
                >
                  <div className="flex items-center gap-2">
                    <XCircle className="h-4 w-4 text-destructive shrink-0" />
                    <p className="text-xs font-medium text-destructive">
                      {hashRefusal == null ? (
                        <Trans>Транзакцію не перевірено</Trans>
                      ) : (
                        <Trans>Транзакцію не прийнято</Trans>
                      )}
                    </p>
                  </div>
                  <p className="text-[11px] text-muted-foreground pl-6">
                    {payError ?? t`Не вдалося підтвердити оплату.`}
                  </p>
                  {hashRefusal && (
                    <p className="text-[11px] text-muted-foreground/60 pl-6">
                      <Trans>Перевірте хеш і спробуйте знову.</Trans>
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Manual override section — ADMIN only, hidden once the
              payout is PAID (design spec §3.7). */}
          {canManualConfirm && !isPaid && (
            <div className="space-y-3" data-testid="payout-detail-manual-section">
              <div className="relative my-1">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-border/50" />
                </div>
                <div className="relative flex justify-center">
                  <span className="bg-card px-2 text-[10px] text-muted-foreground uppercase tracking-wider">
                    <Trans>Ручне підтвердження</Trans>
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  <Trans>Спосіб виплати</Trans>
                </Label>
                <SegmentedToggle
                  size="sm"
                  value={manualMethod}
                  onChange={setManualMethod}
                  ariaLabel={t`Метод ручного підтвердження`}
                  options={MANUAL_METHODS.map((method) => ({
                    ...method,
                    label: i18n._(MANUAL_METHOD_MESSAGES[method.value]),
                  }))}
                  className="flex w-full"
                  itemClassName="flex-1"
                />
              </div>

              <div className="space-y-1">
                <Label className="text-xs" htmlFor="payout-manual-note">
                  <Trans>
                    Примітка <span className="text-muted-foreground">(необов’язково)</span>
                  </Trans>
                </Label>
                <Textarea
                  id="payout-manual-note"
                  data-testid="payout-detail-manual-note"
                  rows={2}
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder={t`Вкажіть деталі ручного підтвердження`}
                  className="text-xs resize-none"
                />
              </div>

              {manualMethod !== 'CASH' && (
                <div className="space-y-1">
                  <Label className="text-xs" htmlFor="payout-manual-tx-hash">
                    <Trans>
                      Хеш транзакції <span className="text-muted-foreground">(необов’язково)</span>
                    </Trans>
                  </Label>
                  <Input
                    id="payout-manual-tx-hash"
                    data-testid="payout-detail-manual-tx-hash"
                    value={manualTxHash}
                    onChange={(e) => setManualTxHash(e.target.value)}
                    onBlur={checkManualTxHash}
                    aria-invalid={manualTxHashError ? true : undefined}
                    aria-describedby={manualTxHashError ? 'payout-manual-tx-hash-error' : undefined}
                    placeholder="0x..."
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    autoComplete="off"
                    className={cn(FIELD_MONO, 'max-lg:h-11')}
                  />
                  {manualTxHashError && (
                    <p id="payout-manual-tx-hash-error" className="text-[11px] text-destructive">
                      {manualTxHashError}
                    </p>
                  )}
                </div>
              )}

              <WriteButton
                variant="outline"
                size="sm"
                onMouseDown={keepFieldFocus}
                onClick={submitManual}
                isPending={manualMutation.isPending}
                className="mt-1 w-full max-lg:min-h-11 pointer-coarse:h-11"
                data-testid="payout-detail-manual-submit"
              >
                <Trans>Підтвердити вручну</Trans>
              </WriteButton>
            </div>
          )}

          {/* Under the fields, not among them: a payout that was paid meanwhile has no fields. */}
          {formError && (
            <p ref={showAlert} role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}
        </>
      )}
    </div>
  )
}
