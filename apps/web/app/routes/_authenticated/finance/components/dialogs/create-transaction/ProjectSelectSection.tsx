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
  projectsLoaded,
  projectsLoadFailed,
  projectsRetrying,
  onRetryProjects,
  archivedLoadFailed,
  archivedRetrying,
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
  /** The live list is here (a fresh or an earlier answer), so an empty pool means "no project". */
  projectsLoaded: boolean
  /** The live list did not load and there is no earlier answer to show. */
  projectsLoadFailed: boolean
  projectsRetrying: boolean
  onRetryProjects: () => void
  /** ADMIN_INCOME of an ADMIN: the archived half of the pool did not load. */
  archivedLoadFailed: boolean
  archivedRetrying: boolean
  onRetryArchived: () => void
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
                // The mark never touches the chevron, and a long name never squeezes it.
                'min-h-[44px] sm:min-h-0 gap-2 [&>svg]:shrink-0',
                fieldErrors.project && 'border-destructive',
              )}
              aria-label={t`Проєкт`}
              aria-invalid={!!fieldErrors.project || undefined}
              aria-describedby={
                fieldErrors.project ? 'create-transaction-project-error' : undefined
              }
              data-testid="create-transaction-project-trigger"
            >
              <SelectValue
                placeholder={
                  // Stryker disable next-line StringLiteral: unselected-state placeholder text — never rendered in a project-selected test fixture, and the empty-selection case is asserted via `create-transaction-error-project`'s message (`validate()`), not this placeholder.
                  t`Виберіть проєкт`
                }
              />
            </SelectTrigger>
            {/* As wide as the trigger; 2px is the popup's own border. */}
            <SelectContent className="max-w-[calc(var(--radix-select-trigger-width)+2px)]">
              {projectPool({ type, adminProjects, dropProjects, myProjects, projects }).map((p) => (
                <SelectItem key={p.id} value={p.id} className="text-sm">
                  {/* In an option the mark follows the last word of the name; in the closed
                      select (a combobox) the name is cut, never the mark. */}
                  <span className="items-baseline gap-1 wrap-anywhere [[role=combobox]_&]:flex">
                    <span className="min-w-0 [[role=combobox]_&]:truncate">{p.name}</span>
                    {p.archivedAt && (
                      <>
                        {' '}
                        <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                          <Trans>(в архіві)</Trans>
                        </span>
                      </>
                    )}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {fieldErrors.project && (
            <p
              id="create-transaction-project-error"
              role="alert"
              className="text-[11px] text-destructive"
              data-testid="create-transaction-error-project"
            >
              {fieldErrors.project}
            </p>
          )}
          {projectsLoadFailed && (
            <CashPartiesLoadError
              testId="create-transaction-projects-error"
              message={<Trans>Не вдалося завантажити список проєктів.</Trans>}
              retrying={projectsRetrying}
              onRetry={onRetryProjects}
            />
          )}
          {/* One alert at a time, and its text is true only with the live list on screen. */}
          {type === 'ADMIN_INCOME' && archivedLoadFailed && projectsLoaded && (
            <CashPartiesLoadError
              testId="create-transaction-archived-projects-error"
              message={
                <Trans>Не вдалося завантажити архівні проєкти. Активні проєкти доступні.</Trans>
              }
              retrying={archivedRetrying}
              onRetry={onRetryArchived}
            />
          )}
        </div>
      )}

      {/* PR 7b review round 1 (SO-7): a MANAGER with no project he may book income on reads
              why, instead of an empty select. */}
      {type === 'ADMIN_INCOME' && isManager && projectsLoaded && adminProjects.length === 0 && (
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
      {type === 'EXPENSE' &&
        isManager &&
        projectsLoaded &&
        !projects.some((p) => p.status === 'ACTIVE') && (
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
