import { msg } from '@lingui/core/macro'
import { i18n } from '@lingui/core'
import type { MessageDescriptor } from '@lingui/core'
import {
  CASCADE_LEDGER_FACT_ERROR_CODES,
  CASCADE_WARNING_MESSAGES,
  DEFAULT_LOCALE,
  formatDate,
  formatNumber,
  type CascadeEditPreviewBlockedReason,
  type CascadeWarning,
  type RenderedCascadeWarningCode,
  type TransactionType,
  type TransactionStatus,
  type Locale,
} from '@crm/shared'
import { formatAmount } from '@/lib/format-amount'
import { translateApiError } from '@/lib/axios-utils'

/** Active catalog locale, read through the `@lingui/core` singleton — the
 * same pattern `axios-utils.ts`'s `getUserFacingErrorMessage` and
 * `project-approval-caption.ts` use for a plain (non-component) function
 * that needs the active locale. `fmtUsd`/`fmtYyyymmdd` below keep their
 * existing signatures (`fmtUsd` has an external caller outside this wave,
 * `$projectId` — see its own doc) — this is how they read the active
 * locale without a breaking signature change. */
function activeLocale(): Locale {
  return (i18n.locale as Locale) ?? DEFAULT_LOCALE
}

/**
 * task-i18n-3d-pr1 fix-round (FIX-CASCADE-1), wired in by task-i18n-3d-pr4
 * (`CascadeImpactPanel.tsx`'s own migration). The catalog-backed rendering of
 * the two blocked reasons this module authors itself (`PAYOUT_FAMILY`,
 * `LINKED_TO_PAYOUT_REQUEST`) — every other reason is a ledger fact whose text
 * is an api-error catalog entry (`CASCADE_LEDGER_FACT_ERROR_CODES`), read by
 * `cascadeBlockedReasonMessage()` below.
 */

/**
 * A plural / value message whose descriptor is extracted where it is declared. The id goes in as
 * its own expression so `lingui extract` skips this call: it crashes on `i18n._({ ...d, values })`.
 */
export function tValues(d: MessageDescriptor, values: Record<string, string | number>): string {
  return i18n._(d.id, values, d.message ? { message: d.message } : undefined)
}

export const CASCADE_BLOCKED_REASON_OWN_MESSAGES = {
  PAYOUT_FAMILY: msg`Суму виплати підтверджено виконаним переказом. Для виправлення створіть сторнувальну транзакцію.`,
  LINKED_TO_PAYOUT_REQUEST: msg`Входить у заявку на виплату, суму не можна змінити. Для виправлення створіть сторнувальну транзакцію.`,
} satisfies Record<'PAYOUT_FAMILY' | 'LINKED_TO_PAYOUT_REQUEST', MessageDescriptor>

/**
 * Shown when `editable` is false but `blockedReason` is not one of the six —
 * impossible by the contract, and therefore exactly the case where a
 * `Record` lookup would render `undefined` into the DOM instead of saying
 * anything. An honest short sentence beats a blank refusal.
 */
const CASCADE_BLOCKED_FALLBACK_TEXT_MESSAGE = msg`Правка суми для цього рядка недоступна`
export function cascadeBlockedFallbackMessage(): string {
  return i18n._(CASCADE_BLOCKED_FALLBACK_TEXT_MESSAGE)
}

/**
 * task-paid-salary-amount-edit — the ONE way to render a blocked reason.
 *
 * Every ledger-fact reason resolves through the api-error catalog by the code
 * `CASCADE_LEDGER_FACT_ERROR_CODES` assigns it (uk/en) — the SAME entry the
 * write path's 400 carries, so the banner and the refusal cannot drift.
 * Resolved at call time because a catalog lookup depends on the active locale.
 * `PAYOUT_FAMILY`/`LINKED_TO_PAYOUT_REQUEST` resolve through
 * `CASCADE_BLOCKED_REASON_OWN_MESSAGES` (own-authored, catalog-backed).
 */
export function cascadeBlockedReasonMessage(
  reason: CascadeEditPreviewBlockedReason | null | undefined,
): string {
  if (!reason) return cascadeBlockedFallbackMessage()
  if (reason === 'PAYOUT_FAMILY' || reason === 'LINKED_TO_PAYOUT_REQUEST') {
    return i18n._(CASCADE_BLOCKED_REASON_OWN_MESSAGES[reason])
  }
  return translateApiError(CASCADE_LEDGER_FACT_ERROR_CODES[reason], undefined)
}

