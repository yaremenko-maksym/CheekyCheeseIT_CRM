import { Trans } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { cn } from '@/lib/utils'
import { FIELD, PAYER_PLACE } from '@/components/finance/write-dialog-styles'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { useLoadError } from '@/hooks/use-load-error'
import { useCashParties, useManagerPartyOptions } from '../../hooks/useCashParties'

export type Currency = 'USDT' | 'USD' | 'EUR' | 'UAH'

export const CURRENCIES: Currency[] = ['USDT', 'USD', 'EUR', 'UAH']

type SelfPayer = { id: string; displayName: string }

/**
 * Manager-role plan PR 7b: the MANAGER's own payer entry — his default payer. `undefined` for
 * every other role. Manager finance parity: he may
 * switch to an active ADMIN (`useManagerPartyOptions`).
 */
export function useSelfPayer(): SelfPayer | undefined {
  const { user } = useAuth()
  return user?.role === 'MANAGER' ? { id: user.id, displayName: user.displayName } : undefined
}

/**
 * The payer id a pay-time dialog starts with: the viewer himself for a MANAGER (PR 7b) and for an
 * ADMIN (there is exactly one ADMIN, owner decision 2026-12-16), '' (nothing picked) for every
 * other viewer. A hand pick always wins. Only the default moves: an ADMIN's payer list stays the
 * active ADMINs (`useSelfPayer` stays MANAGER-only). An ADMIN's default applies only once
 * his own card is in that list: a failed, loading or foreign list must not submit a payer the UI
 * never showed. It only reads the list `FundingSourceFields` loads (same query key) and never
 * fetches itself, so a closed dialog asks for nothing.
 */
export function useDefaultPayerId(): string {
  const { user } = useAuth()
  // Observer disabled: never fetches, so '' unless a mounted picker keeps the list loaded.
  const { data: admins } = useCashParties(false)
  if (user?.role === 'MANAGER') return user.id
  return user?.role === 'ADMIN' && admins?.some((u) => u.id === user.id) ? user.id : ''
}

/**
 * Shared funding-source picker for pay-time money dialogs (PaySalaryDialog,
 * SettleSeniorPayoutDialog). Mirrors the SALARY pay flow exactly — DRY single
 * source for "З якого рахунку оплачено" (an admin's personal account) + the
 * currency selector. The parent owns the `account` / `currency` state and the
 * funding semantics; this component is purely presentational + the read-only
 * payer-list queries.
 *
 * `testIdPrefix` keeps each consumer's testids distinct (e.g. `pay-salary-*`
 * vs `settle-senior-*`).
 */
