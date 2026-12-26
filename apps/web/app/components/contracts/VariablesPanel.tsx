import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { COMPANY_DETAIL_KEYS, CONTRACT_VARIABLE_DESCRIPTIONS } from '@crm/shared'
import type { CompanyDetailKey, CompanyDetailsResponse, CustomVariable } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Pencil, Trash2, Plus, Check, AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useContractTokens } from '@/hooks/use-contract-tokens'
import { DeleteCustomVariableDialog } from './AddCustomVariableDialog'

// ── Variable source labels (template G — `msg`, resolved via `i18n._()`) ───
const EMPLOYEE_CARD: MessageDescriptor = msg`Профіль співробітника`
const AUTO: MessageDescriptor = msg`Авто`
const COMPANY_DETAILS: MessageDescriptor = msg`Реквізити компанії`
const SYSTEM_VARIABLE_SOURCE: Partial<Record<string, MessageDescriptor>> = {
  employeeName: EMPLOYEE_CARD,
  employeeEmail: EMPLOYEE_CARD,
  role: EMPLOYEE_CARD,
  onboardingDate: AUTO,
  salary: EMPLOYEE_CARD,
  salaryCurrency: EMPLOYEE_CARD,
  sharePercent: EMPLOYEE_CARD,
  companySharePercent: msg`Авто (100 − sharePercent)`,
  rnokpp: EMPLOYEE_CARD,
  phone: EMPLOYEE_CARD,
  registrationAddress: EMPLOYEE_CARD,
  walletUsdt: EMPLOYEE_CARD,
  bankUahFop: EMPLOYEE_CARD,
  preferredMethod: EMPLOYEE_CARD,
  requisites: msg`Авто (за способом виплати)`,
  contractNumber: msg`Авто (CHK-N-YYYY)`,
}

const isCompanyKey = (key: string): key is CompanyDetailKey =>
  (COMPANY_DETAIL_KEYS as readonly string[]).includes(key)

/** What a row shows of its variable: the token whole on one line, the actions beside or under it. */
// Stryker disable next-line StringLiteral: presentational classes, measured by admin-templates.spec
const ROW = 'flex flex-col gap-0.5 rounded-md px-2 py-1.5 transition-colors hover:bg-muted/40'
// Stryker disable next-line StringLiteral: presentational classes, measured by admin-templates.spec
const ROW_HEAD = 'flex flex-wrap items-center justify-between gap-x-2'
/** Only a key longer than the whole row is broken. */
const TOKEN =
  // Stryker disable next-line StringLiteral: presentational classes, measured by admin-templates.spec
  'max-w-full rounded px-1.5 py-0.5 font-mono text-[13px] whitespace-normal [overflow-wrap:anywhere]'

function UsedMark() {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
      <Check className="h-3 w-3" />
      <Trans>Використовується в тексті</Trans>
    </span>
  )
}

// ── SystemVariableRow ──────────────────────────────────────────────────────
interface SystemVariableRowProps {
  varKey: string
  description: string
  /** Saved value of a company variable; undefined when it is not known. */
  companyValue: string | undefined
  isUsed: boolean
  onInsert: (token: string) => void
}

