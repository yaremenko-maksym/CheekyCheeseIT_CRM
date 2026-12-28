import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ExpenseCategory, ExpenseScope } from '@crm/shared'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import type { ManagerPartyOption } from '../../../hooks/useCashParties'
import { ManagerPayoutReceiverField } from './ManagerPayoutFields'
import type { UserOption } from './shared'

// Owner 2026-12-12: "I don't understand how to register expenses that are split between the owner
// and the manager." An ADMIN EXPENSE says who carries it (`expenseScope`): the company (owner
// only, GENERAL) or shared with one manager (MANAGER_SETTLEMENT; addendum: "pick a manager here,
// not a project"). An ADMIN is never offered PROJECT. Manager finance parity (D-EXP): a MANAGER
// picks PROJECT or MANAGER_SETTLEMENT locked to himself (never GENERAL) and names who paid.
export function useExpenseScopeState(initialScope: ExpenseScope) {
  const [expenseScope, setExpenseScope] = useState<ExpenseScope>(initialScope)
  // OTHER mirrors the server default for a MANAGER_SETTLEMENT row with no kind.
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('OTHER')
  // MANAGER only: the paying party id; '' = himself (the request then carries no `payerAdminId`).
  const [payerId, setPayerId] = useState('')
  function resetExpenseScope() {
    setExpenseScope(initialScope)
    setExpenseCategory('OTHER')
    setPayerId('')
  }
  return {
    expenseScope,
    setExpenseScope,
    expenseCategory,
    setExpenseCategory,
    payerId,
    setPayerId,
    resetExpenseScope,
  }
}

export function ExpenseScopeFields({
  expenseScope,
  setExpenseScope,
  expenseCategory,
  setExpenseCategory,
  receiverId,
  setReceiverId,
  clearFieldError,
  fieldErrors,
  managers,
  isManager = false,
  payerId = '',
  setPayerId,
  managerParties = [],
  managerPartiesLoadFailed,
  managerPartiesRetrying,
  onRetryManagerParties,
}: {
  expenseScope: ExpenseScope
  setExpenseScope: (v: ExpenseScope) => void
  expenseCategory: ExpenseCategory
  setExpenseCategory: (v: ExpenseCategory) => void
  receiverId: string
  setReceiverId: (v: string) => void
  clearFieldError: (field: string) => void
  fieldErrors: Record<string, string>
  managers: UserOption[]
  /** A MANAGER chooses PROJECT or MANAGER_SETTLEMENT (locked to himself) — never GENERAL. */
  isManager?: boolean
  /** MANAGER only: the chosen payer id ('' = himself). */
  payerId?: string
  // Required: the only caller spreads `useExpenseScopeState`, which always carries it.
  setPayerId: (v: string) => void
  /** MANAGER only (`useManagerPartyOptions`): himself first, then the active ADMINs. */
  managerParties?: ManagerPartyOption[]
  /** MANAGER only: `/finance/cash-parties` failed — the payer list holds only himself. */
  managerPartiesLoadFailed?: boolean
  managerPartiesRetrying?: boolean
  onRetryManagerParties?: () => void
}) {
  const { t } = useLingui()
  const selfId = managerParties.find((p) => p.isSelf)?.id ?? ''
  const scopeLabels: Partial<Record<ExpenseScope, string>> = isManager
    ? {
        // en: My project / Without a project
        PROJECT: t`Мій проєкт`,
        MANAGER_SETTLEMENT: t`Без проєкту`,
      }
    : {
        GENERAL: t`Компанія (лише власник)`,
        MANAGER_SETTLEMENT: t`Спільно з менеджером`,
      }
  const scopeHints: Partial<Record<ExpenseScope, string>> = isManager
    ? {
        // en: An expense on your project is split with CheekyCheeseIT in proportion to your share.
        PROJECT: t`Витрата за вашим проєктом ділиться з CheekyCheeseIT за вашою часткою.`,
        // en: An expense without a project is split with CheekyCheeseIT in proportion to your share.
        MANAGER_SETTLEMENT: t`Витрата без проєкту ділиться з CheekyCheeseIT за вашою часткою.`,
      }
    : {
        GENERAL: t`Витрату несе лише власник. Частки менеджерів не змінюються.`,
        // en: Split with the selected manager in proportion to their share.
        MANAGER_SETTLEMENT: t`Витрата ділиться з обраним менеджером за його часткою.`,
      }
  const kindLabels: Record<ExpenseCategory, string> = {
    CURRENCY_CONVERSION: t`Конвертація валюти`,
    TRANSFER_FEE: t`Збір за переказ`,
    TAX: t`Податок`,
    OTHER: t`Інше`,
  }
  return (
    <>
      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">
          <Trans>Хто несе витрату</Trans>
        </Label>
        <Select
          value={expenseScope}
          onValueChange={(v) => {
            // The manager and the kind never carry over to another scope.
            setExpenseScope(v as ExpenseScope)
            setExpenseCategory('OTHER')
            // A MANAGER's settlement is always with himself (D-WEB): no manager picker.
            setReceiverId(isManager && v === 'MANAGER_SETTLEMENT' ? selfId : '')
            clearFieldError('receiver')
          }}
        >
          <SelectTrigger
            className="min-h-[44px] sm:min-h-0"
            aria-label={t`Хто несе витрату`}
            data-testid="create-transaction-expense-scope-trigger"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(scopeLabels) as ExpenseScope[]).map((s) => (
              <SelectItem key={s} value={s} className="text-sm">
                {scopeLabels[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p
          className="text-[11px] text-muted-foreground"
          data-testid="create-transaction-expense-scope-hint"
        >
          {scopeHints[expenseScope]}
        </p>
      </div>

      {isManager && (
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">
            <Trans>Хто оплатив</Trans>
          </Label>
          <Select value={payerId || selfId} onValueChange={setPayerId}>
            <SelectTrigger
              className="min-h-[44px] sm:min-h-0"
              aria-label={t`Хто оплатив`}
              data-testid="create-transaction-expense-payer-trigger"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {managerParties.map((p) => (
                <SelectItem key={p.id} value={p.id} className="text-sm">
                  {p.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {managerPartiesLoadFailed && onRetryManagerParties && (
            <CashPartiesLoadError
              testId="create-transaction-expense-payers-error"
              message={<Trans>Не вдалося завантажити список платників.</Trans>}
              retrying={managerPartiesRetrying}
              onRetry={onRetryManagerParties}
            />
          )}
        </div>
      )}

      {expenseScope === 'MANAGER_SETTLEMENT' && (
        <>
          {!isManager && (
            <ManagerPayoutReceiverField
              receiverId={receiverId}
              setReceiverId={setReceiverId}
              clearFieldError={clearFieldError}
              fieldErrors={fieldErrors}
              managers={managers}
            />
          )}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              <Trans>Вид витрати</Trans>
            </Label>
            <Select
              value={expenseCategory}
              onValueChange={(v) => setExpenseCategory(v as ExpenseCategory)}
            >
              <SelectTrigger
                className="min-h-[44px] sm:min-h-0"
                aria-label={t`Вид витрати`}
                data-testid="create-transaction-expense-kind-trigger"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(kindLabels) as ExpenseCategory[]).map((c) => (
                  <SelectItem key={c} value={c} className="text-sm">
                    {kindLabels[c]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      )}
    </>
  )
}
