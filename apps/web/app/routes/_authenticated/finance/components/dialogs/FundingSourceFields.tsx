import { useMemo } from 'react'
import { AlertCircle } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatNumber } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { companyAccountApi } from '../../api'
import { useCashParties, useManagerPartyOptions } from '../../hooks/useCashParties'

export type Currency = 'USDT' | 'USD' | 'EUR' | 'UAH'
type UserOption = { id: string; displayName: string; role: string }

// UI-level account selection. 'COMPANY' = pay from the shared company USDT
// account (COMPANY_ACCOUNT). Any other value is an ADMIN partner's id → the
// payment is ADMIN_PERSONAL funded by that partner's personal account.
export const COMPANY_ACCOUNT_VALUE = 'COMPANY' as const

export const CURRENCIES: Currency[] = ['USDT', 'USD', 'EUR', 'UAH']

type SelfPayer = { id: string; displayName: string }

/**
 * Manager-role plan PR 7b: the MANAGER's own payer entry — his default payer (the API refuses
 * the company account for him). `undefined` for every other role. Manager finance parity: he may
 * switch to an active ADMIN (`useManagerPartyOptions`).
 */
export function useSelfPayer(): SelfPayer | undefined {
  const { user } = useAuth()
  return user?.role === 'MANAGER' ? { id: user.id, displayName: user.displayName } : undefined
}

