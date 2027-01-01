import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import {
  earliestSalaryPaymentDay,
  kyivToday,
  latestSettleBusinessDay,
  oldestUnexplainedDay,
  receiptMandatoryError,
  salaryPaidAmountDeviation,
  transactionAmountError,
  transactionBusinessDay,
  formatDate,
  formatMonthLabel,
} from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { FIELD, NOTES } from '@/components/finance/write-dialog-styles'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import { DatePickerField } from '@/components/ui/date-picker'
import { translateZodMessage } from '@/lib/axios-utils'
import { focusRefusedField } from '@/lib/focus-first-invalid'
import { txLinkError } from '@/lib/tx-hash'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { api } from '@/lib/axios'
import { amountInputText, parseStrictAmount } from '@/lib/utils'
import { financeApi } from '../../api'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useFormSession } from '../../hooks/useFormSession'
import { useTellWritten } from '../../hooks/useTellWritten'
import {
  ROW_WRITE_NETWORK_MODE,
  afterFailedWrite,
  isUnknownOutcome,
  trackRowWrite,
  refreshRows,
} from '../../row-writes'
import { formatTxOrCreated } from '../../utils/tx-date'
import { convertAmount, dayRateStaleTime, fmtAmount, type ExchangeRates } from '../../constants'
import {
  FundingSourceFields,
  useDefaultPayerId,
  useSelfPayer,
  type Currency,
} from './FundingSourceFields'
import { ReceiptInput, emptyReceiptState, receiptFields, type ReceiptState } from '../ReceiptInput'
import { KeptReceiptNote } from '../KeptReceiptNote'
import { BackdateReasonField } from './BackdateReasonField'
import { useRateDateNote } from './use-rate-date-note'

