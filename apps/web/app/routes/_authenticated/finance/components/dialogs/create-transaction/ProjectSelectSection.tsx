import { Trans, useLingui } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { ExpenseScope } from '@crm/shared'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { projectPool, type DialogTxType, type ProjectOption } from './shared'

// Project selector + the USDT gate hints (SENIOR / DROP).
export function ProjectSelectSection({
  type,
  projectId,
  fieldErrors,
  adminProjects,
  dropProjects,
  myProjects,
  projects,
  isManager,
  userId,
  onProjectChange,
  expenseScope,
  archivedLoadFailed,
  onRetryArchived,
}: {
  type: DialogTxType
  projectId: string
  fieldErrors: Record<string, string>
  adminProjects: ProjectOption[]
  dropProjects: ProjectOption[]
  myProjects: ProjectOption[]
  projects: ProjectOption[]
  isManager?: boolean
  userId: string | undefined
  onProjectChange: (v: string) => void
  /** Owner 2026-12-12: a PROJECT-scoped EXPENSE picks one of the ACTIVE projects. */
  expenseScope?: ExpenseScope
  /** ADMIN_INCOME of an ADMIN: the archived half of the pool did not load. */
  archivedLoadFailed?: boolean
  onRetryArchived?: () => void
}) {
  const { t } = useLingui()
  return (
    <>
      {/* Project selector */}
      {(type === 'SENIOR_INCOME' ||
        type === 'ADMIN_INCOME' ||
        type === 'DROP_INCOME' ||
        (type === 'EXPENSE' && expenseScope === 'PROJECT')) && (
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">
            <Trans>Проєкт</Trans>
          </Label>
          <Select value={projectId} onValueChange={onProjectChange}>
            <SelectTrigger
              className={cn(
                // Stryker disable next-line StringLiteral: `SelectTrigger`'s own base classes already include `h-9` and `text-sm`, and `cn` (tailwind-merge) de-duplicates them — dropping this redundant pair from the className changes no rendered class, so it is unobservable by construction (the `border-destructive` literal on the next line IS pinned by the error-state tests).
                'h-9 text-sm',
                fieldErrors.project && 'border-destructive',
              )}
              aria-label={t`Проєкт`}
              data-testid="create-transaction-project-trigger"
            >
              <SelectValue
                placeholder={
                  // Stryker disable next-line StringLiteral: unselected-state placeholder text — never rendered in a project-selected test fixture, and the empty-selection case is asserted via `create-transaction-error-project`'s message (`validate()`), not this placeholder.
                  t`Виберіть проєкт`
                }
              />
            </SelectTrigger>
            <SelectContent>
              {projectPool({ type, adminProjects, dropProjects, myProjects, projects }).map((p) => (
                <SelectItem key={p.id} value={p.id} className="text-sm">
                  {p.archivedAt ? (
                    // In the closed select (a combobox) the name is cut, never the mark.
                    <span className="flex items-baseline gap-1">
                      <span className="min-w-0 [[role=combobox]_&]:truncate">{p.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {/* Text, not only the gap: the option's name must read as two words. */}{' '}
                        <Trans>В архіві</Trans>
                      </span>
                    </span>
                  ) : (
                    p.name
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {fieldErrors.project && (
            <p
              className="text-[11px] text-destructive"
              data-testid="create-transaction-error-project"
            >
              {fieldErrors.project}
            </p>
          )}
          {type === 'ADMIN_INCOME' && archivedLoadFailed && onRetryArchived && (
            <CashPartiesLoadError
              testId="create-transaction-archived-projects-error"
              message={<Trans>Не вдалося завантажити архівні проєкти.</Trans>}
              onRetry={onRetryArchived}
            />
          )}
        </div>
      )}

      {/* PR 7b review round 1 (SO-7): a MANAGER with no project he may book income on reads
              why, instead of an empty select. */}
      {type === 'ADMIN_INCOME' && isManager && adminProjects.length === 0 && (
        <p
          className="text-xs text-muted-foreground italic"
          data-testid="manager-income-no-projects-hint"
        >
          <Trans>
            Немає проєкту, на який ви можете внести дохід. Тут — лише ваші активні проєкти в USDT і
            ті, де сеньйор — ви.
          </Trans>
        </p>
      )}

      {/* #1629 CR-L-1: same for a MANAGER EXPENSE (his ACTIVE managed projects only). */}
      {type === 'EXPENSE' && isManager && !projects.some((p) => p.status === 'ACTIVE') && (
        <p
          className="text-xs text-muted-foreground italic"
          data-testid="manager-expense-no-projects-hint"
        >
          <Trans>
            У вас немає активного проєкту, за яким можна внести витрату. Тут можна внести витрату
            лише за активними проєктами, де ви менеджер.
          </Trans>
        </p>
      )}

      {/* task-drop-share-override-and-receiver (Surface B, ADR D2). Gate
              hints — shown only when the SENIOR/DROP genuinely has projects but
              ALL of them are USDT-payment (the filtered pool is empty despite a
              non-empty underlying list). A senior/drop with a mix of FOP/GIG +
              USDT projects sees no hint — the USDT ones are just silently
              absent from the Select above. */}
      {type === 'SENIOR_INCOME' &&
        projects.some((p) => p.seniorId === userId) &&
        myProjects.length === 0 && (
          <p
            className="text-xs text-muted-foreground italic"
            data-testid="senior-income-usdt-gate-hint"
          >
            <Trans>
              На всіх ваших проєктах дохід декларує адміністратор (USDT). Звертайтеся до
              адміністратора.
            </Trans>
          </p>
        )}
      {type === 'DROP_INCOME' &&
        projects.some((p) => p.dropId === userId) &&
        dropProjects.length === 0 && (
          <p
            className="text-xs text-muted-foreground italic"
            data-testid="drop-income-usdt-gate-hint"
          >
            <Trans>
              На всіх ваших проєктах дохід декларує адміністратор (USDT). Звертайтеся до
              адміністратора.
            </Trans>
          </p>
        )}
    </>
  )
}