function SystemVariableRow({
  varKey,
  description,
  companyValue,
  isUsed,
  onInsert,
}: SystemVariableRowProps) {
  const { t, i18n } = useLingui()
  const token = `{{${varKey}}}`
  const source = i18n._(
    isCompanyKey(varKey) ? COMPANY_DETAILS : (SYSTEM_VARIABLE_SOURCE[varKey] ?? AUTO),
  )

  return (
    <div className={ROW} data-testid={`system-var-row-${varKey}`}>
      <div className={ROW_HEAD}>
        <code
          className={cn(
            TOKEN,
            // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'bg-primary/10 text-primary',
          )}
        >
          {token}
        </code>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-11 shrink-0 px-2 text-[13px] lg:pointer-fine:h-7"
          onClick={() => onInsert(token)}
          // Stryker disable next-line StringLiteral: aria-label duplicates the visible "Вставити" text (Trans below); no test reads the accessible name separately from the visible label for this button.
          aria-label={t`Вставити ${token}`}
          data-testid={`insert-var-${varKey}`}
        >
          <Trans>Вставити</Trans>
        </Button>
      </div>
      <p className="text-[13px] text-muted-foreground leading-snug">{description}</p>
      {companyValue !== undefined &&
        (companyValue.trim() ? (
          <p
            className="line-clamp-2 whitespace-pre-line break-words text-xs text-muted-foreground"
            title={companyValue}
            data-testid={`system-var-value-${varKey}`}
          >
            {companyValue}
          </p>
        ) : (
          <Badge
            variant="outline"
            className="h-5 w-fit border-amber-500/50 px-1.5 text-xs text-amber-600 dark:text-amber-400"
            data-testid={`system-var-empty-${varKey}`}
          >
            <Trans>Не заповнено</Trans>
          </Badge>
        ))}
      <p className="text-xs text-muted-foreground">{source}</p>
      {isUsed ? <UsedMark /> : null}
    </div>
  )
}

// ── CustomVariableRow ──────────────────────────────────────────────────────
interface CustomVariableRowProps {
  variable: CustomVariable
  isUsed: boolean
  onInsert: (token: string) => void
  onUpdateLabel: (key: string, newLabel: string) => void
  onDelete: (key: string) => void
}

function CustomVariableRow({
  variable,
  isUsed,
  onInsert,
  onUpdateLabel,
  onDelete,
}: CustomVariableRowProps) {
  const { t } = useLingui()
  const token = `{{${variable.key}}}`
  const [editing, setEditing] = useState(false)
  /** What is typed over the name; `undefined` while nobody has typed. */
  const [typed, setTyped] = useState<string>()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  function commitLabel() {
    const trimmed = typed?.trim()
    if (trimmed && trimmed !== variable.label) onUpdateLabel(variable.key, trimmed)
    setTyped(undefined)
    setEditing(false)
  }

  // The side panel closes on Escape before the field hears the key, and takes the row away.
  const dropped = useRef(false)
  useEffect(() => {
    dropped.current = false
    const drop = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dropped.current = true
    }
    window.addEventListener('keydown', drop, true)
    return () => window.removeEventListener('keydown', drop, true)
  }, [editing])

  // Another width draws the panel in another place: that keeps the typed name, as leaving the field does.
  const keepLabel = useEffectEvent(() => {
    if (editing && !dropped.current) commitLabel()
  })
  // Stryker disable next-line ArrayDeclaration: any constant list runs once
  useEffect(() => () => keepLabel(), [])

  return (
    <>
      <div className={ROW} data-testid={`custom-var-row-${variable.key}`}>
        <div className={ROW_HEAD}>
          <span
            className={cn(
              TOKEN,
              // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'bg-amber-500/15 text-amber-700 dark:text-amber-300',
            )}
          >
            {token}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-11 px-2 text-[13px] lg:pointer-fine:h-7"
              onClick={() => onInsert(token)}
              aria-label={t`Вставити ${token}`}
              data-testid={`insert-custom-var-${variable.key}`}
            >
              <Trans>Вставити</Trans>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 lg:pointer-fine:h-7 lg:pointer-fine:w-7"
              onClick={() => {
                setEditing(true)
                setTimeout(() => inputRef.current?.focus(), 0)
              }}
              aria-label={t`Змінити мітку ${variable.key}`}
              data-testid={`edit-cv-label-${variable.key}`}
            >
              <Pencil className="h-3 w-3" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 text-destructive lg:pointer-fine:h-7 lg:pointer-fine:w-7 hover:text-destructive hover:bg-destructive/10"
              onClick={() => setDeleteOpen(true)}
              aria-label={t`Видалити змінну ${variable.key}`}
              data-testid={`delete-cv-${variable.key}`}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        </div>

        {editing ? (
          <Input
            ref={inputRef}
            value={typed ?? variable.label}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={commitLabel}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitLabel()
              if (e.key === 'Escape') {
                setTyped(undefined)
                setEditing(false)
              }
            }}
            className="mt-0.5 h-11 px-2 text-base lg:pointer-fine:h-8 lg:pointer-fine:text-sm"
            autoFocus
            data-testid={`cv-label-edit-${variable.key}`}
          />
        ) : (
          <p className="text-[13px] text-muted-foreground">{variable.label}</p>
        )}

        {variable.defaultValue && (
          <p className="text-xs text-muted-foreground">
            <Trans>За замовчуванням: {variable.defaultValue}</Trans>
          </p>
        )}

        {isUsed ? <UsedMark /> : null}
      </div>

      <DeleteCustomVariableDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        variableKey={variable.key}
        onConfirm={() => onDelete(variable.key)}
      />
    </>
  )
}