export function PaySalaryDialog({
  tx,
  onClose,
}: {
  tx: TransactionDto | null
  onClose: () => void
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const tellWritten = useTellWritten()
  const qc = useQueryClient()
  // account = the paying admin's id. Manager-role plan PR 7b: a MANAGER's payer defaults to
  // himself; manager finance parity (D-WEB) lets him pick an active ADMIN instead. An ADMIN's
  // payer defaults to himself too (single ADMIN, owner decision 2026-12-16); any other viewer
  // starts with '' and must pick. A hand pick always wins.
  const selfPayer = useSelfPayer()
  const defaultPayerId = useDefaultPayerId()
  const [pickedAccount, setAccount] = useState<string>('')
  const account = pickedAccount || defaultPayerId
  const [accountError, setAccountError] = useState<string | null>(null)
  // The payer may also come later, as the default of the list.
  const payerError = account ? null : accountError
  const [currency, setCurrency] = useState<Currency>('USDT')
  // task-salary-pay-amount: the amount ACTUALLY paid, in `currency`. Prefilled
  // from the rate-derived expectation and editable — see the sync effect below.
  const [amountInput, setAmountInput] = useState('')
  // Once the ADMIN types their own figure we stop overwriting it when the
  // currency changes or the rates finish loading: their number is the fact,
  // ours is only a suggestion.
  const [amountTouched, setAmountTouched] = useState(false)
  const [amountSubmitError, setAmountSubmitError] = useState<string | null>(null)
  // task-receipts-frontend: replaces the old optional "TX Hash" text input
  // (design-spec §2.3) — proof of payment is now the mandatory ReceiptInput,
  // explorer-only when the effective currency is USDT.
  const [receipt, setReceipt] = useState<ReceiptState>(emptyReceiptState())
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [payoutDate, setPayoutDate] = useState(kyivToday)
  const [backdateReason, setBackdateReason] = useState('')
  const [backdateReasonError, setBackdateReasonError] = useState<string | null>(null)
  // `selfPayer` = a MANAGER: the server refuses that far a day from them, reason or not.
  const needsBackdateReason = !selfPayer && payoutDate < oldestUnexplainedDay(kyivToday())

  // Fix round 7 (owner decision 2026-12-08): the server marks a MANAGER's row whose pay keeps the
  // receipt already on it; then there is no receipt input, no receipt rule and none is sent.
  const keepsReceipt = tx?.payKeepsReceipt === true

  // `kyivToday()`, not the browser's local/UTC day (security-review PR #578 review, MED-1): the
  // day the SERVER counts by (backlog 148).
  const todayKey = kyivToday()
  // The picker bound, hint and default all name the day the SERVER floors on
  // (`SalaryPaymentService`), through the same shared helpers, so the picker can
  // never offer a date the API refuses (FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION;
  // QA-MED-1). An ADMIN may pay a planned salary early, on the real day; a
  // MANAGER (`selfPayer`) cannot submit before the salary's own day (`tooEarly`):
  // the server refuses a future day from them.
  // `null` for an unparseable row: no bound, and no RangeError (item e).
  const earliestDay = selfPayer ? transactionBusinessDay : earliestSalaryPaymentDay
  const sourceDateKey = tx ? earliestDay(tx.txDate, tx.createdAt) : todayKey
  const tooEarly = selfPayer && todayKey < (sourceDateKey ?? todayKey)
  const earliestDayHint = sourceDateKey && (
    <p id="pay-salary-date-helper" className="text-[11px] text-muted-foreground">
      <Trans>
        Найраніша доступна дата: {formatDate(`${sourceDateKey}T00:00:00.000Z`, locale)}.
      </Trans>
    </p>
  )

  useEffect(() => {
    // item (b): max(Kyiv today, Kyiv source day) — the one shared definition.
    setPayoutDate(sourceDateKey ? latestSettleBusinessDay(sourceDateKey) : kyivToday())
  }, [tx?.id, sourceDateKey])

  // The rate of the PAYOUT day, as in the settle dialog: a backdated payment was made at that
  // day's rate, not at today's (backlog 283).
  const rateDateParam = payoutDate.replace(/-/g, '')
  const { data: rates } = useQuery<ExchangeRates>({
    queryKey: ['exchange-rate', rateDateParam],
    queryFn: () =>
      api.get<ExchangeRates>(`/finance/exchange-rate?date=${rateDateParam}`).then((r) => r.data),
    staleTime: dayRateStaleTime,
    enabled: !!tx && !!payoutDate,
  })
  const rateNote = useRateDateNote(rates, rateDateParam)

  // The obligation, re-expressed in the currency being paid. `null` while the
  // rates are loading (or if they are unusable) — the field then stays empty
  // instead of showing a confidently wrong number.
  const expectedAmount = useMemo(() => {
    if (!tx) return null
    return convertAmount(tx.amount, tx.currency, currency, rates)
  }, [tx, currency, rates])

  // Prefill / re-prefill with the rate-derived expectation until the ADMIN
  // edits the field themselves. Before the screen is drawn: the two never differ on it by themselves.
  useLayoutEffect(() => {
    if (amountTouched) return
    // The amount changed, so an earlier "no rate" refusal is out of date.
    setAmountSubmitError(null)
    // No rate: empty, not the figure left from another currency (40 000 UAH would be paid as USDT).
    setAmountInput(expectedAmount === null ? '' : amountInputText(expectedAmount, locale))
  }, [expectedAmount, amountTouched, locale])

  // `parseStrictAmount`, NOT `parseFloat`: «1,000» (1000 or 1?) is NaN here and the field asks
  // which one, while `parseFloat` would quietly pay a thousandth of the salary.
  const parsedPaidAmount = parseStrictAmount(amountInput)
  const hasAmountInput = amountInput.trim() !== ''
  // Live validity of what is typed — `transactionAmountError` is the SAME
  // function `paySalarySchema.paidAmount` and the service re-check run, so the
  // three cannot disagree about what is accepted or about what the user reads.
  // That includes the MED-1 floor: an amount `numeric(18,6)` could not store
  // without loss (`1e-7` → `0.000000`) is refused here too, inline, instead of
  // coming back as a 400. Silent while the field is empty — an error before the
  // first keystroke is noise, and `handleSubmit` covers the empty case.
  const liveAmountError = !hasAmountInput
    ? null
    : translateZodMessage(transactionAmountError(parsedPaidAmount))
  const amountError = liveAmountError ?? amountSubmitError

  // task-salary-pay-amount (AC5): a WARNING, never a block. The owner may settle
  // at their own bank's rate, and the payment closes the obligation in full
  // either way — which is exactly why «300» typed instead of «30 000» would
  // otherwise close it silently.
  const deviation =
    !liveAmountError && hasAmountInput && expectedAmount !== null
      ? salaryPaidAmountDeviation(parsedPaidAmount, expectedAmount)
      : null

  function resetState() {
    setAccount('')
    setAccountError(null)
    setCurrency('USDT')
    setAmountInput('')
    setAmountTouched(false)
    setAmountSubmitError(null)
    setReceipt(emptyReceiptState())
    setReceiptError(null)
    setNotes('')
    setPayoutDate(kyivToday())
    setBackdateReason('')
    setBackdateReasonError(null)
  }

  const mutation = useOneAtATime(
    useMutation({
      // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
      networkMode: ROW_WRITE_NETWORK_MODE,
      mutationFn: (sent: Attempt) =>
        trackRowWrite(sent.tx, () => financeApi.paySalary(sent.tx.id, sent.payload), {
          form: { action: 'salary', rows: [sent.tx], isCurrent: sent.isCurrent },
        }),
      // §9.2 unknown outcome: close without a toast; the row carries the marker.
      onError: (err, sent) => afterFailedWrite(err, qc, sent.isCurrent, handleClose),
      onSuccess: (_data, sent) => {
        tellWritten('salaryPaid', sent.tx, {
          amount: sent.payload.paidAmount,
          currency: sent.payload.currency,
        })
        refreshRows(qc)
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
        if (sent.isCurrent()) handleClose()
      },
    }),
  )
  // QA-LOW-4 (PR 7b fix round 5): the next row must not open with this row's server error.
  const startWrite = useFormSession(tx?.id, mutation.reset)

  /** One submit, frozen: what is sent and whose it is, whatever the form shows when it ends. */
  type Attempt = {
    tx: TransactionDto
    payload: Parameters<typeof financeApi.paySalary>[1] & { paidAmount: number }
    isCurrent: () => boolean
  }
  function freezeAttempt(row: TransactionDto): Attempt {
    // task-salary-pay-flow: the payer + currency are chosen HERE — always
    // ADMIN_PERSONAL, payerAdminId = the picked admin, in the chosen currency (any).
    // task-salary-pay-amount: `paidAmount` is the figure that lands on the row
    // (the FACT of the payment); the backend snapshots the obligation it
    // settles into originalAmount / originalCurrency / exchangeRate.
    return {
      tx: row,
      isCurrent: startWrite(),
      payload: {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: account,
        currency,
        paidAmount: parsedPaidAmount,
        txDate: payoutDate,
        ...(needsBackdateReason && { backdateReason: backdateReason.trim() }),
        ...(keepsReceipt ? {} : receiptFields(receipt)),
        notes: notes || null,
      },
    }
  }

  function handleClose() {
    onClose()
    resetState()
  }

  function selectAccount(value: string) {
    setAccount(value)
    setAccountError(null)
  }

  // task-receipts-frontend: client-side gate (mirrors CreateTransactionDialog) —
  // blocks mutation.mutate() when the receipt is missing/invalid, delegating
  // the rule to the SAME shared function the backend refine uses.
  function handleSubmit() {
    const fields = receiptFields(receipt)
    // Both gates are evaluated INDEPENDENTLY and both errors surface at once —
    // no early return between them. Ordering them would mean the receipt error
    // could only appear once the amount happened to be valid, making one
    // required field's feedback depend on another's timing (the amount is
    // prefilled asynchronously). The user sees everything that is wrong.
    //
    // task-salary-pay-amount: the deviation WARNING is deliberately NOT
    // consulted here — it must never block a payment.
    const receiptErr = keepsReceipt
      ? null
      : (txLinkError(fields.receiptExternalUrl, currency === 'USDT') ??
        receiptMandatoryError(fields, currency))
    // fix-round 1 (CR-M-1 sweep): `receiptErr` is now a `zod.<CODE>` key —
    // translate before rendering (this dialog already imports
    // `translateZodMessage` for `transactionAmountError` above; same fix).
    //
    // fix-round 2 (CI-5/CR-H-2): unconditional, not `if (receiptErr) setReceiptError(...)`
    // — the OLD guarded form left a STALE error on screen if the receipt
    // became valid through something OTHER than editing the receipt fields
    // themselves (e.g. switching the payer account/currency changes which
    // rule `currency` applies, without touching `receipt`) and the
    // admin clicked submit again: `receiptErr` would be `null` here, the old
    // `if` skipped the call entirely, and whatever text was set on the
    // PREVIOUS failed attempt kept rendering even though the receipt now
    // passes. Always resolving to either the translated error or `null`
    // keeps this state in sync with the CURRENT validity on every submit
    // attempt, not just the ones that fail.
    setReceiptError(receiptErr ? (translateZodMessage(receiptErr) ?? receiptErr) : null)
    if (!hasAmountInput) {
      setAmountSubmitError(
        expectedAmount === null
          ? t`Вкажіть суму виплати: курсу валют зараз немає, тому її не розраховано.`
          : t`Вкажіть суму виплати`,
      )
    }
    // No payer picked (a viewer with no default payer): never send a request without one.
    if (!account) setAccountError(t`Виберіть рахунок, з якого оплачено`)
    const lacksReason = needsBackdateReason && !backdateReason.trim()
    if (lacksReason) setBackdateReasonError(t`Вкажіть, чому дата така давня`)
    if (!tx || !account || !hasAmountInput || liveAmountError || receiptErr || lacksReason) {
      focusRefusedField()
      return
    }
    mutation.mutate(freezeAttempt(tx))
  }

  const error =
    mutation.error instanceof Error && !isUnknownOutcome(mutation.error)
      ? mutation.error.message
      : null

  if (!tx) return null

  // Whether a conversion is actually in play — drives the "calculated at the rate" row
  // (AC1: the amount due in the chosen currency; the rate itself, of the same day, is
  // rendered by AmountCurrencyInput's own hint below). Compared on the FIGURE, not on the
  // currency code: paying a USD obligation in USDT is a 1:1 relabel, and a row
  // announcing «500 USD = 500 USDT» is noise, not information.
  const isConverted =
    expectedAmount !== null && Math.abs(expectedAmount - parseFloat(tx.amount)) > 0.005

  return (
    <Dialog
      open={!!tx}
      onOpenChange={(v) => {
        if (!v) handleClose()
      }}
    >
      <CrmDialogContent quietStart maxWidth="sm:max-w-md" data-testid="pay-salary-dialog">
        <CrmDialogHeader>
          <DialogTitle>
            <Trans>Виплатити зарплату</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Виплата зарплати</Trans>
          </DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody className="space-y-4 pb-4">
          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1 text-sm">
            {tx.receiverName && (
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground shrink-0">
                  <Trans>Отримувач</Trans>
                </span>
                <span className="font-medium text-right break-words">{tx.receiverName}</span>
              </div>
            )}
            {/* task-salary-pay-amount: this row is the OBLIGATION — what is owed,
                in the currency it was created in. It stays visible next to the
                editable payment amount below so the two are never confused, and
                it is what the backend preserves in original_amount /
                original_currency once the payment lands. */}
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground shrink-0">
                <Trans>До виплати</Trans>
              </span>
              <span
                className="font-medium tabular-nums text-right"
                data-testid="pay-salary-obligation"
              >
                {fmtAmount(tx.amount, tx.currency)}
              </span>
            </div>
            {tx.salaryMonth && (
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground shrink-0">
                  <Trans>Місяць</Trans>
                </span>
                <span className="font-medium text-right">
                  {formatMonthLabel(tx.salaryMonth, locale)}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground shrink-0">
                <Trans>Дата</Trans>
              </span>
              <span className="font-medium text-right">
                {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pay-salary-date" className="text-xs text-muted-foreground">
              <Trans>Дата виплати</Trans>
            </Label>
            <DatePickerField
              id="pay-salary-date"
              value={payoutDate}
              onChange={(day) => {
                setPayoutDate(day)
                setBackdateReasonError(null)
                // The server may have refused the old day.
                if (mutation.isError) mutation.reset()
              }}
              {...(sourceDateKey ? { minDate: sourceDateKey } : {})}
              maxDate={sourceDateKey ? latestSettleBusinessDay(sourceDateKey) : todayKey}
              {...(sourceDateKey ? { 'aria-describedby': 'pay-salary-date-helper' } : {})}
              className={FIELD}
              data-testid="pay-salary-txdate"
            />
            {!tooEarly && earliestDayHint}
            {isConverted && rateNote && (
              <p
                className="text-[11px] text-muted-foreground"
                data-testid="pay-salary-rate-date-note"
              >
                {rateNote}
              </p>
            )}
          </div>
          {needsBackdateReason && (
            <BackdateReasonField
              idPrefix="pay-salary"
              look="dialog"
              value={backdateReason}
              onChange={(reason) => {
                setBackdateReason(reason)
                setBackdateReasonError(null)
              }}
              error={backdateReasonError}
            />
          )}

          {/* task-senior-settle-owner: account selection is the shared
          FundingSourceFields (same UI as SettleSeniorPayoutDialog). The parent
          owns the funding semantics (ADMIN_PERSONAL → payerAdminId = the selected payer).
          task-salary-pay-amount: `hideCurrency` — the currency picker now lives
          in the AmountCurrencyInput below, so the amount and the currency it is
          denominated in sit together and share ONE conversion hint instead of
          being two unrelated controls. */}
          <FundingSourceFields
            account={account}
            onSelectAccount={selectAccount}
            enabled={!!tx}
            testIdPrefix="pay-salary"
            hideCurrency
            selfPayer={selfPayer}
            isInvalid={payerError !== null}
          />
          {payerError && (
            <p
              role="alert"
              className="text-[11px] text-destructive"
              data-testid="pay-salary-account-error"
            >
              {payerError}
            </p>
          )}

          {/* task-salary-pay-amount (AC1 + AC2). The SHARED money input — it owns
              the numeric parsing (including the decimal-separator handling being
              fixed for every money field at once in PR #481), the currency
              picker and the «≈ $X USD · 1 USD = NN UAH» conversion hint. No
              second amount input and no second parser: whatever that component
              accepts, this field accepts.
              The wrapper testid targets the inner <input> without depending on
              its `type` (which PR #481 flips number→text). */}
          <div data-testid="pay-salary-amount-field">
            <AmountCurrencyInput
              amount={amountInput}
              currency={currency}
              onAmountChange={(v) => {
                setAmountTouched(true)
                setAmountSubmitError(null)
                setAmountInput(v)
              }}
              onCurrencyChange={(v) => {
                setCurrency(v)
                setReceiptError(null)
              }}
              // Stryker disable next-line StringLiteral: label passed to `AmountCurrencyInput`, not independently asserted by this file's tests (they target the input by testid `pay-salary-amount-field`).
              label={t`Сума виплати`}
              error={amountError ?? undefined}
              errorTestId="pay-salary-amount-error"
              rateDay={payoutDate}
            />
          </div>

          {/* AC1: the amount due in the chosen currency, spelled out, with a way
              back to it after a manual edit. Only meaningful when a conversion
              actually happened. */}
          {isConverted && expectedAmount !== null && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs">
              <span className="text-muted-foreground shrink-0">
                <Trans>Розрахунок за курсом НБУ</Trans>
              </span>
              <div className="flex items-center gap-2">
                <span
                  className="font-medium tabular-nums text-right"
                  data-testid="pay-salary-expected-amount"
                >
                  {fmtAmount(expectedAmount.toFixed(2), currency)}
                </span>
                {amountInput !== amountInputText(expectedAmount, locale) && (
                  <button
                    type="button"
                    className="min-h-6 shrink-0 text-primary underline-offset-2 hover:underline pointer-coarse:min-h-11 pointer-coarse:px-2"
                    onClick={() => {
                      setAmountTouched(false)
                      setAmountSubmitError(null)
                      setAmountInput(amountInputText(expectedAmount, locale))
                    }}
                    data-testid="pay-salary-reset-amount"
                  >
                    <Trans>підставити</Trans>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* AC5: warns, never blocks — the "mark as paid" button stays enabled. */}
          {deviation !== null && expectedAmount !== null && (
            <div
              className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-400"
              data-testid="pay-salary-amount-warning"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
              <span>
                <Trans>
                  Сума відрізняється від розрахунку за курсом на {Math.round(deviation * 100)}% (
                  {fmtAmount(expectedAmount.toFixed(2), currency)}). Перевірте, чи все правильно:
                  зарплата буде закрита повністю на введену суму.
                </Trans>
              </span>
            </div>
          )}

          {/* task-receipts-frontend: mandatory proof of payment (design-spec §3.2),
              replaces the old optional TX Hash text field. Explorer-only when
              the currency is USDT (the default until the currency is switched). */}
          {keepsReceipt ? (
            <KeptReceiptNote testId="pay-salary-receipt-kept" />
          ) : (
            <div className="space-y-1.5">
              <ReceiptInput
                state={receipt}
                onChange={(s) => {
                  setReceipt(s)
                  setReceiptError(null)
                }}
                // Stryker disable next-line StringLiteral: label override passed to `ReceiptInput`, which has its own default pinned by that component's own tests — this override string is not independently asserted here.
                label={t`Чек / підтвердження *`}
                explorerOnly={currency === 'USDT'}
                transactionId={tx.id}
                error={receiptError ?? undefined}
                errorTestId="pay-salary-error-receipt"
              />
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="pay-salary-notes" className="text-xs text-muted-foreground">
              <Trans>Примітки</Trans>
            </Label>
            <Textarea
              id="pay-salary-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              // Stryker disable next-line StringLiteral: cosmetic placeholder text, not asserted by any test in this suite (the field is optional and never validated).
              placeholder={t`Додаткова інформація`}
              rows={2}
              className={NOTES}
              data-testid="pay-salary-notes"
            />
          </div>
        </CrmDialogBody>

        {/* QA-LOW-8 (fix round 7): outside the scrolling body, beside the submit button, so the
            server's answer is in view however far down the form runs. */}
        {error && (
          <p
            role="alert"
            className="shrink-0 px-6 py-3 text-xs text-destructive"
            data-testid="pay-salary-error"
          >
            {error}
          </p>
        )}

        {/* Beside the button it blocks, not in the scrolling body. */}
        {tooEarly && <div className="shrink-0 px-6 py-3">{earliestDayHint}</div>}

        <WriteDialogFooter>
          <Button variant="outline" onClick={handleClose} data-testid="pay-salary-cancel">
            <Trans>Скасувати</Trans>
          </Button>
          <WriteButton
            onClick={handleSubmit}
            isPending={mutation.isPending}
            disabled={tooEarly}
            {...(tooEarly ? { 'aria-describedby': 'pay-salary-date-helper' } : {})}
            data-testid="pay-salary-submit"
          >
            {t`Позначити як оплачено`}
          </WriteButton>
        </WriteDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
