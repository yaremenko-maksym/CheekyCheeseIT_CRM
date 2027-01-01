import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { AlertCircle, Lock } from 'lucide-react'
import {
  kyivToday,
  formatDate,
  formatMoney,
  formatNumber,
  MAX_TRANSACTION_AMOUNT,
} from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { Skeleton } from '@/components/ui/skeleton'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { api } from '@/lib/axios'
import { amountTextError, UNFINISHED_GROUP } from '@/lib/amount-text-error'
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { cn, parseStrictAmount, parseWholeNumber } from '@/lib/utils'
import { FIELD } from '@/components/finance/write-dialog-styles'
import {
  convertAmount,
  dayRateStaleTime,
  fmtRate,
  type ExchangeRates,
} from '@/routes/_authenticated/finance/constants'

export const CURRENCIES = ['USDT', 'USD', 'EUR', 'UAH'] as const
export type Currency = (typeof CURRENCIES)[number]

/** The first press takes the whole amount, as Tab does: a digit typed next never joins the old one. */
function takeWhole(e: MouseEvent<HTMLInputElement>) {
  const field = e.currentTarget
  if (document.activeElement === field) return
  e.preventDefault()
  field.focus()
  field.select()
}

/**
 * task-i18n-stage3a (Task 1), COPY-M-core (pattern F) — replaces the
 * hardcoded `toLocaleDateString('uk-UA', ...)` with the shared, locale-aware
 * `formatDate`. Backend (nbu-currency.service.ts) returns YYYYMMDD compact
 * format (e.g. "20260522") because that's what the NBU API uses; JS
 * `Date()` doesn't parse it — converted to ISO YYYY-MM-DD first, same as
 * before.
 */
