import { useEffect, useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { kyivToday, formatDate, formatMoney, MAX_TRANSACTION_AMOUNT } from '@crm/shared'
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
import {
  convertAmount,
  dayRateStaleTime,
  type ExchangeRates,
} from '@/routes/_authenticated/finance/constants'

export const CURRENCIES = ['USDT', 'USD', 'EUR', 'UAH'] as const
export type Currency = (typeof CURRENCIES)[number]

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
  onCurrencyChange,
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
  onCurrencyChange: (v: Currency) => void
  label?: string
  currencyLabel?: string
  placeholder?: string
  /** For both controls: the amount and the currency. */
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
  const { i18n } = useLingui()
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

  const textError = wholeNumber
    ? undefined
    : amountTextError(String(amount), maxDecimals, maxAmount)
  // A half-typed group is not an error yet: neither message shows until blur, Enter or a click elsewhere.
  const [typing, setTyping] = useState(false)
  useEffect(
    () => {
      // A dialog's submit button can leave the focus here (`keepFieldFocus`), so there is no blur.
      const stopTyping = (event: MouseEvent) => {
        if ((event.target as Element).id !== amountId) setTyping(false)
      }
      document.addEventListener('click', stopTyping)
      return () => document.removeEventListener('click', stopTyping)
    },
    // Stryker disable next-line ArrayDeclaration: equivalent — `useId` never changes.
    [amountId],
  )
  const unfinished = typing && textError && UNFINISHED_GROUP.test(String(amount).trim())
  const error = unfinished ? undefined : textError ? i18n._(textError) : callerError
  const amountNum = (wholeNumber ? parseWholeNumber : parseStrictAmount)(String(amount))
  const convertedUsd =
    // Stryker disable next-line StringLiteral: equivalent — an unknown target converts as USD, and the hint is not shown for an amount in USD.
    !error && amountNum > 0 ? convertAmount(amountNum, currency, 'USD', rates)?.toFixed(2) : null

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
            className={cn('h-9 text-sm', error && 'border-destructive', inputClassName)}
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
            <SelectTrigger id={currencyId} className={inputClassName}>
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
            · <Trans>ERC-20, прив’язаний до долара</Trans>
          </span>
        </div>
      )}

      {/* Conversion hint for EUR/UAH/USD */}
      {needsRate && (isFetching || rates) && (
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-xs',
            isFetching ? 'border-border/50' : 'border-blue-500/20 bg-blue-500/5 text-blue-400',
          )}
        >
          {isFetching ? (
            <Skeleton className="h-3.5 w-48 rounded" />
          ) : rates ? (
            <>
              {convertedUsd && currency !== 'USD' && (
                <span className="font-medium whitespace-nowrap">
                  ≈ {formatMoney(convertedUsd, 'USD', locale)}&nbsp;·&nbsp;
                </span>
              )}
              <span
                className={
                  currency !== 'USD'
                    ? 'whitespace-nowrap text-muted-foreground'
                    : 'whitespace-nowrap font-medium'
                }
              >
                {currency === 'EUR'
                  ? `1 EUR = ${(parseFloat(rates.eurUah) / parseFloat(rates.usdUah)).toFixed(4)} USD`
                  : currency === 'USD'
                    ? '1 USD = 1 USD'
                    : `1 USD = ${parseFloat(rates.usdUah).toFixed(2)} UAH`}
              </span>
              {/* A stand-in has no day to name. USD converts 1 to 1, so nothing in it is approximate. */}
              {rates.stale && !rates.rateDate ? (
                currency !== 'USD' && (
                  <span className="ml-auto whitespace-nowrap text-muted-foreground">
                    <Trans>приблизний курс</Trans>
                  </span>
                )
              ) : (
                <span className="ml-auto whitespace-nowrap text-muted-foreground">
                  {fmtRateDate(rates.rateDate ?? rates.date, locale)}
                </span>
              )}
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}
