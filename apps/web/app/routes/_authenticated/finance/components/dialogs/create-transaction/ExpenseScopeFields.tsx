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
import { ManagerPayoutReceiverField } from './ManagerPayoutFields'
import type { UserOption } from './shared'

// Owner 2026-12-12: "I don't understand how to register expenses that are split between the owner
// and the manager." An ADMIN EXPENSE says who carries it (`expenseScope`): the company (owner
// only), one project (split with its manager), or a settlement with one manager. The PROJECT
// picker lives in `ProjectSelectSection`; the settlement manager and its kind live here.
export function useExpenseScopeState(initialScope: ExpenseScope) {
  const [expenseScope, setExpenseScope] = useState<ExpenseScope>(initialScope)
  // OTHER mirrors the server default for a MANAGER_SETTLEMENT row with no kind.
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('OTHER')
  function resetExpenseScope() {
    setExpenseScope(initialScope)
    setExpenseCategory('OTHER')
  }
  return { expenseScope, setExpenseScope, expenseCategory, setExpenseCategory, resetExpenseScope }
}

export function ExpenseScopeFields({
  expenseScope,
  setExpenseScope,
  expenseCategory,
  setExpenseCategory,
  setProjectId,
  receiverId,
  setReceiverId,
  clearFieldError,
  fieldErrors,
  managers,
  isManager = false,
}: {
  expenseScope: ExpenseScope
  setExpenseScope: (v: ExpenseScope) => void
  expenseCategory: ExpenseCategory
  setExpenseCategory: (v: ExpenseCategory) => void
  setProjectId: (v: string) => void
  receiverId: string
  setReceiverId: (v: string) => void
  clearFieldError: (field: string) => void
  fieldErrors: Record<string, string>
  managers: UserOption[]
  /** A MANAGER's expense is always PROJECT (the API refuses any other scope): no choice shown. */
  isManager?: boolean
}) {
  const { t } = useLingui()
  if (isManager) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="create-transaction-expense-scope-hint"
      >
        <Trans>Витрата за вашим проєктом ділиться з CheekyCheeseIT за вашою часткою.</Trans>
      </p>
    )
  }
  const scopeLabels: Record<ExpenseScope, string> = {
    GENERAL: t`Компанія (лише власник)`,
    PROJECT: t`Проєкт (спільно з менеджером)`,
    MANAGER_SETTLEMENT: t`Розрахунок з менеджером`,
  }
  const scopeHints: Record<ExpenseScope, string> = {
    GENERAL: t`Витрату несе лише власник. Частки менеджерів не змінюються.`,
    PROJECT: t`Витрата зменшує прибуток проєкту й ділиться з менеджером за його часткою.`,
    MANAGER_SETTLEMENT: t`Конвертація, збір чи податок під час розрахунку з менеджером. Ділиться за його часткою за замовчуванням.`,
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
            // A scope's target (project / manager) and settlement kind never carry over to another scope.
            setExpenseScope(v as ExpenseScope)
            setExpenseCategory('OTHER')
            setProjectId('')
            setReceiverId('')
            clearFieldError('project')
            clearFieldError('receiver')
          }}
        >
          <SelectTrigger
            className="h-9 text-sm"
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

      {expenseScope === 'MANAGER_SETTLEMENT' && (
        <>
          <ManagerPayoutReceiverField
            receiverId={receiverId}
            setReceiverId={setReceiverId}
            clearFieldError={clearFieldError}
            fieldErrors={fieldErrors}
            managers={managers}
          />
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              <Trans>Тип витрати на розрахунок</Trans>
            </Label>
            <Select
              value={expenseCategory}
              onValueChange={(v) => setExpenseCategory(v as ExpenseCategory)}
            >
              <SelectTrigger
                className="h-9 text-sm"
                aria-label={t`Тип витрати на розрахунок`}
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