/** The wire params that are money (numbers the client formats); every other param is substituted as-is. */
const CASCADE_WARNING_AMOUNT_PARAMS: ReadonlySet<string> = new Set([
  'settledAmount',
  'recomputedShare',
])

function isRenderedCascadeWarningCode(
  code: CascadeWarning['code'],
): code is RenderedCascadeWarningCode {
  return Object.prototype.hasOwnProperty.call(CASCADE_WARNING_MESSAGES, code)
}

/**
 * The sentence for one cascade-plan warning, in the viewer's locale.
 *
 * The server sends a CODE plus the FACTS (`CascadeWarning.params`) — never prose
 * — so the plan is locale-free on the wire and the text is rendered here from
 * `CASCADE_WARNING_MESSAGES`. Amounts arrive as numbers and are formatted the same
 * way the table beside them formats its figures (`fmtAmount`, with the currency
 * the param names); an amount with no recorded currency is shown as a bare
 * number rather than invented a unit. Everything else (currency codes, the
 * `paid` / `settledCurrencyKnown` select flags) is substituted as-is.
 *
 * A code with no catalog entry (`SOURCE_ORIGINAL_AMOUNT_SET`, no longer emitted)
 * gets the generic fallback, not an empty line.
 */
export function cascadeWarningMessage(warning: CascadeWarning): string {
  if (!isRenderedCascadeWarningCode(warning.code)) {
    return translateApiError('GENERIC', undefined)
  }
  const descriptor = CASCADE_WARNING_MESSAGES[warning.code]
  const currency = warning.params.currency
  const values: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(warning.params)) {
    values[key] =
      CASCADE_WARNING_AMOUNT_PARAMS.has(key) && typeof value === 'number'
        ? typeof currency === 'string'
          ? fmtAmount(value, currency)
          : formatNumber(value, activeLocale(), { maximumFractionDigits: 6 })
        : value
  }
  // Same two-step as `translateApiError`: the id is passed as its own
  // (non-literal) expression so `lingui extract` skips this call site — the
  // descriptors are extracted from the registry's own `/* i18n */` literals.
  const options = { message: descriptor.message }
  return i18n._(descriptor.id, values, options)
}

/**
 * task-i18n-stage3d-pr1 (Task 1, Step 3, template G). `msg` (module level,
 * `@lingui/core/macro`) fixes each entry's SOURCE (`uk`) text as a
 * `MessageDescriptor` — resolved against the ACTIVE catalog at the render
 * site via `i18n._(TYPE_LABEL_MESSAGES[type])`, never called at module
 * level with `t`. `satisfies` WITHOUT `as const` — an `as const` here would
 * make Stryker report 0 mutants for the whole block (урок #707).
 *
 * Terms follow the wave (d) canon (`CONTEXT.md` → «Волна d»): `PAYOUT` is
 * always «Виплата» (the senior pays the company); the `SENIOR_*`/`DROP_*`
 * settlement family uses «розрахунок», never «виплата» (COPY-H-fin-1).
 * `ADMIN_INCOME*`/`DIVIDEND_TO_ADMIN` stay in Ukrainian throughout — no
 * Latin "Admin" leaking into the label (COPY-M-fin-11).
 */