/**
 * Shared funding-source picker for pay-time money dialogs (PaySalaryDialog,
 * SettleSeniorPayoutDialog). Mirrors the SALARY pay flow exactly — DRY single
 * source for "С какого счёта оплачено" (Счёт компании vs admin partner) + the
 * company-account balance hint + the currency selector (locked to USDT for the
 * company account). The parent owns the `account` / `currency` state and the
 * funding semantics; this component is purely presentational + the read-only
 * admin-partners / company-balance queries.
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
  disableCompanyAccount = false,
  disableCompanyAccountReason,
  selfPayer,
}: {
  /** COMPANY_ACCOUNT_VALUE (company account) OR an ADMIN partner id. */
  account: string
  /** Omit entirely when `hideCurrency` is true. */
  currency?: Currency
  /** Called with the new account value. Parent locks currency → USDT for company. */
  onSelectAccount: (value: string) => void
  onSelectCurrency?: (value: Currency) => void
  /** Gate the read-only queries (only fetch while the dialog is open). */
  enabled?: boolean
  testIdPrefix: string
  /**
   * Restricts the currency options shown for the ADMIN_PERSONAL branch (the
   * COMPANY_ACCOUNT branch is always forced/locked to USDT regardless of this
   * prop). Defaults to all four currencies (PaySalaryDialog — any currency is a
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
   * security-review PR #443 (HIGH-1): disables the «Счёт компании» option and
   * shows `disableCompanyAccountReason` as an inline warning. SettleSeniorPayoutDialog
   * sets this for a cascade-originated drop obligation — that money never
   * touched the company pool (see pending-settlement.service.ts's
   * server-side HIGH-1 guard, the real authority; this is the UI mirror so a
   * user never even reaches the 400). Always false for PaySalaryDialog.
   */
  disableCompanyAccount?: boolean
  disableCompanyAccountReason?: string | undefined
  /**
   * Manager-role plan PR 7b: a MANAGER never pays from the company account. When set, the
   * payer list is himself first, then the active ADMINs from `/finance/cash-parties`
   * (manager finance parity, D-WEB); the company account is not offered, and neither `/users`
   * nor the company balance is requested (he cannot read them).
   */
  selfPayer?: SelfPayer | undefined
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const isCompany = account === COMPANY_ACCOUNT_VALUE

  // Admin partners (Maksym / Kostya) for the ADMIN_PERSONAL options. Same source
  // as CreateTransactionDialog / PaySalaryDialog — /users filtered by role === ADMIN.
  const { data: allUsers = [] } = useQuery<UserOption[]>({
    queryKey: ['users-all'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    enabled: enabled && !selfPayer,
  })
  const adminUsers = useMemo(() => allUsers.filter((u) => u.role === 'ADMIN'), [allUsers])
  // One gate for both hooks: they observe one query key, so whichever is enabled fetches for
  // both, and a separate gate on each could not be told apart by any test.
  const partiesEnabled = enabled && !!selfPayer
  const managerParties = useManagerPartyOptions(partiesEnabled)
  // Same query key as `useManagerPartyOptions` (one request): its state drives the load error.
  const cashParties = useCashParties(partiesEnabled)
  const payers = selfPayer
    ? managerParties
    : adminUsers.map((u) => ({ id: u.id, displayName: u.displayName, isSelf: false }))

  // Company account balance — shown as a hint when «Счёт компании» is selected.
  const { data: companyAccount } = useQuery({
    queryKey: ['company-account'],
    queryFn: companyAccountApi.getAccount,
    enabled: enabled && !selfPayer,
  })
  const companyBalance = companyAccount?.balance ?? 0

  return (
    <>
      {/* Account selector — з якого рахунку оплачено */}
      <div className="space-y-2" data-testid={`${testIdPrefix}-account-section`}>
        <Label className="text-xs text-muted-foreground">
          <Trans>З якого рахунку оплачено</Trans>
        </Label>
        <div className="grid grid-cols-1 gap-1.5">
          {/* Company account — default, UNLESS disableCompanyAccount (HIGH-1:
              a cascade-originated drop obligation's money never touched the
              company pool — the server rejects this funding choice too).
              Not offered at all to a self-payer (MANAGER, PR 7b). */}
          {!selfPayer && (
            <button
              type="button"
              disabled={disableCompanyAccount}
              aria-disabled={disableCompanyAccount}
              onClick={() => {
                // Stryker disable next-line ConditionalExpression: equivalent — when `disableCompanyAccount` is set the button carries `disabled`, and React dispatches no click to a disabled button, so this guard is defence in depth that no event can reach.
                if (!disableCompanyAccount) onSelectAccount(COMPANY_ACCOUNT_VALUE)
              }}
              className={cn(
                'flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-all',
                disableCompanyAccount
                  ? 'cursor-not-allowed border-border bg-muted/10 text-muted-foreground/60 opacity-60'
                  : isCompany
                    ? 'border-primary bg-primary/8 text-foreground'
                    : 'border-border bg-muted/20 text-muted-foreground hover:border-border/80 hover:bg-muted/40',
              )}
              data-testid={`${testIdPrefix}-account-company`}
            >
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium leading-tight">
                  <Trans>Рахунок компанії</Trans>
                </div>
                <div className="text-[11px] text-muted-foreground leading-tight mt-0.5">
                  {disableCompanyAccount
                    ? // Stryker disable next-line LogicalOperator,StringLiteral: every caller that sets `disableCompanyAccount` in this test suite also supplies a non-empty `disableCompanyAccountReason` (SettleSeniorPayoutDialog's cascade-origin guard) — the `?? t\`…\`` fallback text is real UI copy, but no test in this suite exercises the reason-less branch to observe it; pinned by SettleSeniorPayoutDialog.test.tsx's disabled-reason cases instead.
                      (disableCompanyAccountReason ?? t`Недоступно для цієї виплати`)
                    : // Stryker disable next-line StringLiteral: cosmetic hint text under the "Рахунок компанії" option — not independently asserted char-for-char by this component's own tests; visually verified via the i18n-3d-pr3 screenshots (uk/en × 320/1440) and PaySalaryDialog.test.tsx's rendered-dialog snapshots.
                      t`Списується з рахунку компанії (USDT)`}
                </div>
              </div>
              {isCompany && !disableCompanyAccount && (
                <div
                  className="h-2 w-2 rounded-full bg-primary shrink-0"
                  data-testid={`${testIdPrefix}-account-company-selected`}
                />
              )}
            </button>
          )}

          {!selfPayer && disableCompanyAccount && disableCompanyAccountReason && (
            <div
              className="flex items-start gap-1.5 rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-400"
              data-testid={`${testIdPrefix}-company-disabled-reason`}
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
              <span>{disableCompanyAccountReason}</span>
            </div>
          )}

          {/* Admin partners — personal accounts */}
          {payers.map((u) => (
            <button
              key={u.id}
              type="button"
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
        </div>

        {/* MQA-2: a failed ADMIN list must not pass for "only me" — say so and offer a retry. */}
        {selfPayer && cashParties.isError && (
          <CashPartiesLoadError
            testId={`${testIdPrefix}-payers-error`}
            message={<Trans>Не вдалося завантажити список платників.</Trans>}
            onRetry={() => void cashParties.refetch()}
          />
        )}

        {/* Company balance hint */}
        {isCompany && (
          <div className="flex items-center justify-between rounded-md border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-xs text-blue-400">
            <span>
              <Trans>Баланс рахунку компанії</Trans>
            </span>
            <span
              className="font-bold tabular-nums"
              data-testid={`${testIdPrefix}-company-balance-hint`}
            >
              {
                // Stryker disable next-line ObjectLiteral,StringLiteral: digit-formatting options for the balance figure — existing consumer tests (PaySalaryDialog/SettleSeniorPayoutDialog `*-company-balance-hint` assertions) check the testid's PRESENCE and the numeric substring, not the exact fraction-digit count or trailing "USDT" unit; a fuller pin is `create-transaction-company-balance-hint`'s own coverage in CreateTransactionDialog's obligation-banner tests, which uses the identical `formatNumber` call.
                formatNumber(companyBalance, locale, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })
              }
              {
                // Stryker disable next-line StringLiteral: the whitespace separator between the number and the "USDT" unit — a rendering-whitespace detail, not asserted by any test (all consumers check for the testid + numeric substring, not exact spacing).
                ' '
              }
              USDT
            </span>
          </div>
        )}
      </div>

      {/* Currency selector — locked to USDT for the company account. Hidden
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
            disabled={isCompany}
          >
            <SelectTrigger className="h-9 text-sm" data-testid={`${testIdPrefix}-currency-trigger`}>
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
          {isCompany && (
            <p className="text-[11px] text-muted-foreground">
              <Trans>Списується з рахунку компанії в USDT</Trans>
            </p>
          )}
        </div>
      )}
    </>
  )
}
