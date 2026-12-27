import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import {
  BACKDATE_LIMIT_DAYS,
  latestSettleBusinessDay,
  oldestBackdateDay,
  receiptMandatoryError,
  transactionBusinessDay,
} from '@crm/shared'
import { useAuth } from '@/context/auth'
import { Button } from '@/components/ui/button'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import { FIELD } from '@/components/finance/write-dialog-styles'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { DatePickerField } from '@/components/ui/date-picker'
import { api } from '@/lib/axios'
import { translateZodMessage, getApiErrorMessage } from '@/lib/axios-utils'
import { focusRefusedField } from '@/lib/focus-first-invalid'
import { txLinkError } from '@/lib/tx-hash'
import { useLocale } from '@/lib/i18n'
import { amountInputText } from '@/lib/utils'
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
import { settlementSplit } from '../../cascade-preview'
import { formatTxOrCreated } from '../../utils/tx-date'
import { fmtAmount, fmtYyyymmdd, convertAmount, type ExchangeRates } from '../../constants'
import {
  FundingSourceFields,
  useDefaultPayerId,
  useSelfPayer,
  type Currency,
} from './FundingSourceFields'
import { ReceiptInput, emptyReceiptState, receiptFields, type ReceiptState } from '../ReceiptInput'
import { KeptReceiptNote } from '../KeptReceiptNote'

/**
 * task-i18n-stage3d-pr4 (COPY-M-fin-7 — dedup with `usePayoutPaymentForm.ts`'s
 * own former copy of this same extractor). Both files now go through the
 * catalog-backed `getApiErrorMessage` (`@/lib/axios-utils`) — priority:
 * API-error envelope → backend `response.data.message` → axios's own
 * `.message` → the catalog's translated «Сталася помилка» fallback — instead
 * of two independently-maintained local copies whose fallback text could
 * (and did) drift.
 */

/**
 * task-senior-settle-owner: pay a senior IOU (SENIOR_PENDING_PAYOUT row) using
 * the SAME funding selection as a SALARY. ADMIN opens this from the
 * row «Выплатить» button and picks which admin's personal account funds the payout:
 * always ADMIN_PERSONAL, payerAdminId = that admin. An ADMIN and a MANAGER default to
 * themselves (single ADMIN, owner decision 2026-12-16); any other viewer must pick a payer
 * before submit.
 *
 * task-remove-settle-currency (2026-07): a SENIOR settle still has no currency
 * choice — every senior obligation is denominated in USDT (see
 * transactions.service.ts createIous) and the label was purely cosmetic
 * (USD/USDT are treated 1:1 downstream). The backend defaults the funding
 * currency to the obligation's own currency when the payload omits one (see
 * pending-settlement.service.ts), so the SENIOR branch of this dialog simply
 * never sends it.
 *
 * task-drop-payout-currency (2026-08): a DROP settle IS different — the owner
 * asked for the payout to be settleable in any of USDT/USD/UAH/EUR. The
 * amount field stays fully DISABLED (it only shows the server-computed
 * conversion — there is nothing to type), but the currency `<Select>` is
 * active for that branch. See the amount-conversion block in
 * `pending-settlement.service.ts`'s `settleByAdmin` for how the actual
 * figure is derived — never client-supplied, there is nothing to trust or
 * distrust with the field disabled.
 *
 * Mirrors PaySalaryDialog (shares FundingSourceFields, with `hideCurrency` —
 * both dialogs keep FundingSourceFields' OWN currency Select hidden and use
 * their own `AmountCurrencyInput` block instead, same as PaySalaryDialog).
 * The settle body is just the funding choice (+ currency for a DROP settle)
 * — the obligation/amount live server-side, resolved by the source
 * (SENIOR_PENDING_PAYOUT / DROP_PENDING_PAYOUT) transaction id.
 *
 * settle-drop-btn: this dialog is REUSED as-is for DROP_PENDING_PAYOUT rows —
 * the backend settle-admin cascade is generic (ADR D5, branches on the source
 * transaction's type), so only the recipient-facing copy (title / description /
 * success toast) AND the currency picker (drop-only, see above) adapt to
 * «дропу» below. Everything else (funding picker, mutation, invalidations)
 * is identical for both row types.
 *
 */
