import { useCallback, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { CheckCircle2, Loader2, User, Building2, Zap, Sliders } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import {
  isUnfilledContractValue,
  type ContractVariableInfo,
  type ContractVariablesResponse,
} from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'
import { MissingFieldsBanner } from './MissingFieldsBanner'
import {
  useContractVariables,
  useMarkContractReady,
  useSaveContractCustomValues,
} from './useEmployeeContract'

// ─── Source icons / labels ─────────────────────────────────────────────────────

const SOURCE_ICON: Record<ContractVariableInfo['source'], React.ReactNode> = {
  user: <User className="h-3 w-3 text-blue-500" />,
  company: <Building2 className="h-3 w-3 text-purple-500" />,
  auto: <Zap className="h-3 w-3 text-emerald-500" />,
  custom: <Sliders className="h-3 w-3 text-amber-500" />,
  unknown: <Sliders className="h-3 w-3 text-muted-foreground" />,
}

const SOURCE_LABEL: Record<ContractVariableInfo['source'], MessageDescriptor> = {
  user: msg`Профіль співробітника`,
  company: msg`Дані компанії`,
  auto: msg`Авто`,
  // Stryker disable next-line StringLiteral: unreachable in the current UI —
  // `autoVariables` (the only caller of the `AutoFilledRow` that reads this
  // map) filters `v.source !== 'custom' && v.source !== 'unknown'`, so a
  // 'custom'-sourced variable never reaches this lookup. Kept in the map for
  // `Record<ContractVariableInfo['source'], …>` exhaustiveness (the union
  // has 5 members), not because it is displayed.
  custom: msg`Власна`,
  // Stryker disable next-line StringLiteral: same reasoning as 'custom' above.
  unknown: msg`Невідомо`,
} satisfies Record<ContractVariableInfo['source'], MessageDescriptor>

// ─── AutoFilledRow ─────────────────────────────────────────────────────────────

/** An empty company variable is not a field of this form: say who fills it in, and where. */
function CompanyVariableHint({ variableKey }: { variableKey: string }) {
  const { user } = useAuth()
  return (
    <p
      className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400"
      data-testid={`auto-var-company-hint-${variableKey}`}
    >
      {user?.role === 'ADMIN' ? (
        // A new tab: this form can hold unsaved values.
        <Trans>
          Заповніть на сторінці «
          <Link to="/admin/company" target="_blank" className="underline underline-offset-2">
            Реквізити компанії
          </Link>
          ».
        </Trans>
      ) : (
        <Trans>Заповнює адміністратор на сторінці «Реквізити компанії».</Trans>
      )}
    </p>
  )
}

function AutoFilledRow({ variable }: { variable: ContractVariableInfo }) {
  const { i18n } = useLingui()
  return (
    <div
      className="rounded-md px-2.5 py-2 hover:bg-muted/30 transition-colors"
      data-testid={`auto-var-row-${variable.key}`}
    >
      {/* Top row: token key + source badge + status */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <code className="min-w-0 break-all rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] text-primary">
            {`{{${variable.key}}}`}
          </code>
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            {SOURCE_ICON[variable.source]}
            {i18n._(SOURCE_LABEL[variable.source])}
          </span>
        </div>

        {variable.isEmpty ? (
          <Badge
            variant="outline"
            className="shrink-0 border-amber-500/50 text-amber-600 dark:text-amber-400 text-[10px] h-5 px-1.5"
            data-testid={`auto-var-empty-${variable.key}`}
          >
            <Trans>Не заповнено</Trans>
          </Badge>
        ) : (
          <div
            className="flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 shrink-0"
            data-testid={`auto-var-filled-${variable.key}`}
          >
            <CheckCircle2 className="h-3 w-3" />
            <Trans>Заповнено</Trans>
          </div>
        )}
      </div>

      {/* Resolved value; the API withholds a filled company value from a non-admin */}
      {variable.isEmpty || !variable.value ? (
        <p
          className="mt-0.5 text-[11px] text-muted-foreground"
          data-testid={`auto-var-label-${variable.key}`}
        >
          {variable.label}
        </p>
      ) : (
        <div className="mt-0.5 space-y-0.5">
          <p
            className="break-words text-sm text-foreground"
            data-testid={`auto-var-value-${variable.key}`}
          >
            {variable.value}
          </p>
          <p className="text-[11px] text-muted-foreground">{variable.label}</p>
        </div>
      )}
      {variable.isEmpty && variable.source === 'company' && (
        <CompanyVariableHint variableKey={variable.key} />
      )}
    </div>
  )
}

// ─── Props ─────────────────────────────────────────────────────────────────────

export interface ContractFillFormProps {
  userId: string
  /** Current saved customValues from employee_contracts row */
  savedCustomValues: Record<string, string>
  /** Called when PATCH custom-values + POST ready both succeed */
  onReady: () => void
}

// ─── ContractFillForm ──────────────────────────────────────────────────────────

export function ContractFillForm({ userId, savedCustomValues, onReady }: ContractFillFormProps) {
  const { t } = useLingui()
  const variablesQuery = useContractVariables(userId)
  const saveCustomMutation = useSaveContractCustomValues(userId)
  const markReadyMutation = useMarkContractReady(userId)

  // Local state for custom variable inputs — pre-populated from saved values.
  const [customInputs, setCustomInputs] = useState<Record<string, string>>(savedCustomValues)

  // Sync from server when query refreshes (after save/revert).
  const [syncedValues, setSyncedValues] = useState(savedCustomValues)
  if (syncedValues !== savedCustomValues) {
    setSyncedValues(savedCustomValues)
    setCustomInputs(savedCustomValues)
  }

  const data: ContractVariablesResponse | undefined = variablesQuery.data

  // Separate auto-filled vs custom/unknown variables.
  const autoVariables = useMemo(
    () => (data?.variables ?? []).filter((v) => v.source !== 'custom' && v.source !== 'unknown'),
    [data],
  )

  const customVariables = useMemo(
    () => (data?.variables ?? []).filter((v) => v.source === 'custom' || v.source === 'unknown'),
    [data],
  )

  // Resolve effective value for a custom variable: local input > saved > defaultValue > ''.
  const resolveCustomValue = useCallback(
    (key: string): string => {
      // A template may name a variable `constructor`: read own keys only, not Object.prototype.
      const local = Object.hasOwn(customInputs, key) ? customInputs[key] : undefined
      if (local !== undefined) return local
      const def = data?.customVariables.find((cv) => cv.key === key)
      return def?.defaultValue ?? ''
    },
    [customInputs, data],
  )

  // Determine which variables are still empty or a `[ВПИШИ` stub (block gate) — the same
  // predicate the server mark-ready guard uses (QA-LOW-1).
  const missingVariables: ContractVariableInfo[] = useMemo(() => {
    if (!data) return []
    return data.variables.filter((v) => {
      if (v.source === 'custom' || v.source === 'unknown') {
        return isUnfilledContractValue(resolveCustomValue(v.key))
      }
      // Nobody can fill in a company variable here; the server refuses mark-ready with its own message.
      return v.source !== 'company' && v.isEmpty
    })
  }, [data, resolveCustomValue])

  const isBlocked = missingVariables.length > 0
  // Stryker disable next-line ConditionalExpression: an empty variable of any other source already blocks the form, so dropping the source check changes nothing on screen.
  const hasEmptyCompanyVariable = autoVariables.some((v) => v.source === 'company' && v.isEmpty)
  const isBusy = saveCustomMutation.isPending || markReadyMutation.isPending

  const handleSubmit = useCallback(async () => {
    if (isBlocked || isBusy) return

    // Build final custom values map.
    // Include ALL variable keys the user filled in:
    //   1. Known custom variables (registered in template customVariables).
    //   2. Unknown variables (tokens found in body but not registered) — the
    //      user may have typed values for them; discard them silently would
    //      lose data (bug #3 / review finding MED).
    const finalValues: Record<string, string> = {}

    // Pass 1: registered custom variables (with defaultValue support).
    for (const cv of data?.customVariables ?? []) {
      finalValues[cv.key] = resolveCustomValue(cv.key)
    }

    // Pass 2: unknown variables that the user explicitly filled in.
    for (const v of data?.variables ?? []) {
      if (v.source === 'unknown') {
        const val = resolveCustomValue(v.key).trim()
        if (val) finalValues[v.key] = val
      }
    }

    // QA-LOW-3: a refused save / mark-ready is already toasted by the mutation's onError;
    // swallow the rejection here so it does not surface as an unhandled promise rejection.
    try {
      await saveCustomMutation.mutateAsync(finalValues)
      await markReadyMutation.mutateAsync(undefined)
    } catch {
      return
    }
    onReady()
  }, [isBlocked, isBusy, data, resolveCustomValue, saveCustomMutation, markReadyMutation, onReady])

  // ── Loading ──────────────────────────────────────────────────────────────────

  if (variablesQuery.isLoading) {
    return (
      <div className="space-y-2" data-testid="contract-fill-form-loading">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-9 w-36" />
      </div>
    )
  }

  if (variablesQuery.error || !data) {
    return (
      <p className="text-sm text-destructive" data-testid="contract-fill-form-error">
        <Trans>Не вдалося завантажити змінні контракту</Trans>
      </p>
    )
  }

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4" data-testid="contract-fill-form">
      {/* Missing fields banner — client-side gate summary */}
      <MissingFieldsBanner missingVariables={missingVariables} userId={userId} />

      {/* Section: automatically filled variables */}
      {autoVariables.length > 0 && (
        <div>
          <p className="mb-1.5 px-1 text-xs font-semibold text-foreground">
            <Trans>Заповнено автоматично</Trans>
          </p>
          <div className="space-y-0.5 rounded-md border border-border/50 bg-muted/20 p-1">
            {autoVariables.map((v) => (
              <AutoFilledRow key={v.key} variable={v} />
            ))}
          </div>
        </div>
      )}

      {/* Section: custom variables that require manual input */}
      {customVariables.length > 0 && (
        <div>
          <p className="mb-1.5 px-1 text-xs font-semibold text-foreground">
            <Trans>Потребує заповнення</Trans>
          </p>
          <div className="space-y-3 rounded-md border border-border/50 bg-muted/20 p-3">
            {customVariables.map((v) => {
              const val = resolveCustomValue(v.key)
              const isEmpty = isUnfilledContractValue(val)
              return (
                <div key={v.key} className="space-y-1" data-testid={`custom-input-row-${v.key}`}>
                  <Label htmlFor={`cv-input-${v.key}`} className="flex items-center gap-2 text-xs">
                    <code className="min-w-0 break-all rounded bg-amber-500/15 px-1 font-mono text-[11px] text-amber-700 dark:text-amber-300">
                      {`{{${v.key}}}`}
                    </code>
                    {v.label}
                    {isEmpty && (
                      <span className="text-[10px] font-normal text-amber-600 dark:text-amber-400">
                        <Trans>обов’язково</Trans>
                      </span>
                    )}
                  </Label>
                  <Input
                    id={`cv-input-${v.key}`}
                    value={val}
                    onChange={(e) =>
                      setCustomInputs((prev) => ({ ...prev, [v.key]: e.target.value }))
                    }
                    placeholder={
                      data.customVariables.find((cv) => cv.key === v.key)?.defaultValue ??
                      t`Введіть ${v.label.toLowerCase()}`
                    }
                    className={
                      isEmpty
                        ? 'border-amber-500/60 focus-visible:ring-amber-500/30'
                        : 'border-emerald-500/40 focus-visible:ring-emerald-500/30'
                    }
                    data-testid={`cv-input-${v.key}`}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Submit button with gate */}
      <div className="flex items-center gap-3 pt-1">
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              {/* Wrapper span needed so Tooltip works on disabled button */}
              <span
                className={isBlocked ? 'cursor-not-allowed' : undefined}
                data-testid="mark-ready-wrapper"
              >
                <Button
                  size="sm"
                  disabled={isBlocked || isBusy}
                  onClick={() => void handleSubmit()}
                  data-testid="contract-fill-submit-btn"
                >
                  {isBusy ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  <Trans>Готовий до підписання</Trans>
                </Button>
              </span>
            </TooltipTrigger>
            {isBlocked && (
              <TooltipContent side="top" className="max-w-xs text-xs">
                <Trans>Заповніть усі обов’язкові поля</Trans>
              </TooltipContent>
            )}
          </Tooltip>
        </TooltipProvider>

        {!isBlocked && !hasEmptyCompanyVariable && (
          <span
            className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400"
            data-testid="all-fields-ready-indicator"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <Trans>Усі поля заповнено</Trans>
          </span>
        )}
      </div>
    </div>
  )
}