export function FundingSourceFields({
  account,
  currency,
  onSelectAccount,
  onSelectCurrency,
  enabled = true,
  testIdPrefix,
  allowedCurrencies = CURRENCIES,
  hideCurrency = false,
  selfPayer,
  isInvalid,
}: {
  /** The payer's user id (an ADMIN, or the MANAGER himself), or '' when none is picked yet. */
  account: string
  /** Omit entirely when `hideCurrency` is true. */
  currency?: Currency
  /** Called with the picked payer's id. */
  onSelectAccount: (value: string) => void
  onSelectCurrency?: (value: Currency) => void
  /** Gate the read-only queries (only fetch while the dialog is open). */
  enabled?: boolean
  testIdPrefix: string
  /**
   * Restricts the currency options shown. Defaults to all four currencies (PaySalaryDialog — any currency is a
   * legitimate salary payout). Irrelevant when `hideCurrency` is set.
   */
  allowedCurrencies?: Currency[]
  /**
   * task-remove-settle-currency: hides the currency Select entirely.
   * SettleSeniorPayoutDialog sets this — a settle obligation is always
   * denominated in USDT (the picker was purely cosmetic; see
   * pending-settlement.service.ts), so there is nothing to pick. PaySalaryDialog
   * leaves this false — salary IS legitimately paid in different currencies.
   */
  hideCurrency?: boolean
  /**
   * Manager-role plan PR 7b: when set, the payer list is himself first, then the active ADMINs
   * (manager finance parity, D-WEB).
   */
  selfPayer?: SelfPayer | undefined
  /** A submit was refused because no payer is picked: the focus goes to the first one. */
  isInvalid?: boolean
}) {
  const { user } = useAuth()
  // `/finance/cash-parties` for every viewer: active ADMINs only, so no card the server refuses.
  const payersQuery = useCashParties(enabled)
  const payersError = useLoadError(payersQuery, enabled)
  // Same query key (one request), with the MANAGER himself put first.
  const managerParties = useManagerPartyOptions(enabled)
  const payers = selfPayer
    ? managerParties
    : (payersQuery.data ?? []).map((u) => ({ ...u, isSelf: u.id === user?.id }))

  return (
    <>
      {/* Account selector — з якого рахунку оплачено */}
      <div className="space-y-2" data-testid={`${testIdPrefix}-account-section`}>
        <Label id={`${testIdPrefix}-payers`} className="text-xs text-muted-foreground">
          <Trans>З якого рахунку оплачено</Trans>
        </Label>
        <div
          role="group"
          aria-labelledby={`${testIdPrefix}-payers`}
          className="grid grid-cols-1 gap-1.5"
        >
          {/* Admin partners — personal accounts */}
          {payers.map((u) => (
            <button
              key={u.id}
              type="button"
              aria-pressed={account === u.id}
              data-invalid={isInvalid || undefined}
              onClick={() => onSelectAccount(u.id)}
              className={cn(
                'flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-all',
                account === u.id
                  ? 'border-primary bg-primary/8 text-foreground'
                  : 'border-border bg-muted/20 text-muted-foreground hover:border-border/80 hover:bg-muted/40',
              )}
              data-testid={`${testIdPrefix}-account-admin-${u.id}`}
            >
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium leading-tight">{u.displayName}</div>
                <div className="text-[11px] text-muted-foreground leading-tight mt-0.5">
                  {u.isSelf ? (
                    <Trans>З вашого особистого рахунку</Trans>
                  ) : (
                    <Trans>З особистого рахунку партнера</Trans>
                  )}
                </div>
              </div>
              {account === u.id && <div className="h-2 w-2 rounded-full bg-primary shrink-0" />}
            </button>
          ))}
          {/* The two partners hold their place, so nothing below moves when the list comes. */}
          {payersQuery.isLoading && !payersError && (
            <span role="status" className="sr-only">
              <Trans>Завантажуємо платників</Trans>
            </span>
          )}
          {payersQuery.isLoading &&
            !payersError &&
            [1, 2].map((place) => (
              <div
                key={place}
                aria-hidden
                className={PAYER_PLACE}
                data-testid={`${testIdPrefix}-payer-skeleton`}
              />
            ))}
        </div>

        {/* MQA-2: a failed payer list must not pass for "only me" (or, for an ADMIN, for an
            empty list) — say so and offer a retry. */}
        {payersError && (
          <CashPartiesLoadError
            testId={`${testIdPrefix}-payers-error`}
            message={<Trans>Не вдалося завантажити список платників.</Trans>}
            retrying={payersQuery.isFetching}
            onRetry={() => void payersQuery.refetch()}
          />
        )}
      </div>

      {/* Currency selector. Hidden
          entirely for settle dialogs (task-remove-settle-currency): the
          obligation currency is always USDT, so there is nothing to pick. */}
      {!hideCurrency && (
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">
            <Trans>Валюта</Trans>
          </Label>
          <Select
            value={currency ?? 'USDT'}
            onValueChange={(v) => onSelectCurrency?.(v as Currency)}
          >
            <SelectTrigger className={FIELD} data-testid={`${testIdPrefix}-currency-trigger`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {allowedCurrencies.map((c) => (
                <SelectItem
                  key={c}
                  value={c}
                  className="text-sm"
                  data-testid={`${testIdPrefix}-currency-${c}`}
                >
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </>
  )
}