function fmtRateDate(date: string | undefined, locale: Parameters<typeof formatDate>[1]): string {
  if (!date) return ''
  const iso = /^\d{8}$/.test(date)
    ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`
    : date
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return formatDate(d, locale)
}

export function AmountCurrencyInput({
  amount,
  currency,
  onAmountChange,
  onAmountBlur,
  onCurrencyChange,
  // Stryker disable next-line StringLiteral: the only question asked is whether it is 'hero'.
  variant = 'field',
  label,
  currencyLabel,
  placeholder = '0.00',
  inputClassName,
  disabled,
  disableCurrency,
  disableAmount,
  wholeNumber,
  maxDecimals,
  maxAmount = MAX_TRANSACTION_AMOUNT,
  error: callerError,
  errorTestId,
  rateDay,
}: {
  amount: string | number
  currency: Currency
  /** The text exactly as entered. */
  onAmountChange: (v: string) => void
  onAmountBlur?: (() => void) | undefined
  /** `hero`: the large amount of the money form, the currency on its baseline. */
  variant?: 'field' | 'hero'
  onCurrencyChange: (v: Currency) => void
  label?: string
  currencyLabel?: string
  placeholder?: string
  inputClassName?: string
  /** Disables BOTH the amount input and the currency selector. */
  disabled?: boolean
  /**
   * Lock the currency selector only while keeping the amount input editable.
   * Used when the funding source mandates a fixed currency (e.g. a USDT-only source).
   */
  disableCurrency?: boolean
  /**
   * task-drop-payout-currency: lock ONLY the amount input, leaving the
   * currency selector active — the opposite pairing from `disableCurrency`.
   * Used when the shown figure is a server-computed conversion the caller
   * must not hand-edit, but the currency it is expressed in is still a real
   * choice (e.g. «Выплатить дропу» — the payout is recalculated, not typed).
   * Independent of `disabled`/`disableCurrency`: it does NOT touch the
   * currency `<Select>`.
   */
  disableAmount?: boolean
  /**
   * The amount takes digits only: the caller reads it with `parseWholeNumber` and passes its own `error`.
   * Without this prop the caller reads it with `parseStrictAmount`, and text that is not a clear
   * number is explained here.
   */
  wholeNumber?: boolean
  /** The caller's decimals limit when it is tighter than a transaction's, so the hint keeps to it. */
  maxDecimals?: number
  /** The caller's upper limit in the shown currency when it is not a transaction's; same reason. */
  maxAmount?: number
  /** Inline validation message rendered under the amount input. */
  error?: string | undefined
  /** data-testid for the error <p> (caller-supplied for E2E). */
  errorTestId?: string | undefined
  /** YYYY-MM-DD: the day the caller converts at, so the hint shows the same rate. Default: today. */
  rateDay?: string
}) {
  const locale = useLocale()
  const { t, i18n } = useLingui()
  // task-i18n-3d-pr2 fix-round (FIX-UX-H-1) — the DEFAULTS were the
  // pre-migration Russian literals ('Сумма'/'Валюта'), reasoned as "out of
  // perimeter" because three consumers (EditSeniorIncomeDialog.tsx,
  // AdminEditTransactionDialog.tsx, CreateTransactionDialog.tsx) omit both
  // props and rely on this default. That reasoning missed that
  // EditSeniorIncomeDialog IS inside this wave's perimeter — the Russian
  // default leaked straight through it into the en/uk locales. The default
  // itself is a shared, generic label ("Amount"/"Currency"), not tied to any
  // one caller's migration wave, so resolving it against the catalog here
  // cannot desync from AdminEditTransactionDialog/CreateTransactionDialog's
  // own future migration — it only ever improves on the Russian literal they
  // currently inherit too.
  // QA-M-1: the error describes the amount input, so a blocked submit can focus it (`focusFirstInvalid`).
  const errorId = useId()
  const amountId = useId()
  const currencyId = useId()
  const [isFocused, setFocused] = useState(false)
  const heroRef = useRef<HTMLInputElement>(null)
  // The text changes on focus, and the browser drops the selection that Tab made: the next digit
  // would join the old amount.
  useLayoutEffect(() => {
    // Stryker disable next-line OptionalChaining: equivalent, only the hero field sets `isFocused`, and it holds the ref.
    if (isFocused) heroRef.current?.select()
  }, [isFocused])
  const resolvedLabel = label ?? i18n._(msg`Сума`)
  const resolvedCurrencyLabel = currencyLabel ?? i18n._(msg`Валюта`)
  const needsRate = currency === 'EUR' || currency === 'UAH' || currency === 'USD'

  // ut-20: cache key is the **calendar day** (YYYY-MM-DD) — so when the
  // browser tab survives past midnight, the query auto-invalidates and
  // refetches today's NBU rate instead of showing yesterday's cached value.
  // security-review PR #578 review (MED-1): `kyivToday()`, NOT the browser's
  // local/UTC calendar day — the server prices NBU's rate by the KYIV
  // operational day (backlog 148), and a UTC-keyed cache here could hold a
  // "today" entry for up to 3 hours after the server's own day has already
  // rolled over, silently showing yesterday's rate as current.
  const todayKey = kyivToday()
  const dayParam = rateDay?.replace(/-/g, '')

  const { data, isFetching } = useQuery<ExchangeRates>({
    // With a day: the key and the request of the dialogs that convert at it (one request for both).
    queryKey: ['exchange-rate', dayParam ?? todayKey],
    queryFn: () =>
      api
        .get<ExchangeRates>(`/finance/exchange-rate${dayParam ? `?date=${dayParam}` : ''}`)
        .then((r) => r.data),
    staleTime: dayRateStaleTime,
    enabled: needsRate && dayParam !== '',
  })

  // A rate that cannot convert (`usdUah: "0"`) is no rate: no hint, not "Infinity".
  // Stryker disable next-line StringLiteral: equivalent — an unknown target converts as USD; it differs only for USD without rates, where `data` is undefined too.
  const rates = convertAmount(1, currency, 'USD', data) === null ? undefined : data

  const rate = fmtRate(currency, rates, locale)
  // Stryker disable next-line StringLiteral: equivalent, without rates no line shows the date.
  const rateDate = rates
    ? fmtRateDate(rates.rateDate ?? (rates.stale ? undefined : rates.date), locale)
    : ''

  const textError = wholeNumber
    ? undefined
    : amountTextError(String(amount), maxDecimals, maxAmount)
  // A half-typed group is not an error yet: neither message shows until blur, Enter or a click elsewhere.
  const [typing, setTyping] = useState(false)
  useEffect(
    () => {
      // A dialog's submit button can leave the focus here (`keepFieldFocus`), so there is no blur.
      const stopTyping = (event: globalThis.MouseEvent) => {
        if ((event.target as Element).id !== amountId) setTyping(false)
      }
      document.addEventListener('click', stopTyping)
      return () => document.removeEventListener('click', stopTyping)
    },
    // Stryker disable next-line ArrayDeclaration: equivalent, `useId` never changes.
    [amountId],
  )
  const unfinished = typing && textError && UNFINISHED_GROUP.test(String(amount).trim())
  const error = unfinished ? undefined : textError ? i18n._(textError) : callerError
  const amountNum = (wholeNumber ? parseWholeNumber : parseStrictAmount)(String(amount))
  const convertedUsd =
    // Stryker disable next-line StringLiteral: equivalent — an unknown target converts as USD, and the hint is not shown for an amount in USD.
    !error && amountNum > 0 ? convertAmount(amountNum, currency, 'USD', rates)?.toFixed(2) : null

  if (variant === 'hero') {
    const zero = formatNumber(0, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    // At rest a clear amount reads like every other amount, with all its decimals. With the focus,
    // or when it is not one clear number, the field shows the text exactly as entered.
    const text =
      isFocused || Number.isNaN(amountNum)
        ? String(amount)
        : formatNumber(amountNum, locale, { minimumFractionDigits: 2, maximumFractionDigits: 20 })
    return (
      <div className="text-center sm:text-left">
        <Label htmlFor={amountId} className="text-[13px] text-muted-foreground">
          {resolvedLabel}
        </Label>
        {/* 56 px holds the largest size of the number, so a smaller one moves nothing below. */}
        <div className="flex min-h-14 items-baseline justify-center gap-2 sm:justify-start">
          {/* The wrapper is as wide as the number, so the currency stands right after it. */}
          <span
            className={cn(
              // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
              'relative inline-block h-[52px] min-w-0 overflow-hidden whitespace-pre border-b-2 border-transparent font-bold tabular-nums after:invisible after:content-[attr(data-value)] focus-within:border-primary',
              // Below 360 px the number has 188 px beside the currency.
              // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
              text.length <= 7 && 'text-[44px]',
              // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
              text.length > 7 && text.length <= 9 && 'text-[34px] min-[360px]:text-[44px]',
              // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
              text.length > 9 && 'text-[28px] min-[360px]:text-[34px]',
              // After the size: `cn` drops a line height that stands before it.
              // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
              'leading-[50px]',
              // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
              error && 'border-destructive',
            )}
            // Stryker disable next-line ConditionalExpression,LogicalOperator: the width of the number only; happy-dom computes no layout.
            data-value={text || zero}
          >
            <input
              ref={heroRef}
              id={amountId}
              value={text}
              disabled={disabled || disableAmount}
              onChange={(e) => {
                setTyping(true)
                onAmountChange(e.target.value)
              }}
              onMouseDown={takeWhole}
              onFocus={() => setFocused(true)}
              onBlur={(e) => {
                onAmountBlur?.()
                setTyping(false)
                // The window lost the focus, not the field: coming back must not select the amount.
                if (document.activeElement !== e.currentTarget) setFocused(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setTyping(false)
              }}
              placeholder={zero}
              type="text"
              inputMode="decimal"
              enterKeyHint="next"
              autoComplete="off"
              data-testid="amount-currency-amount-input"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className="absolute inset-0 w-full bg-transparent p-0 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
            />
          </span>
          <Select
            value={currency}
            onValueChange={(v) => onCurrencyChange(v as Currency)}
            disabled={(disabled ?? false) || (disableCurrency ?? false)}
          >
            <SelectTrigger
              // The longest code fits, so another currency moves nothing.
              className={cn(
                // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                'h-11 w-fit min-w-[92px] shrink-0 justify-start gap-1 border-0 bg-transparent px-1 text-[22px] font-semibold shadow-none',
                // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
                disableCurrency && '[&>svg:last-child]:hidden',
              )}
              aria-label={
                disableCurrency ? t`Валюта: ${currency}, змінити не можна` : t`Валюта: ${currency}`
              }
            >
              <SelectValue />
              {disableCurrency && (
                <Lock
                  className="h-4 w-4 opacity-60"
                  aria-hidden
                  data-testid="amount-currency-lock"
                />
              )}
            </SelectTrigger>
            <SelectContent>
              {CURRENCIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {error && (
          <p
            id={errorId}
            role="alert"
            className="mt-1 flex items-center justify-center gap-2 text-[13px] text-destructive sm:justify-start"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
            <span data-testid={errorTestId}>{error}</span>
          </p>
        )}
        {(currency === 'EUR' || currency === 'UAH') && (
          // Two lines are always reserved: the rate, then the sum in dollars once it is typed.
          <div className="mt-1 min-h-10 text-[13px] leading-5 text-muted-foreground">
            {isFetching && (
              <Skeleton
                className="mx-auto h-4 w-48 rounded sm:mx-0"
                data-testid="amount-rate-loading"
              />
            )}
            {!isFetching && rates && (
              <>
                <p>
                  {rateDate ? t`Курс НБУ на ${rateDate}: ${rate}` : t`Приблизний курс: ${rate}`}
                </p>
                {convertedUsd && <p>≈ {formatMoney(convertedUsd, 'USD', locale)}</p>}
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[1fr_110px] gap-3">
        <div className="space-y-1.5">
          <Label
            htmlFor={amountId}
            className="text-xs text-muted-foreground"
            onMouseDown={keepFieldFocus}
          >
            {resolvedLabel}
          </Label>
          <Input
            id={amountId}
            value={amount}
            onChange={(e) => {
              setTyping(true)
              onAmountChange(e.target.value)
            }}
            onMouseDown={takeWhole}
            onBlur={() => setTyping(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setTyping(false)
            }}
            placeholder={placeholder}
            type="text"
            inputMode={wholeNumber ? 'numeric' : 'decimal'}
            disabled={disabled || disableAmount}
            data-testid="amount-currency-amount-input"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={cn(FIELD, inputClassName)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={currencyId} className="text-xs text-muted-foreground">
            {resolvedCurrencyLabel}
          </Label>
          <Select
            value={currency}
            onValueChange={(v) => onCurrencyChange(v as Currency)}
            disabled={(disabled ?? false) || (disableCurrency ?? false)}
          >
            <SelectTrigger id={currencyId} className={FIELD}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CURRENCIES.map((c) => (
                <SelectItem key={c} value={c} className="text-sm">
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {error && (
        <p
          id={errorId}
          role="alert"
          className="text-[11px] text-destructive"
          data-testid={errorTestId}
        >
          {error}
        </p>
      )}

      {/* USDT peg notice */}
      {currency === 'USDT' && (
        <div className="flex items-center gap-2 rounded-md border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-xs text-blue-400">
          <span className="font-medium">1 USDT = 1 USD</span>
          <span className="text-muted-foreground">
            <Trans>ERC-20, прив’язаний до долара</Trans>
          </span>
        </div>
      )}

      {/* Conversion hint for EUR/UAH/USD */}
      {needsRate && (isFetching || rates) && (
        <div
          className={cn(
            'flex items-center gap-2 rounded-md border px-3 py-2 text-xs',
            isFetching ? 'border-border/50' : 'border-blue-500/20 bg-blue-500/5 text-blue-400',
          )}
        >
          {isFetching ? (
            <Skeleton className="h-3.5 w-48 rounded" />
          ) : rates ? (
            <>
              {convertedUsd && currency !== 'USD' && (
                <span className="font-medium">≈ {formatMoney(convertedUsd, 'USD', locale)}</span>
              )}
              <span className={currency !== 'USD' ? 'text-muted-foreground' : 'font-medium'}>
                {rate ?? '1 USD = 1 USD'}
              </span>
              <span className="ml-auto text-muted-foreground/60">{rateDate}</span>
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}