export const TYPE_LABEL_MESSAGES = {
  ADMIN_INCOME: msg`Дохід з проєкту`, // en: Project income
  SENIOR_INCOME: msg`Дохід сеньйора`, // en: Senior income
  EXPENSE: msg`Витрата`, // en: Expense
  SALARY: msg`Зарплата`, // en: Salary
  ADMIN_TRANSFER: msg`Переказ`, // en: Transfer (the From → To column names both parties)
  PAYOUT: msg`Виплата`, // en: Payout
  PAYOUT_ADMIN: msg`Частка партнера`, // en: Partner share
  DROP_INCOME: msg`Дохід дропа`, // en: Drop income
  PAYOUT_DROP: msg`Частка дропа`, // en: Drop share
  PAYOUT_CONFIRMED: msg`Підтверджений розрахунок`, // en: Confirmed settlement
  TOV_INCOME: msg`Дохід (архів)`, // en: Income (archived)
  SENIOR_PENDING_PAYOUT: msg`Очікуваний розрахунок із сеньйором`, // en: Pending senior settlement
  SENIOR_PAID: msg`Розрахунок із сеньйором`, // en: Senior settlement
  ADMIN_INCOME_CASH: msg`Дохід з проєкту (готівка)`, // en: Project income (cash)
  ADMIN_INCOME_CRYPTO: msg`Дохід з проєкту (USDT)`, // en: Project income (USDT)
  SENIOR_INCOME_CRYPTO: msg`Дохід сеньйора (USDT)`, // en: Senior income (USDT)
  DIVIDEND_TO_ADMIN: msg`Дивіденди адміну`, // en: Dividends to admin
  DIVIDEND_TAX: msg`Податок на дивіденди`, // en: Dividend tax
  COMPANY_DEPOSIT: msg`Поповнення рахунку компанії`, // en: Company account deposit
  DROP_PENDING_PAYOUT: msg`Очікуваний розрахунок із дропом`, // en: Pending drop settlement
  MANAGER_PAYOUT: msg`Виплата менеджеру`, // en: Manager payout
} satisfies Record<TransactionType, MessageDescriptor>

/** The type label every viewer reads (owner 2026-12-10: «Дохід з проєкту» for all roles). */
export function typeLabelMessage(type: TransactionType): MessageDescriptor {
  return TYPE_LABEL_MESSAGES[type]
}

/**
 * task-i18n-stage3d-pr1 (Task 1, Step 3, COPY-M-fin-13): `PENDING`/
 * `PENDING_CASH_CONFIRM` name WHAT is being awaited instead of a bare
 * «Очікує» — an object-less wait reads as ambiguous next to the other five
 * statuses, which all name a concrete state.
 */
export const STATUS_LABEL_MESSAGES = {
  PENDING: msg`Очікує валідації`, // en: Awaiting validation
  VALIDATED: msg`Валідовано`, // en: Validated
  PENDING_PAYMENT: msg`Очікує виплати`, // en: Awaiting payout
  REJECTED: msg`Відхилено`, // en: Rejected
  PAID: msg`Оплачено`, // en: Paid
  LOCKED: msg`Заблоковано`, // en: Locked
  PENDING_CASH_CONFIRM: msg`Очікує підтвердження адміном (готівка)`, // en: Awaiting admin confirmation (cash)
} satisfies Record<TransactionStatus, MessageDescriptor>

/**
 * The status word of a row, by its type (owner decision OD-1): nobody validates a salary, so a
 * salary in `PENDING` awaits payment. Without a type (a filter over every type) `PENDING` names both.
 */
export function statusLabelMessage(
  status: TransactionStatus,
  type: TransactionType | undefined,
): MessageDescriptor {
  if (status === 'PENDING' && type === 'SALARY') return msg`Очікує оплати` // en: Awaiting payment
  if (status === 'PENDING' && !type) return msg`Очікує валідації або оплати` // en: Awaiting validation or payment
  return STATUS_LABEL_MESSAGES[status]
}

export const STATUS_COLORS: Record<TransactionStatus, string> = {
  PENDING: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  // PR #56 final UT (AC2): SENIOR_INCOME flips to VALIDATED on validate (was
  // PENDING_PAYMENT). User asked for a green «Подтверждено» badge so the
  // terminal income status reads as a positive completion, not an in-flight
  // intermediate. PAID remains a brighter emerald.
  VALIDATED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  PENDING_PAYMENT: 'bg-blue-500/15 text-blue-400 border-blue-500/30',
  REJECTED: 'bg-red-500/15 text-red-400 border-red-500/30',
  PAID: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  LOCKED: 'bg-gray-500/15 text-gray-400 border-gray-500/30',
  PENDING_CASH_CONFIRM: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
}