export function SettleSeniorPayoutDialog({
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
  // himself (also after the per-row reset to '' below); manager finance parity (D-WEB) lets
  // him pick an active ADMIN instead. An ADMIN's payer defaults to himself the same way (single
  // ADMIN, owner decision 2026-12-16); any other viewer starts with '' and must pick.
  const selfPayer = useSelfPayer()
  const defaultPayerId = useDefaultPayerId()
  const isManager = useAuth().user?.role === 'MANAGER'
  // Stryker disable next-line StringLiteral: this literal is unobservable — the per-row reset effect below (keyed on tx?.id) synchronously overwrites it to '' on EVERY mount before any render is visible to a consumer/test (the dialog never renders without a tx); same reasoning as the currency useState default below
  const [pickedAccount, setAccount] = useState<string>('')
  const account = pickedAccount || defaultPayerId
  // task-drop-payout-currency: the DROP payout's currency (SENIOR unaffected
  // — its `<AmountCurrencyInput>` block never renders, see below). Defaults
  // to the obligation's own currency (see the reset effect keyed on tx.id).
  // Stryker disable next-line StringLiteral: this literal is unobservable — the reset effect below (keyed on tx?.id) synchronously overwrites it to tx.currency on EVERY mount before any render is visible to a consumer/test (the dialog never renders without a tx); see the identical reasoning at resetState's `setCurrency('USDT')`
  const [currency, setCurrency] = useState<Currency>('USDT')
  // task-receipts-frontend: mandatory proof of payment (design-spec §3.3) —
  // this dialog had NO receipt/hash field at all before; explorer-only while
  // the effective currency is USDT (always true for SENIOR — a settle
  // obligation stays USDT there, task-remove-settle-currency — and true for
  // the DROP default before the owner switches currency).
  const [receipt, setReceipt] = useState<ReceiptState>(emptyReceiptState())
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  // The payer may also come later, as the default of the list.
  const payerError = account ? null : accountError
  // Business date of the settlement. DROP uses it for both the NBU-rate day
  // and the row's txDate; SENIOR uses it as the row's txDate. Both default to
  // the source transaction's effective business date.
  // Stryker disable next-line StringLiteral: unobservable for the SAME reason as the useState default above — the mount-sync effect below (keyed on tx?.id) synchronously overwrites this to settleMinDate on EVERY mount before any render is visible to a consumer/test (the dialog never renders without a tx)
  const [txDate, setTxDate] = useState<string>('')

  // settle-drop-btn: only the copy below depends on this — the mutation body /
  // funding logic is identical for both SENIOR_PENDING_PAYOUT and
  // DROP_PENDING_PAYOUT source rows.
  const isDropPayout = tx?.type === 'DROP_PENDING_PAYOUT'
  // Owner decision (fix round 7, SO-2): a MANAGER settles an IOU that already carries a receipt
  // he did not bind without a new one; the server keeps that receipt on the row unchanged.
  const keepsReceipt = tx?.payKeepsReceipt === true
  // task-i18n-stage3d-pr4 (COPY-H-fin-1): this dialog SETTLES a pending IOU
  // (SENIOR_PENDING_PAYOUT/DROP_PENDING_PAYOUT → SENIOR_PAID/PAYOUT_DROP) —
  // the glossary's «розрахунок» (settle), never «виплата» (reserved for the
  // OPPOSITE direction, the senior paying the company). Same wording family
  // as `TYPE_LABEL_MESSAGES.SENIOR_PAID` in `constants.ts`.
  const dialogTitle = isDropPayout ? t`Розрахунок із дропом` : t`Розрахунок із сеньйором`
  const dialogDescription = isDropPayout
    ? t`Розрахунок за частку дропа`
    : t`Розрахунок за частку сеньйора`

  // task-drop-payout-currency (owner addendum, 2026-08): the rate is fetched
  // AS OF the SELECTED date, not always today — mirrors
  // CreateTransactionDialog's `rateDateParam` pattern byte-for-byte (date
  // with dashes → NBU's own "YYYYMMDD" query param). `staleTime` 24h is safe
  // for BOTH a past date (a historical rate never changes) and today's date
  // (today's rate is quoted once published and does not change intraday) —
  // was already the pre-existing assumption for the "always today" query
  // this replaces. Only fetched for a DROP payout (a SENIOR settle never
  // shows the currency-conversion field, and never sends a date either).
  //
  // LOW (security-review PR #521 round 1, superseded by the date picker
  // above): the previous "always today, captured once per render" gap (a
  // tab left open across midnight showing a stale preview) no longer
  // applies the same way — the query key is now the EXPLICITLY selected
  // date, not an implicit "now" recomputed only on re-render. It remains
  // true, as before, that the server NEVER trusts this client-side preview
  // (the amount field is disabled) and always recomputes from its own fresh
  // `NbuCurrencyService.getRates(selectedDate)` call at settle time — the
  // worst case is still a stale ON-SCREEN preview, corrected the moment the
  // mutation resolves, never a wrong payout.
  // CR-809-H-1 = SR-809-M-2 — the picker's two bounds, as ONE pair of values so
  // they cannot disagree with each other or with the server.
  //
  // `settleMinDate` is the source row's own business day: a settlement never
  // predates the thing it settles (`PendingSettlementService` enforces the same).
  // `maxSettleDate` is that day clamped UP against today, mirroring the service's
  // `selected <= max(kyivToday(), sourceDate)`. A bare `kyivToday()` here used to
  // fall BELOW `settleMinDate` whenever the source row was future-dated, and a
  // picker with `min > max` offers no selectable day at all — which is how a
  // future-dated source became unsettleable through the UI.
  // Backlog 338: the business day is `transactionBusinessDay` — the `txDate`
  // day, or the KYIV day of `createdAt` for a NULL-`txDate` row — the same
  // helper the server floor calls, so the picker never offers a refused day.
  // '' when there is no row or its date is unparseable (no bound, no throw).
  const settleMinDate = (tx && transactionBusinessDay(tx.txDate, tx.createdAt)) ?? ''
  // CR-M-4: the SAME function the server bound calls, so the picker cannot
  // disagree with what `PendingSettlementService` will accept. This was hand-
  // written here and again in the service — one rule, two copies, two separate
  // Stryker proofs. The proof now lives on the helper, once.
  const maxSettleDate = latestSettleBusinessDay(settleMinDate)
  // A MANAGER may not go back further than the backdate window, whatever the row's day is (541).
  const firstSettleDay = [
    settleMinDate,
    isManager ? oldestBackdateDay(BACKDATE_LIMIT_DAYS) : '',
  ].sort()[1]!

  const rateDateParam = txDate.replace(/-/g, '')
  const { data: rates } = useQuery<ExchangeRates>({
    // The `'exchange-rate'` label's exact text is functionally inert — it
    // exists only so this query never collides with an unrelated
    // react-query cache entry; nothing in this component (or
    // AmountCurrencyInput's own, separately-keyed 'exchange-rate' query)
    // reads or compares the string itself. `rateDateParam` is the part that
    // actually has to change for a refetch to fire on a new date, and IS
    // covered (see the rerender test asserting a NEW `?date=` fetch fires).
    // Stryker disable next-line StringLiteral: the literal's exact text is unobservable — see the comment above; react-query only needs it to be STABLE and distinct from unrelated queries, not any particular string
    queryKey: ['exchange-rate', rateDateParam],
    queryFn: () =>
      api.get<ExchangeRates>(`/finance/exchange-rate?date=${rateDateParam}`).then((r) => r.data),
    // Stryker disable next-line ArithmeticOperator: cache-freshness WINDOW (24h) — affects only whether a background refetch happens after a long-idle tab, not any single-render output a unit test observes; same untested-by-design shape as the identical literal in PaySalaryDialog.tsx and amount-currency-input.tsx (pre-existing, not part of this diff)
    staleTime: 1000 * 60 * 60 * 24,
    enabled: !!tx && isDropPayout && !!txDate,
  })

  // security-review PR #521 round 3 (owner addendum): the operator sees
  // WHICH day's rate is actually behind the preview, whenever it differs
  // from the requested date — the same graceful holiday/weekend fallback
  // `PendingSettlementService` accepts server-side (see `rates.rateDate` in
  // nbu-currency.service.ts). Shown BEFORE submit, next to the amount.
  //
  // Precomputed as the full STRING (not just a boolean) — rather than an
  // inline `{rateDateDiffers && rates?.rateDate && (<p>…</p>)}` in the JSX
  // below — for two reasons: (1) early returns give TS a single, genuine
  // narrowing point for `rates.rateDate` (no REDUNDANT second `?.` needed,
  // unlike a chained `&&` condition would require); (2) any Stryker
  // suppression this needs can be a plain `//` comment here — JSX children
  // only support `{/* */}` block comments, which Stryker's "disable
  // next-line" scanner does not recognise.
  const rateDateNote = ((): string | null => {
    // `rates` is genuinely `undefined` on every render before the query
    // resolves — this `?.` is a REAL defensive check, not a redundant one:
    // removing it would throw on that (extremely common — every DROP
    // dialog mount goes through it) render pass.
    if (!rates?.rateDate) return null
    // TS narrows `rates.rateDate` to `string` for the rest of this closure
    // from the guard above — no further `?.` needed anywhere below.
    if (rates.rateDate === rateDateParam) return null
    return t`На ${fmtYyyymmdd(rateDateParam)} курс НБУ недоступний, застосовано курс за ${fmtYyyymmdd(rates.rateDate)}`
  })()

  // The obligation, re-expressed in the currency being paid. `null` while the
  // rates are loading (or unusable) — the amount field then stays empty
  // instead of showing a confidently wrong number. Equal to the obligation
  // amount, unconverted, when `currency` is the obligation's own
  // currency (AC2 — no recalculation when the currency is unchanged).
  // task-cascade-preview-ui (task 5): the accumulator this row already carries,
  // or `null` on the overwhelming majority of rows that carry none.
  const settlement = useMemo(() => (tx ? settlementSplit(tx) : null), [tx])

  const expectedAmount = useMemo(() => {
    if (!tx) return null
    // What the settle will ACTUALLY move — `remainingOwed` on the server, i.e.
    // the obligation minus what has already been paid against it. Converting
    // the FULL obligation here pre-filled the (disabled) amount field with a
    // figure the server would not pay; on a first settle there is no
    // accumulator and this is the obligation itself, unchanged.
    //
    // `remaining === null` means the accumulator is in another unit and the
    // difference cannot be computed honestly — the field then stays empty
    // rather than showing a confidently wrong number, exactly as it already
    // does while the rates are loading.
    const owedNow = settlement ? settlement.remaining : Number(tx.amount)
    // Stryker disable next-line ConditionalExpression: reachable ONLY on a DROP settle whose accumulator is in another currency — the branch feeds the disabled amount field, which is not rendered at all for a SENIOR settle, and the summary half of the same `null` (the «К доплате сейчас» dash) IS asserted by SR-5
    if (owedNow === null) return null
    return convertAmount(owedNow, tx.currency, currency, rates)
  }, [tx, settlement, currency, rates])

  function resetState() {
    // Stryker disable next-line StringLiteral: unobservable for the SAME reason as the `setCurrency('USDT')` suppression right below — resetState only ever runs right before onClose (tx→null, nothing renders) or right before a NEW tx mounts/rerenders in, and in EITHER case the per-row reset effect (keyed on tx?.id) overwrites this value before any consumer can read it
    setAccount('')
    // Stryker disable next-line StringLiteral: unobservable for the SAME reason as the useState default above — resetState only ever runs right before onClose (tx→null, nothing renders) or right before a NEW tx mounts/rerenders in, and in EITHER case the mount-sync effect (keyed on tx?.id) overwrites this value before any consumer can read it
    setCurrency('USDT')
    setTxDate('')
    setReceipt(emptyReceiptState())
    setReceiptError(null)
    setAccountError(null)
  }

  // Every NEW row starts with no payer picked — an explicit admin pick is required per
  // settlement, never a pick left over from another row. Keyed on tx identity only:
  // re-running on every render would fight the user's own pick.
  useEffect(() => {
    setAccount('')
  }, [tx?.id])

  // task-drop-payout-currency (AC2 default): every time the dialog opens for
  // a NEW tx, the currency picker starts at the OBLIGATION's own currency —
  // «по умолчанию — валюта обязательства», never a stale pick left over from
  // a previously settled row.
  useEffect(() => {
    if (tx) setCurrency(tx.currency as Currency)
  }, [tx?.id])

  // task-drop-payout-currency (owner addendum): every time the dialog opens
  // for a NEW tx, the date picker starts at the OBLIGATION's own creation
  // date ("default: the creation date"), never a stale pick left over from a
  // previously settled row. It is `firstSettleDay` — the first day the server takes
  // (pending-settlement.service.ts), so an untouched picker always passes it.
  // No `tx` guard: without a row nothing renders.
  useEffect(() => {
    setTxDate(firstSettleDay)
  }, [tx?.id])

  function selectAccount(value: string) {
    setAccount(value)
    setAccountError(null)
  }

  const mutation = useOneAtATime(
    useMutation({
      // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
      networkMode: ROW_WRITE_NETWORK_MODE,
      mutationFn: (sent: Attempt) =>
        trackRowWrite(
          sent.tx,
          () => financeApi.settleSeniorPayoutFromTransaction(sent.tx.id, sent.payload),
          { form: { action: 'settle', rows: [sent.tx], isCurrent: sent.isCurrent } },
        ),
      onSuccess: (data, sent) => {
        // security-review PR #521 round 3 (LOW-2): a DROP settle names the amount the SERVER
        // recorded. The amount field is disabled, so this message is the operator's only
        // confirmation of what was paid (a rate fallback may resolve between preview and submit).
        const paid = sent.isDropPayout ? data.created?.[0] : undefined
        if (sent.owed === 0) tellWritten('closedUnpaid', sent.tx, null)
        else
          tellWritten(
            'settled',
            sent.tx,
            paid ?? (sent.owed === null ? null : { ...sent.tx, amount: sent.owed }),
          )
        // Invalidate everything the settlement touches: the transactions list (the
        // row flips + a new SENIOR_INCOME appears), profile feeds, the summary,
        // and the auto-generated invoice list.
        refreshRows(qc)
        void qc.invalidateQueries({ queryKey: ['profile-transactions'] })
        void qc.invalidateQueries({ queryKey: ['pending-obligations'] })
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
        void qc.invalidateQueries({ queryKey: ['invoices'] })
        if (sent.isCurrent()) handleClose()
      },
      // §9.2 unknown outcome: close without a toast; the row carries the marker. A definite failure
      // shows inline (`settle-senior-error`), not as a toast too.
      onError: (err, sent) => afterFailedWrite(err, qc, sent.isCurrent, handleClose),
    }),
  )

  // QA-LOW-2 (PR #1603 fix round 9): no row opens with another's server error, nor with its own
  // from before a close. A close sets no row and a switch another, so this one reset covers both
  // (fix round 10, SO9 SO-2: the reset `resetState` also made is dropped).
  const startWrite = useFormSession(tx?.id, mutation.reset)

  function handleClose() {
    onClose()
    resetState()
  }

  /** One submit, frozen: what is sent and whose it is, whatever the form shows when it ends. */
  type Attempt = {
    tx: TransactionDto
    payload: Parameters<typeof financeApi.settleSeniorPayoutFromTransaction>[1]
    isCurrent: () => boolean
    isDropPayout: boolean
    /** What was left to pay; `null` when the accumulator is in another unit. */
    owed: number | null
  }
  function freezeAttempt(row: TransactionDto): Attempt {
    // The payer is chosen HERE (mirrors PaySalaryDialog): always ADMIN_PERSONAL,
    // payerAdminId = the picked admin.
    // task-remove-settle-currency: a SENIOR settle sends no `currency` field
    // — the backend defaults it to the obligation's own currency (USDT).
    // task-drop-payout-currency: a DROP settle DOES send one — the amount
    // that lands on the row is computed server-side from it (never trusted
    // from the client; the field above is fully disabled, so there is
    // nothing to trust in the first place).
    // task-drop-payout-currency (owner addendum): `txDate` — the operator-
    // selected date this settlement is recorded as of (governs both the
    // rate applied and the flipped row's `txDate`; see
    // pending-settlement.service.ts). DROP-only, mirroring `currency`
    // above — a SENIOR settle sends neither.
    return {
      tx: row,
      isCurrent: startWrite(),
      isDropPayout,
      owed: settlement ? settlement.remaining : Number(row.amount),
      payload: {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: account,
        ...(isDropPayout ? { currency } : {}),
        txDate,
        ...(keepsReceipt ? {} : receiptFields(receipt)),
      },
    }
  }

  // task-receipts-frontend: client-side gate (mirrors PaySalaryDialog) —
  // blocks mutation.mutate() when the receipt is missing/invalid, delegating
  // the rule to the SAME shared function the backend refine uses.
  // task-remove-settle-currency / task-drop-payout-currency: `currency`
  // is the obligation's own (USDT) for a SENIOR settle (matches the backend default), and
  // whatever the owner picked for a DROP settle.
  // Additionally blocks submit while no payer is picked ('' — a viewer with no default payer).
  function handleSubmit() {
    if (!account) {
      setAccountError(t`Виберіть рахунок, з якого оплачено`)
      focusRefusedField()
      return
    }
    const fields = receiptFields(receipt)
    const err = keepsReceipt
      ? null
      : (receiptMandatoryError(fields, currency) ?? txLinkError(fields.receiptExternalUrl))
    if (err) {
      // fix-round 1 (CR-M-1): `err` is now a `zod.<CODE>` key — translate
      // before rendering (see `CreateTransactionDialog.tsx`'s identical fix).
      setReceiptError(translateZodMessage(err) ?? err)
      focusRefusedField()
      return
    }
    // Stryker disable next-line ConditionalExpression: type guard only, the form (and this button) is not rendered without a tx
    if (tx) mutation.mutate(freezeAttempt(tx))
  }

  const error =
    mutation.error && !isUnknownOutcome(mutation.error) ? getApiErrorMessage(mutation.error) : null

  if (!tx) return null

  return (
    <Dialog
      open={!!tx}
      onOpenChange={(v) => {
        if (!v) handleClose()
      }}
    >
      <CrmDialogContent quietStart maxWidth="sm:max-w-md" data-testid="settle-senior-dialog">
        <CrmDialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription className="sr-only">{dialogDescription}</DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody className="space-y-4 pb-4">
          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1 text-sm">
            {tx.receiverName && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  <Trans>Отримувач</Trans>
                </span>
                <span className="font-medium">{tx.receiverName}</span>
              </div>
            )}
            {/* task-cascade-preview-ui (task 5), corrective fix. Until tasks
                3/3b a `*_PENDING_PAYOUT` row could only be settled in full, so
                one «Сума» line told the whole truth. It can now carry a
                partial accumulator, and the server pays `remainingOwed =
                obligation − already paid` (`pending-settlement.service.ts`).
                Showing the full obligation there meant the operator read one
                number and a different one left the account — at the point of an
                irreversible decision. Three named lines when there is something
                to split; the untouched common case keeps the single line it
                always had, byte for byte. */}
            {settlement ? (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    <Trans>Зобов’язання</Trans>
                  </span>
                  <span className="font-medium tabular-nums">
                    {fmtAmount(tx.amount, tx.currency)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    <Trans>Вже розраховано</Trans>
                  </span>
                  <span className="font-medium tabular-nums text-amber-400">
                    {fmtAmount(settlement.settled, settlement.settledCurrency)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    <Trans>До розрахунку зараз</Trans>
                  </span>
                  <span
                    className="font-semibold tabular-nums"
                    data-testid="settle-senior-remaining"
                  >
                    {settlement.remaining === null
                      ? t`Різні валюти`
                      : fmtAmount(settlement.remaining, tx.currency)}
                  </span>
                </div>
              </>
            ) : (
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  <Trans>Сума</Trans>
                </span>
                <span className="font-medium tabular-nums">
                  {fmtAmount(tx.amount, tx.currency)}
                </span>
              </div>
            )}
            {tx.projectName && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  <Trans>Проєкт</Trans>
                </span>
                <span className="font-medium">{tx.projectName}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">
                <Trans>Дата</Trans>
              </span>
              <span className="font-medium">
                {/* QA-MED-1 / CR-M-1 (PR #1159): the row's business day — the same day as
                the table cell and the picker minimum in every browser zone — and `—`
                for an unparseable createdAt instead of a RangeError. */}
                {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}
              </span>
            </div>
          </div>

          {/* Shared funding-source picker — same UI as PaySalaryDialog, with its
              own currency Select hidden: a SENIOR settle has nothing to pick
              (task-remove-settle-currency); a DROP settle's currency picker
              lives in the AmountCurrencyInput block below instead (mirrors
              PaySalaryDialog — amount and currency sit together). */}
          <FundingSourceFields
            account={account}
            onSelectAccount={selectAccount}
            enabled={!!tx}
            testIdPrefix="settle-senior"
            hideCurrency
            selfPayer={selfPayer}
            isInvalid={payerError !== null}
          />
          {payerError && (
            <p
              role="alert"
              className="text-xs text-destructive"
              data-testid="settle-senior-error-account"
            >
              {payerError}
            </p>
          )}

          {/* Business date of the settlement for both SENIOR and DROP. For a
              DROP it also governs which day's NBU rate computes the amount.
              In both branches it becomes the flipped row's `txDate`.
              Bounded [obligation creation date, today] — the calendar
              itself greys out anything outside that range (no future dates:
              no rate exists yet; not before the obligation existed: nothing
              to backdate a payment of a debt that was not yet booked). */}
          <div className="space-y-1">
            <label
              htmlFor="settle-senior-date"
              className="text-xs font-medium text-muted-foreground"
            >
              <Trans>Дата розрахунку</Trans>
            </label>
            <DatePickerField
              id="settle-senior-date"
              value={txDate}
              onChange={(day) => {
                setTxDate(day)
                // The server may have refused the old day.
                if (mutation.isError) mutation.reset()
              }}
              // Stryker disable next-line MethodExpression: `.slice(0,10)` matters for a REAL browser in a non-UTC local timezone — DatePickerField's parseISO treats a date-only string as LOCAL midnight (matching the operator's own calendar day), while a full ISO instant anchors to UTC and could shift the boundary by the TZ offset. This project's test environment (mutation gate + CI) is TZ=UTC-pinned, where "local" IS "UTC", so the two collapse to the identical calendar day for every time-of-day; no test run under the mandated TZ can observe the difference, though the slice is still the semantically correct one to ship
              //
              // security-review PR #521 round 3 (LOW, decided NOT to fix):
              // this reads `tx.createdAt` (the SOURCE transaction), while
              // the SERVER's own lower-bound check in
              // `pending-settlement.service.ts` reads `obligation.createdAt`
              // (the paired `pending_obligations` row) — two separate
              // INSERTs `bookAdminObligations` issues moments apart, so
              // in principle their timestamps could straddle a UTC
              // midnight and disagree by one calendar day. Left
              // unreconciled: the failure mode is an explicit, loud 400
              // ("Дата выплаты не может быть раньше даты возникновения
              // обязательства") on the rare day a picker selection that
              // looked valid client-side turns out one day too early
              // server-side — never a silent wrong write. Reconciling
              // them would mean either making the two inserts share one
              // timestamp (a `bookAdminObligations` change out of
              // proportion here) or having the frontend fetch the
              // obligation row just for this bound (a shape change to a
              // dialog that today only holds the transaction). Not worth
              // it for a coincidence window measured in milliseconds.
              minDate={firstSettleDay}
              // security-review PR #578 review (MED-2) — SUPERSEDES the
              // round-3 "decided NOT to fix" note this used to carry. That
              // note reasoned UTC "today" was merely ANNOYING (more
              // restrictive than the operator's own Kyiv clock, never
              // less) precisely BECAUSE the server validated the same UTC
              // "today" right behind it (`settleSeniorPayoutSchema`'s
              // superRefine) — a mismatch could only ever surface as an
              // explicit 400, never a wrong payout. Backlog 148 changed
              // that premise: the server's OWN "today" (`getRates()` with
              // no date) is now the KYIV day, so a UTC picker bound here
              // would disagree with the server for up to 3 hours a day
              // instead of merely lagging the operator's own clock.
              // `kyivToday()` — the SAME business-day clock the server's
              // upper bound now uses — keeps this picker, the service bound
              // and the actual priced rate agreed on the same day, closing
              // the gap instead of merely bounding its blast radius.
              //
              // CR-809-H-1 = SR-809-M-2: clamped UP to `minDate`. A bare
              // `kyivToday()` goes BELOW the lower bound whenever the source
              // row is future-dated, and `min > max` renders an empty picker
              // — the operator could then not settle the obligation at all.
              // This mirrors the service exactly, which allows
              // `selected <= max(kyivToday(), sourceDate)`, and matches what
              // the payout / pay-salary / confirm dialogs already do.
              maxDate={maxSettleDate}
              className={FIELD}
              data-testid="settle-senior-txdate"
            />
            {isDropPayout && rateDateNote && (
              <p
                className="text-[11px] text-muted-foreground"
                data-testid="settle-senior-rate-date-note"
              >
                {rateDateNote}
              </p>
            )}
          </div>

          {/* task-drop-payout-currency (AC1). DROP-only: the currency the payout
              is settled in is a real choice (USDT/USD/UAH/EUR), but the amount
              input is fully DISABLED — it only shows the server-recalculated
              figure for the chosen currency, never accepts typed input (owner
              decision: «задизейбли полностью инпут и оставь только возможность
              переключать валюту»). Recalculates live on every currency change
              (AC2) AND every date change (owner addendum); no client-typed
              amount is ever sent (see the mutationFn above). */}
          {isDropPayout && (
            <div data-testid="settle-senior-amount-field">
              <AmountCurrencyInput
                amount={expectedAmount !== null ? amountInputText(expectedAmount, locale) : ''}
                currency={currency}
                onAmountChange={() => {}}
                onCurrencyChange={setCurrency}
                label={t`Сума розрахунку`}
                disableAmount
                errorTestId="settle-senior-amount-error"
              />
            </div>
          )}

          {/* task-receipts-frontend: mandatory proof of payment (design-spec §3.3) —
              this dialog had no receipt/hash field before. Explorer-only while
              the effective currency is USDT — always true for a SENIOR settle
              (task-remove-settle-currency); true for a DROP settle until the
              owner switches away from the obligation's own currency. */}
          {keepsReceipt ? (
            <KeptReceiptNote testId="settle-senior-receipt-kept" />
          ) : (
            <div className="space-y-1.5">
              <ReceiptInput
                state={receipt}
                onChange={(s) => {
                  setReceipt(s)
                  setReceiptError(null)
                }}
                label={t`Чек / підтвердження *`}
                explorerOnly={currency === 'USDT'}
                error={receiptError ?? undefined}
                errorTestId="settle-senior-error-receipt"
              />
            </div>
          )}
        </CrmDialogBody>

        {/* Outside the scrolling body, beside the buttons: the answer is in view on any screen. */}
        {error && (
          <p
            role="alert"
            className="shrink-0 px-6 pt-3 text-xs text-destructive"
            data-testid="settle-senior-error"
          >
            {error}
          </p>
        )}

        <WriteDialogFooter>
          <Button variant="outline" onClick={handleClose} data-testid="settle-senior-cancel">
            <Trans>Скасувати</Trans>
          </Button>
          <WriteButton
            onClick={handleSubmit}
            isPending={mutation.isPending}
            data-testid="settle-senior-submit"
            data-track="settle-senior-payout"
          >
            {/* Owner decision, after QA reached the state live and both review
                axes flagged it independently: with nothing left to pay this
                click moves no money — it only closes the obligation. «Позначити
                як розраховано» beside a transfer of zero reads as a promise to
                send money, and the only thing telling the two apart was a
                figure three lines above. The label now carries that fact
                itself. */}
            {settlement?.remaining === 0 ? (
              <Trans>Закрити без розрахунку</Trans>
            ) : (
              <Trans>Підтвердити розрахунок</Trans>
            )}
          </WriteButton>
        </WriteDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