// ── SyncWarningBanner ──────────────────────────────────────────────────────
interface SyncWarningBannerProps {
  orphanedCustom: string[]
  unknownInText: string[]
  onRegisterUnknown: (key: string) => void
}

function SyncWarningBanner({
  orphanedCustom,
  unknownInText,
  onRegisterUnknown,
}: SyncWarningBannerProps) {
  if (orphanedCustom.length === 0 && unknownInText.length === 0) return null

  return (
    <div
      className="rounded-md border-l-2 border-amber-500 bg-amber-500/8 px-3 py-2 space-y-1.5"
      data-testid="sync-warning-banner"
    >
      <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <Trans>Розбіжності змінних</Trans>
      </div>

      {orphanedCustom.map((key) => (
        <div key={key} className="text-[13px] text-amber-700 dark:text-amber-300/80">
          <Trans>
            <code className="rounded bg-amber-500/20 px-1 font-mono">{`{{${key}}}`}</code> додана,
            але не використовується в тексті
          </Trans>
        </div>
      ))}

      {unknownInText.map((key) => (
        <div key={key} className="flex items-center justify-between gap-2">
          <span className="text-[13px] text-amber-700 dark:text-amber-300/80">
            <Trans>
              <code className="rounded bg-amber-500/20 px-1 font-mono">{`{{${key}}}`}</code>{' '}
              використовується, але не зареєстрована
            </Trans>
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-11 shrink-0 px-2 lg:pointer-fine:h-7 text-[13px] text-amber-700 dark:text-amber-300 hover:bg-amber-500/15"
            onClick={() => onRegisterUnknown(key)}
            data-testid={`register-unknown-${key}`}
          >
            <Trans>+ Зареєструвати</Trans>
          </Button>
        </div>
      ))}
    </div>
  )
}

// ── VariablesPanel (main export) ───────────────────────────────────────────
export interface VariablesPanelProps {
  body: string
  customVariables: CustomVariable[]
  onCustomVariablesChange: (vars: CustomVariable[]) => void
  /** Asks for the dialog of a new variable, with its key when the text already has one. */
  onAddVariable: (prefillKey: string) => void
  /** Called when user clicks «Вставить» — inserts token at editor cursor */
  onInsertToken: (token: string) => void
  /** Undefined while loading or after an error: the panel then shows no values and no "empty" marks. */
  companyDetails?: CompanyDetailsResponse | undefined
}