export const TYPE_COLORS: Record<TransactionType, string> = {
  ADMIN_INCOME: 'bg-green-500/15 text-green-400 border-green-500/30',
  SENIOR_INCOME: 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30',
  EXPENSE: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
  SALARY: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
  ADMIN_TRANSFER: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
  PAYOUT: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  PAYOUT_ADMIN: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
  // Drop role - phase 2. Distinct tone (teal) so drop rows are visually
  // separable from PAYOUT/PAYOUT_ADMIN in mixed lists. Frontend task will
  // refine if needed.
  DROP_INCOME: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
  PAYOUT_DROP: 'bg-teal-500/20 text-teal-200 border-teal-500/40',
  // Drop role - phase 3. Lime accent — visually distinct from indigo
  // (PAYOUT_ADMIN auto-split) so manual confirmations stand out in mixed lists
  // when both phases produce rows for the same payout cluster.
  PAYOUT_CONFIRMED: 'bg-lime-500/15 text-lime-300 border-lime-500/30',
  // Drop role - phase 4-A. Placeholder palettes until Phase 4-B finalizes
  // the UI. Reuses tones from the closest semantic neighbours so any early
  // surfacing in lists stays legible.
  TOV_INCOME: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  SENIOR_PENDING_PAYOUT: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  SENIOR_PAID: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40',
  ADMIN_INCOME_CASH: 'bg-green-500/15 text-green-300 border-green-500/30',
  ADMIN_INCOME_CRYPTO: 'bg-green-500/20 text-green-200 border-green-500/40',
  SENIOR_INCOME_CRYPTO: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  DIVIDEND_TO_ADMIN: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40',
  DIVIDEND_TAX: 'bg-red-500/15 text-red-300 border-red-500/30',
  // Historical COMPANY_DEPOSIT rows only (the company account is removed; C1).
  COMPANY_DEPOSIT: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  // task-drop-share-override-and-receiver (D4). Teal drop palette (matches
  // DROP_INCOME) so drop-obligation rows are visually grouped with other drop
  // flows. Placeholder until the frontend task polishes the UI.
  DROP_PENDING_PAYOUT: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
  MANAGER_PAYOUT: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
}

/**
 * task-i18n-3d-pr3 — owner override 2026-09-28 (REPLACES the plan's original
 * "Спорное решение 1": codes + prod DDL migration for this field). A
 * read-only prod query showed `transactions.receiver_label` on EXPENSE rows
 * carries 16 distinct free-text values, not these three categories (imports
 * from Google Sheets wrote arbitrary descriptions — "RumpUp service", "ФОП
 * податки", "Hosting fee", …). The field stays FREE TEXT — this array is only
 * the three quick-fill SUGGESTIONS a new EXPENSE offers; it is not a closed
 * set and the stored value is never validated against it. Editing an
 * imported row whose category is not one of these three must not force a
 * choice among them — see `AdminEditTransactionDialog`'s combobox.
 */
// The values are STORED free-text `receiver_label` data (see the owner-override note above), not
// UI copy: the displayed chip text goes through `EXPENSE_CATEGORY_MESSAGES` below.
// eslint-disable-next-line lingui/no-unlocalized-strings
export const EXPENSE_CATEGORIES = ['Оплата сервиса', 'Комиссия', 'Прочее']

/**
 * task-i18n-3d-pr3 — the uk/en text for the three suggestion chips above.
 * These are UI-only hints for a NEW record; they do NOT replace
 * `EXPENSE_CATEGORIES` (still the free-text value actually sent to the
 * server) and they do NOT back-translate old stored values — a saved
 * `receiver_label` (own words, e.g. «RumpUp service», «Оплата сервиса»)
 * renders verbatim, never through this map (see the owner override note on
 * `EXPENSE_CATEGORIES`). Typed `Record<string, MessageDescriptor>` (a plain
 * annotation, not `satisfies`) — `EXPENSE_CATEGORIES` itself is a free-text
 * `string[]` (see its own doc), so both `CreateTransactionDialog`'s and
 * `AdminEditTransactionDialog`'s consumers index this map with a plain
 * `string` (the current free-text input value / one of the three
 * suggestions), which a `satisfies`-narrowed literal-key type would reject
 * at compile time.
 */
export const EXPENSE_CATEGORY_MESSAGES: Record<string, MessageDescriptor> = {
  'Оплата сервиса': msg`Оплата послуги`, // en: Service payment
  Комиссия: msg`Банківський збір`, // en: Bank fee
  Прочее: msg`Інше`, // en: Other
}

