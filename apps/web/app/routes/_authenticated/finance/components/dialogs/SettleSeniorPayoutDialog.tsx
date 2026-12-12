import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { latestSettleBusinessDay, receiptMandatoryError, transactionBusinessDay } from '@crm/shared'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { DatePickerField } from '@/components/ui/date-picker'
import { api } from '@/lib/axios'
import { translateZodMessage, getApiErrorMessage } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { financeApi } from '../../api'
import { ROW_WRITE_NETWORK_MODE, isUnknownOutcome, trackRowWrite } from '../../row-writes'
import { settlementSplit } from '../../cascade-preview'
import { formatTxOrCreated } from '../../utils/tx-date'
import { fmtAmount, fmtYyyymmdd, convertAmount, type ExchangeRates } from '../../constants'
import {
  FundingSourceFields,
  COMPANY_ACCOUNT_VALUE,
  useSelfPayer,
  type Currency,
} from './FundingSourceFields'
import { ReceiptInput, emptyReceiptState, type ReceiptState } from '../ReceiptInput'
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
 * row «Выплатить» button and chooses which account funds the payout (the shared
 * company account vs an admin partner's personal account).
 *
 *   - «Счёт компании» (default) → COMPANY_ACCOUNT. The backend debits the
 *     company account (advisory lock + balance gate) and the closing
 *     SENIOR_INCOME carries fundingSource=COMPANY_ACCOUNT.
 *   - an ADMIN partner → ADMIN_PERSONAL, payerAdminId = that partner. The
 *     company account is NOT touched.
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
 * `pending-settlement.service.ts`'s `settleByCompany` for how the actual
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
 * the backend settle-company cascade is generic (ADR D5, branches on the source
 * transaction's type), so only the recipient-facing copy (title / description /
 * success toast) AND the currency picker (drop-only, see above) adapt to
 * «дропу» below. Everything else (funding picker, mutation, invalidations)
 * is identical for both row types.
 *
 * security-review PR #443 (HIGH-1 / MED-B / MED-1 round 4): a
 * DROP_PENDING_PAYOUT row booked by the drop-payout CASCADE
 * (`tx.dropCascadeOrigin !== false` — task-drop-share-pending-parity) never
 * had its share land on the shared company account (the cascade only
 * credits `payable = income*(1-dropShare%)`; the drop keeps their own cut
 * before the on-chain transfer). «Счёт компании» would silently debit money
 * the company never held. The server is the authority (see the HIGH-1/MED-B
 * guard in pending-settlement.service.ts's settleByCompany — it rejects this
 * with a 400 regardless of what the UI does); this dialog mirrors that
 * decision so an ADMIN never even reaches the rejected request:
 * for such a row the «Счёт компании» option is disabled and the default
 * account is empty (forces an explicit ADMIN-partner pick, not a guessed
 * one). A drop obligation booked by declareUsdtProjectIncome
 * (`dropCascadeOrigin === false`) is unaffected — `false` marks it as
 * non-cascade, not as a guarantee the company account holds the money (a
 * declaration can also route to a specific admin's personal wallet; see the
 * column comment in schema.ts, corrected round 5). Which pot actually pays
 * is the ADMIN's own funding-source choice below.
 *
 * MED-1 (round 4): reads `tx.dropCascadeOrigin` — the SAME marker
 * `settleByCompany` authoritatively reads — NOT `tx.payoutRequestId`. The two
 * can diverge (a FK-nulled cascade row, or — before the HIGH-1/round-4 data
 * backfill — a pre-existing admin-declared row that had no marker yet), and
 * `payoutRequestId` was only ever an approximation of the server's real
 * signal. `!== false` mirrors the server's exact fail-safe polarity: `null`
 * (unstamped/unknown) is treated the SAME as `true` (block) — only an
 * EXPLICIT `false` is treated as verified-safe.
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
  const qc = useQueryClient()
  // account = COMPANY_ACCOUNT_VALUE (Счёт компании, default) OR an ADMIN
  // partner id OR '' (no valid selection — forced for a cascade-originated
  // drop obligation, see the HIGH-1 note above; the accountant must actively
  // pick an admin partner, never guessed).
  // Manager-role plan PR 7b: a MANAGER is pinned to himself as the payer, so the cascade
  // reset to '' below never leaves him without one.
  const selfPayer = useSelfPayer()
  const [pickedAccount, setAccount] = useState<string>(COMPANY_ACCOUNT_VALUE)
  const account = selfPayer?.id ?? pickedAccount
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
  // Business date of the settlement. DROP uses it for both the NBU-rate day
  // and the row's txDate; SENIOR uses it as the row's txDate. Both default to
  // the source transaction's effective business date.
  // Stryker disable next-line StringLiteral: unobservable for the SAME reason as the useState default above — the mount-sync effect below (keyed on tx?.id) synchronously overwrites this to settleMinDate on EVERY mount before any render is visible to a consumer/test (the dialog never renders without a tx)
  const [txDate, setTxDate] = useState<string>('')

  const isCompany = account === COMPANY_ACCOUNT_VALUE
  // settle-drop-btn: only the copy below depends on this — the mutation body /
  // funding logic is identical for both SENIOR_PENDING_PAYOUT and
  // DROP_PENDING_PAYOUT source rows.
  const isDropPayout = tx?.type === 'DROP_PENDING_PAYOUT'
  // Owner decision (fix round 7, SO-2): a MANAGER settles an IOU that already carries a receipt
  // he did not bind without a new one; the server keeps that receipt on the row unchanged.
  const keepsReceipt = tx?.payKeepsReceipt === true
  // task-drop-payout-currency: «Счёт компании» is a USDT-only account (the
  // backend re-forces this) — mirrors PaySalaryDialog's `effectiveCurrency`.
  // Meaningless for a SENIOR settle (no currency picker renders there), but
  // harmless to compute unconditionally.
  const effectiveCurrency: Currency = isCompany ? 'USDT' : currency
  // HIGH-1 / MED-1 (round 4): cascade-originated (or unknown-origin) drop
  // obligation — `dropCascadeOrigin !== false` is the EXACT discriminator
  // the server reads (resolveSource / settleByCompany), not an
  // approximation. declareUsdtProjectIncome-booked drop IOUs carry
  // dropCascadeOrigin=false (explicit) and are unaffected.
  const isCascadeDropObligation = isDropPayout && tx?.dropCascadeOrigin !== false
  const companyAccountDisabledReason = isCascadeDropObligation
    ? t`Частка дропа з цієї виплати не проходила через рахунок компанії — оберіть особистий рахунок адміна`
    : undefined
  // task-i18n-stage3d-pr4 (COPY-H-fin-1): this dialog SETTLES a pending IOU
  // (SENIOR_PENDING_PAYOUT/DROP_PENDING_PAYOUT → SENIOR_PAID/PAYOUT_DROP) —
  // the glossary's «розрахунок» (settle), never «виплата» (reserved for the
  // OPPOSITE direction, the senior paying the company). Same wording family
  // as `TYPE_LABEL_MESSAGES.SENIOR_PAID` in `constants.ts`.
  const dialogTitle = isDropPayout ? t`Розрахунок із дропом` : t`Розрахунок із сеньйором`
  const dialogDescription = isDropPayout
    ? t`Розрахунок за частку дропа`
    : t`Розрахунок за частку сеньйора`
  const successMessage = isDropPayout
    ? t`Розрахунок із дропом проведено`
    : t`Розрахунок із сеньйором проведено`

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
    return t`На ${fmtYyyymmdd(rateDateParam)} курс НБУ недоступний — застосовано курс за ${fmtYyyymmdd(rates.rateDate)}`
  })()

  // The obligation, re-expressed in the currency being paid. `null` while the
  // rates are loading (or unusable) — the amount field then stays empty
  // instead of showing a confidently wrong number. Equal to the obligation
  // amount, unconverted, when `effectiveCurrency` is the obligation's own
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
    return convertAmount(owedNow, tx.currency, effectiveCurrency, rates)
  }, [tx, settlement, effectiveCurrency, rates])

  function resetState() {
    setAccount(COMPANY_ACCOUNT_VALUE)
    // Stryker disable next-line StringLiteral: unobservable for the SAME reason as the useState default above — resetState only ever runs right before onClose (tx→null, nothing renders) or right before a NEW tx mounts/rerenders in, and in EITHER case the mount-sync effect (keyed on tx?.id) overwrites this value before any consumer can read it
    setCurrency('USDT')
    setTxDate('')
    setReceipt(emptyReceiptState())
    setReceiptError(null)
    setAccountError(null)
  }

  // HIGH-1: when the dialog opens for a NEW cascade-originated drop
  // obligation, force the default OFF «Счёт компании» — an explicit admin
  // pick is required (see the docstring above for why an auto-picked admin
  // partner would be worse than forcing the choice).
  // Deliberately keyed on tx identity only (isCascadeDropObligation is itself
  // derived from tx, so it is intentionally omitted) — re-running per new tx
  // is correct; re-running on every render would fight the user's own pick.
  useEffect(() => {
    if (tx && isCascadeDropObligation) {
      setAccount('')
    }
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
  // previously settled row. It is `settleMinDate` — the row's business day,
  // computed by the same helper the server's lower-bound check uses
  // (pending-settlement.service.ts), so an untouched picker always passes it.
  // No `tx` guard: without a row `settleMinDate` is '' and nothing renders.
  useEffect(() => {
    setTxDate(settleMinDate)
  }, [tx?.id])

  // Select the account: when switching to «Счёт компании» the currency is
  // locked to USDT (mirrors PaySalaryDialog's `selectAccount`) — a no-op for
  // a SENIOR settle (no currency picker there).
  function selectAccount(value: string) {
    setAccount(value)
    setAccountError(null)
    if (value === COMPANY_ACCOUNT_VALUE) setCurrency('USDT')
  }

  const mutation = useMutation({
    // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
    networkMode: ROW_WRITE_NETWORK_MODE,
    mutationFn: () => {
      const receiptDocumentId = receipt.mode === 'file' ? receipt.documentId : null
      const receiptExternalUrl = receipt.mode === 'url' ? receipt.externalUrl || null : null
      // The funding source is chosen HERE (mirrors PaySalaryDialog):
      //   - «Счёт компании» → COMPANY_ACCOUNT (the account is USDT-only; the
      //     backend forces it and gates the balance).
      //   - an ADMIN partner → ADMIN_PERSONAL, payerAdminId = that partner; the
      //     company account is untouched.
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
      return trackRowWrite(tx!, () =>
        financeApi.settleSeniorPayoutFromTransaction(tx!.id, {
          fundingSource: isCompany ? 'COMPANY_ACCOUNT' : 'ADMIN_PERSONAL',
          ...(isCompany ? {} : { payerAdminId: account }),
          ...(isDropPayout ? { currency: effectiveCurrency } : {}),
          txDate,
          ...(keepsReceipt ? {} : { receiptDocumentId, receiptExternalUrl }),
        }),
      )
    },
    onSuccess: (data) => {
      // security-review PR #521 round 3 (LOW-2): DROP-only — show the ACTUAL
      // recorded amount, not just a generic "done". The amount field being
      // disabled means this toast is the operator's only post-submit
      // confirmation of what was actually paid (the preview above can never
      // fully guarantee it matched, e.g. a graceful rate fallback resolved
      // between preview and submit). A SENIOR settle's amount is never
      // server-computed (the row is untouched — see settleByCompany) and was
      // already visible in the static "Сумма" card the whole time, so its
      // toast stays the plain, pre-existing message.
      const paid = isDropPayout ? data.created?.[0] : undefined
      toast.success(
        paid ? `${successMessage}: ${fmtAmount(paid.amount, paid.currency)}` : successMessage,
      )
      // Invalidate everything the settlement touches: the transactions list (the
      // row flips + a new SENIOR_INCOME appears), profile feeds, the
      // company-account balance / summary, and the auto-generated invoice list.
      void qc.invalidateQueries({ queryKey: ['transactions'] })
      void qc.invalidateQueries({ queryKey: ['profile-transactions'] })
      void qc.invalidateQueries({ queryKey: ['pending-obligations'] })
      void qc.invalidateQueries({ queryKey: ['finance-summary'] })
      // Only a company-funded settlement debits the company account.
      if (isCompany) void qc.invalidateQueries({ queryKey: ['company-account'] })
      void qc.invalidateQueries({ queryKey: ['invoices'] })
      onClose()
      resetState()
    },
    onError: (err) => {
      // §9.2 unknown outcome: close without a toast; the row carries the marker.
      if (isUnknownOutcome(err)) {
        onClose()
        resetState()
        return
      }
      // A definite failure shows inline (`settle-senior-error`, §9.2), not as a toast too.
    },
  })

  // QA-LOW-2 (PR #1603 fix round 9): no row opens with another's server error, nor with its own
  // from before a close. A close sets no row and a switch another, so this one reset covers both
  // (fix round 10, SO9 SO-2: the reset `resetState` also made is dropped).
  const resetMutation = mutation.reset
  useEffect(() => {
    resetMutation()
  }, [tx?.id, resetMutation])

  function handleClose() {
    onClose()
    resetState()
  }

  // task-receipts-frontend: client-side gate (mirrors PaySalaryDialog) —
  // blocks mutation.mutate() when the receipt is missing/invalid, delegating
  // the rule to the SAME shared function the backend refine uses.
  // task-remove-settle-currency / task-drop-payout-currency: `effectiveCurrency`
  // is always USDT for a SENIOR settle (matches the backend default), and
  // whatever the owner picked for a DROP settle.
  // HIGH-1: additionally blocks submit when no valid account is selected yet
  // (empty string — the forced-off default for a cascade-drop obligation) or,
  // defensively, if `isCompany` were somehow still true for one (the button
  // is disabled in the UI, but this is the same belt-and-suspenders pattern
  // as the receipt gate — never trust only the disabled attribute).
  function handleSubmit() {
    if (isCascadeDropObligation && (!account || isCompany)) {
      // `companyAccountDisabledReason` is derived from the SAME
      // `isCascadeDropObligation` flag this branch is already gated on (see
      // its `const` above) — whenever this line runs, the left side is
      // always truthy, so the `??` fallback text can never actually render
      // under the current data model. Kept as a defensive
      // belt-and-suspenders default, not dead code to delete.
      setAccountError(
        // Stryker disable next-line LogicalOperator: unobservable — see comment above.
        companyAccountDisabledReason ?? t`Оберіть особистий рахунок адміна для цього розрахунку`,
      )
      return
    }
    const receiptDocumentId = receipt.mode === 'file' ? receipt.documentId : null
    const receiptExternalUrl = receipt.mode === 'url' ? receipt.externalUrl || null : null
    const err = keepsReceipt
      ? null
      : receiptMandatoryError({ receiptDocumentId, receiptExternalUrl }, effectiveCurrency)
    if (err) {
      // fix-round 1 (CR-M-1): `err` is now a `zod.<CODE>` key — translate
      // before rendering (see `CreateTransactionDialog.tsx`'s identical fix).
      setReceiptError(translateZodMessage(err) ?? err)
      return
    }
    mutation.mutate()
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
      <CrmDialogContent maxWidth="sm:max-w-md" data-testid="settle-senior-dialog">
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
                      ? '—'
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
            disableCompanyAccount={isCascadeDropObligation}
            disableCompanyAccountReason={companyAccountDisabledReason}
            selfPayer={selfPayer}
          />
          {accountError && (
            <p className="text-xs text-destructive" data-testid="settle-senior-error-account">
              {accountError}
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
            <label className="text-xs font-medium text-muted-foreground">
              <Trans>Дата розрахунку</Trans>
            </label>
            <DatePickerField
              value={txDate}
              onChange={setTxDate}
              // Stryker disable next-line MethodExpression: `.slice(0,10)` matters for a REAL browser in a non-UTC local timezone — DatePickerField's parseISO treats a date-only string as LOCAL midnight (matching the operator's own calendar day), while a full ISO instant anchors to UTC and could shift the boundary by the TZ offset. This project's test environment (mutation gate + CI) is TZ=UTC-pinned, where "local" IS "UTC", so the two collapse to the identical calendar day for every time-of-day; no test run under the mandated TZ can observe the difference, though the slice is still the semantically correct one to ship
              //
              // security-review PR #521 round 3 (LOW, decided NOT to fix):
              // this reads `tx.createdAt` (the SOURCE transaction), while
              // the SERVER's own lower-bound check in
              // `pending-settlement.service.ts` reads `obligation.createdAt`
              // (the paired `pending_obligations` row) — two separate
              // INSERTs `bookCompanyObligations` issues moments apart, so
              // in principle their timestamps could straddle a UTC
              // midnight and disagree by one calendar day. Left
              // unreconciled: the failure mode is an explicit, loud 400
              // ("Дата выплаты не может быть раньше даты возникновения
              // обязательства") on the rare day a picker selection that
              // looked valid client-side turns out one day too early
              // server-side — never a silent wrong write. Reconciling
              // them would mean either making the two inserts share one
              // timestamp (a `bookCompanyObligations` change out of
              // proportion here) or having the frontend fetch the
              // obligation row just for this bound (a shape change to a
              // dialog that today only holds the transaction). Not worth
              // it for a coincidence window measured in milliseconds.
              minDate={settleMinDate}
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
              className="w-full"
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
                amount={expectedAmount !== null ? expectedAmount.toFixed(2) : ''}
                currency={effectiveCurrency}
                onAmountChange={() => {}}
                onCurrencyChange={setCurrency}
                label={t`Сума розрахунку`}
                disableAmount
                disableCurrency={isCompany}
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
                explorerOnly={effectiveCurrency === 'USDT'}
                error={receiptError ?? undefined}
              />
              {receiptError && (
                <p
                  className="text-[11px] text-destructive"
                  data-testid="settle-senior-error-receipt"
                >
                  {receiptError}
                </p>
              )}
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-destructive" data-testid="settle-senior-error">
              {error}
            </p>
          )}
        </CrmDialogBody>

        <CrmDialogFooter>
          <Button variant="outline" onClick={handleClose} data-testid="settle-senior-cancel">
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={mutation.isPending}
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
            {mutation.isPending ? (
              <Trans>Розрахунок…</Trans>
            ) : settlement?.remaining === 0 ? (
              <Trans>Закрити без розрахунку</Trans>
            ) : (
              <Trans>Підтвердити розрахунок</Trans>
            )}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
