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
import { FIELD_ERROR, ROW_LABEL, ROW_VALUE, type DialogTxType, type ProjectOption } from './shared'

// Project selector + the USDT gate hints (SENIOR / DROP).
export function ProjectSelectSection({
  type,
  projectId,
  fieldErrors,
  adminProjects,
  dropProjects,
  myProjects,
  offered,
  projects,
  isManager,
  userId,
  onProjectChange,
  expenseScope,
}: {
  type: DialogTxType
  projectId: string
  fieldErrors: Record<string, string>
  adminProjects: ProjectOption[]
  dropProjects: ProjectOption[]
  myProjects: ProjectOption[]
  /** What the picker of the open kind lists. */
  offered: ProjectOption[]
  projects: ProjectOption[]
  isManager?: boolean
  userId: string | undefined
  onProjectChange: (v: string) => void
  /** Owner 2026-12-12: a PROJECT-scoped EXPENSE picks one of the ACTIVE projects. */
  expenseScope?: ExpenseScope
}) {
  const { t } = useLingui()
  return (
    <>
      {/* Project selector */}
      {(type === 'SENIOR_INCOME' ||
        type === 'ADMIN_INCOME' ||
        type === 'DROP_INCOME' ||
        (type === 'EXPENSE' && expenseScope === 'PROJECT')) && (
        <div>
          <div className="flex items-center">
            <Label id="create-transaction-project-label" className={ROW_LABEL}>
              <Trans>Проєкт</Trans>
            </Label>
            <Select value={projectId} onValueChange={onProjectChange}>
              <SelectTrigger
                // The chevron points right: the row opens its picker, like the date above it.
                className={cn(
                  ROW_VALUE,
                  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                  // A long name takes two lines; the row grows for it and is never cut to one.
                  'h-auto min-h-12 whitespace-normal text-left [&>span]:line-clamp-2 [&>svg]:shrink-0 [&>svg]:-rotate-90',
                  fieldErrors.project && 'border-destructive text-destructive',
                )}
                aria-labelledby="create-transaction-project-label"
                aria-invalid={!!fieldErrors.project}
                aria-describedby={fieldErrors.project && 'create-transaction-project-error'}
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
                {offered.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-sm">
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {fieldErrors.project && (
            <p
              id="create-transaction-project-error"
              // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
              className={`px-4 pb-3 ${FIELD_ERROR}`}
              data-testid="create-transaction-error-project"
            >
              {fieldErrors.project}
            </p>
          )}
        </div>
      )}

      {/* PR 7b review round 1 (SO-7): a MANAGER with no project he may book income on reads
              why, instead of an empty select. */}
      {type === 'ADMIN_INCOME' && isManager && adminProjects.length === 0 && (
        <p
          className="px-4 pb-3 text-[13px] text-muted-foreground"
          data-testid="manager-income-no-projects-hint"
        >
          <Trans>
            Немає проєкту, на який ви можете внести дохід. Тут лише ваші активні проєкти в USDT і
            ті, у яких ви сеньйор.
          </Trans>
        </p>
      )}

      {/* #1629 CR-L-1: same for a MANAGER EXPENSE (his ACTIVE managed projects only). */}
      {type === 'EXPENSE' && isManager && !projects.some((p) => p.status === 'ACTIVE') && (
        <p
          className="px-4 pb-3 text-[13px] text-muted-foreground"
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
            className="px-4 pb-3 text-[13px] text-muted-foreground"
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
            className="px-4 pb-3 text-[13px] text-muted-foreground"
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