/**
 * Original-currency amount for detail dialogs («7 777,00 USDT», «5 000,00 EUR»).
 *
 * AC3 (finance money strategy): detail views show the *source* currency +
 * amount so the user sees what was actually entered, while the transaction
 * table shows the USD-converted figure via `fmtUsd`. This delegates to the
 * shared `formatAmount` (lib/format-amount.ts) — the same helper invoices /
 * notifications use — so every "original amount" in the app is formatted
 * identically (ru-RU thin-space thousands, currency suffix). This is what
 * removed the ad-hoc Tugrik «₮» symbol that previously stood in for USDT.
 */
export function fmtAmount(amount: string | number, currency: string, decimals?: number) {
  return formatAmount(amount, currency, decimals)
}

export type ExchangeRates = {
  usdUah: string
  usdtUah: string
  eurUah: string
  date: string
  // task-drop-payout-currency (owner addendum, 2026-08): the date the
  // numbers ACTUALLY came from, when known — see the extended comment on
  // `ExchangeRateResult.rateDate` in nbu-currency.service.ts. Optional and
  // unused by every function in this file — added so a caller (the DROP
  // settle dialog) can show "курс за <rateDate>" when it differs from the
  // date it asked for, without a second, shadow copy of this type.
  rateDate?: string
  /** The numbers are a stand-in for the requested day. Without `rateDate` their day is unknown. */
  stale?: boolean
}

/**
 * How long a loaded rate is used again without a new request. A stand-in (`stale`) lasts five
 * minutes only: the real rate of that day can appear at any time.
 */
const rateStaleTime =
  (hours: number) =>
  (query: { state: { data: ExchangeRates | undefined } }): number =>
    (query.state.data?.stale ? 5 : hours * 60) * 60_000

/** For a rate asked by day. */
export const dayRateStaleTime = rateStaleTime(24)
/** For the rate of "now". */
export const todayRateStaleTime = rateStaleTime(1)

export function toUsd(amount: string | number, currency: string, rates: ExchangeRates): number {
  const n = typeof amount === 'string' ? parseFloat(amount) : amount
  if (currency === 'USD' || currency === 'USDT') return n
  if (currency === 'EUR') return n * (parseFloat(rates.eurUah) / parseFloat(rates.usdUah))
  if (currency === 'UAH') return n / parseFloat(rates.usdUah)
  return n
}

/**
 * Inverse of `toUsd` — a USD figure expressed in `currency`. Private: callers
 * want `convertAmount` below, which is the round-trip and therefore the only
 * direction-safe way to move between two non-USD currencies.
 */
function fromUsd(usd: number, currency: string, rates: ExchangeRates): number {
  if (currency === 'USD' || currency === 'USDT') return usd
  if (currency === 'EUR') return usd * (parseFloat(rates.usdUah) / parseFloat(rates.eurUah))
  if (currency === 'UAH') return usd * parseFloat(rates.usdUah)
  return usd
}

/**
 * task-salary-pay-amount — `amount` denominated in `from`, re-expressed in `to`
 * at the NBU rates, via USD (the pivot every rate in `ExchangeRates` is quoted
 * against). Returns `null` when the conversion cannot be trusted — missing /
 * unparseable / non-positive rates, or a non-finite amount — so a caller can
 * render "—" instead of a confident wrong number.
 *
 * Lives here, next to `toUsd` / `fmtUsd` / `fmtRate`, rather than in a new
 * module: this file is already the one place that owns NBU conversion for the
 * web app, and a second implementation is exactly what would drift.
 */
export function convertAmount(
  amount: string | number,
  from: string,
  to: string,
  rates: ExchangeRates | undefined,
): number | null {
  const n = typeof amount === 'string' ? parseFloat(amount) : amount
  if (!Number.isFinite(n)) return null
  if (from === to) return n
  // USDT is pegged 1:1 to USD, so a USD↔USDT pair is a relabel, not a
  // conversion — answerable before the NBU rates have loaded (and the reason
  // this check sits ABOVE the `!rates` guard).
  const isUsdPegged = (c: string) => c === 'USD' || c === 'USDT'
  if (isUsdPegged(from) && isUsdPegged(to)) return n
  if (!rates) return null
  // A zero/NaN rate would silently produce Infinity/NaN downstream (and a
  // "converted" amount of Infinity would sail through a `> 0` check).
  const usdUah = parseFloat(rates.usdUah)
  const eurUah = parseFloat(rates.eurUah)
  const needsUah = from === 'UAH' || to === 'UAH' || from === 'EUR' || to === 'EUR'
  const needsEur = from === 'EUR' || to === 'EUR'
  if (needsUah && (!Number.isFinite(usdUah) || usdUah <= 0)) return null
  if (needsEur && (!Number.isFinite(eurUah) || eurUah <= 0)) return null
  const converted = fromUsd(toUsd(n, from, rates), to, rates)
  return Number.isFinite(converted) ? converted : null
}