export function VariablesPanel({
  body,
  customVariables,
  onCustomVariablesChange,
  onAddVariable,
  onInsertToken,
  companyDetails,
}: VariablesPanelProps) {
  const [systemCollapsed, setSystemCollapsed] = useState(true)
  const { t, i18n } = useLingui()

  const { tokensInText, systemUsed, orphanedCustom, unknownInText } = useContractTokens(
    body,
    customVariables,
  )

  // task-i18n-stage4-task5: `CONTRACT_VARIABLE_DESCRIPTIONS` values are now
  // `MessageDescriptor`s, not plain strings — resolved here against the
  // active locale (re-renders on locale switch, same as `useRoleLabel`).
  const systemEntries = Object.entries(CONTRACT_VARIABLE_DESCRIPTIONS).map(
    ([key, descriptor]) => [key, i18n._(descriptor)] as const,
  )

  // ── Handlers ──────────────────────────────────────────────────────────────
  function handleDeleteVariable(key: string) {
    onCustomVariablesChange(customVariables.filter((v) => v.key !== key))
    toast.success(t`Змінну {{${key}}} видалено`)
  }

  // A row that a reload has just taken away still says the name typed in it.
  const newest = useRef(customVariables)
  useLayoutEffect(() => {
    newest.current = customVariables
  }, [customVariables])
  function handleUpdateLabel(key: string, newLabel: string) {
    if (!newest.current.some((v) => v.key === key)) return
    onCustomVariablesChange(
      customVariables.map((v) => (v.key === key ? { ...v, label: newLabel } : v)),
    )
  }

  return (
    <div className="flex flex-col gap-3 overflow-y-auto" data-testid="variables-panel">
      {/* Sync warning */}
      <SyncWarningBanner
        orphanedCustom={orphanedCustom}
        unknownInText={unknownInText}
        onRegisterUnknown={onAddVariable}
      />

      {/* ── Custom variables — перші, щоб кнопка «Додати» відразу видна ── */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-2 mb-1.5 px-1">
          <div className="flex items-center gap-2 whitespace-nowrap">
            <span className="text-xs font-semibold text-foreground">
              <Trans>Власні змінні</Trans>
            </span>
            <Badge variant="secondary" className="h-5 text-xs px-1.5">
              {customVariables.length}
            </Badge>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-11 gap-1.5 px-2 text-[13px] lg:pointer-fine:h-7"
            onClick={() => onAddVariable('')}
            data-testid="add-custom-variable-button"
          >
            <Plus className="h-3.5 w-3.5" />
            <Trans>Додати змінну</Trans>
          </Button>
        </div>

        {customVariables.length === 0 ? (
          <p className="px-2 text-[13px] text-muted-foreground italic">
            <Trans>Власних змінних ще немає</Trans>
          </p>
        ) : (
          <div className="space-y-0.5">
            {customVariables.map((variable) => (
              <CustomVariableRow
                key={variable.key}
                variable={variable}
                isUsed={tokensInText.has(variable.key)}
                onInsert={onInsertToken}
                onUpdateLabel={handleUpdateLabel}
                onDelete={handleDeleteVariable}
              />
            ))}
          </div>
        )}
      </div>

      {/* ── System variables — collapsible, за замовчуванням згорнуті ─────── */}
      <div>
        <button
          type="button"
          className="mb-1.5 flex min-h-11 w-full flex-wrap items-center gap-x-2 rounded-md px-1 whitespace-nowrap transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-8"
          onClick={() => setSystemCollapsed((v) => !v)}
          aria-expanded={!systemCollapsed}
          data-testid="system-vars-toggle"
        >
          {systemCollapsed ? (
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          )}
          <span className="text-xs font-semibold text-foreground">
            <Trans>Системні змінні</Trans>
          </span>
          <Badge variant="secondary" className="h-5 text-xs px-1.5">
            {systemEntries.length}
          </Badge>
          {systemUsed.size > 0 && (
            <span className="ml-auto text-xs text-muted-foreground">
              {t`використовується ${systemUsed.size}`}
            </span>
          )}
        </button>
        {!systemCollapsed && (
          <div className="space-y-0.5">
            {systemEntries.map(([key, description]) => (
              <Fragment key={key}>
                {key === COMPANY_DETAIL_KEYS[0] && (
                  // A new tab, so the text in the editor stays open.
                  <Link
                    to="/admin/company"
                    target="_blank"
                    className="flex min-h-11 w-fit items-center px-2 text-xs text-primary underline-offset-4 hover:underline lg:min-h-7"
                  >
                    <Trans>Редагувати реквізити компанії</Trans>
                  </Link>
                )}
                <SystemVariableRow
                  varKey={key}
                  description={description}
                  companyValue={isCompanyKey(key) ? companyDetails?.[key] : undefined}
                  isUsed={systemUsed.has(key)}
                  onInsert={onInsertToken}
                />
              </Fragment>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