/**
 * `toUsd` that refuses a missing, zero or unparseable rate (and a non-finite amount):
 * `null` instead of `Infinity` / `NaN`. The list's amount figure and its amount sort share it.
 */
export function safeToUsd(
  amount: string | number,
  currency: string,
  rates: ExchangeRates | undefined,
): number | null {
  // Stryker disable next-line StringLiteral: fromUsd returns the dollar amount for any target that is not UAH / EUR, so an empty target converts the same
  return convertAmount(amount, currency, 'USD', rates)
}

/** «1 319,03 USD»: a EUR or UAH amount in dollars. `null` with no usable rate, and for USD / USDT. */
export function fmtInUsd(
  amount: string | number,
  currency: string,
  rates: ExchangeRates | undefined,
): string | null {
  const usd = currency === 'USD' || currency === 'USDT' ? null : safeToUsd(amount, currency, rates)
  return usd === null ? null : fmtAmount(usd, 'USD')
}

/**
 * USD-converted amount for the project page («$7 777,00»). USDT is
 * pegged 1:1 to USD so it passes through. Non-USD currencies convert via the
 * NBU rates; without rates loaded we fall back to the original-currency
 * format so the cell never renders a bare number.
 */
export function fmtUsd(
  amount: string | number,
  currency: string,
  rates: ExchangeRates | undefined,
): string {
  if (!rates) return fmtAmount(amount, currency)
  const usd = toUsd(amount, currency, rates)
  // task-i18n-stage3d-pr1 (template L-fin). Signature unchanged — `$projectId`
  // (web-projects) calls this too and is out of this wave's file list. Kept
  // the `$` prefix (not `formatMoney`'s "<amount> USD" suffix form) precisely
  // so that external caller's rendered text does not change without its own
  // fidelity review; only the digit grouping/decimal separator becomes
  // locale-aware via `formatNumber` instead of the hardcoded `en-US`.
  return `$${formatNumber(usd, activeLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Human-readable conversion-rate line for detail dialogs, e.g.
 * «1 EUR = 1,0800 USD» or «1 USD = 41,50 UAH», in the viewer's decimal mark. Returns null for USD/USDT
 * (no conversion happens) or when rates haven't loaded yet, so callers can
 * conditionally render the rate row.
 */
export function fmtRate(
  currency: string,
  rates: ExchangeRates | undefined,
  locale: Locale,
): string | null {
  if (!rates) return null
  const rate = (value: number, digits: number) =>
    formatNumber(value, locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  if (currency === 'EUR') {
    const eurUsd = parseFloat(rates.eurUah) / parseFloat(rates.usdUah)
    return `1 EUR = ${rate(eurUsd, 4)} USD`
  }
  if (currency === 'UAH') {
    return `1 USD = ${rate(parseFloat(rates.usdUah), 2)} UAH`
  }
  return null
}

/**
 * task-drop-payout-currency (owner addendum, 2026-08): the NBU API's own date
 * shape ("YYYYMMDD", no separators — see nbu-currency.service.ts) formatted
 * the same human-readable way the (now-deleted, task-i18n-stage3d-pr4)
 * `fmtDate` used to. Used to show the operator WHICH day's rate was actually
 * applied (`ExchangeRates.rateDate`) when it differs from the requested date
 * (a holiday/weekend fallback). Delegates directly to `@crm/shared`'s
 * `formatDate` with the default UTC style (the NBU `rateDate` is a DATE-ONLY
 * value, so it must not shift to the previous day in a UTC-negative browser);
 * `SettleSeniorPayoutDialog.test.tsx` pins the shape (`31.07.2026`).
 */
export function fmtYyyymmdd(yyyymmdd: string) {
  return formatDate(
    `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`,
    activeLocale(),
  )
}
