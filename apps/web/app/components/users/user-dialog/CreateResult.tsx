import { CircleCheck } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TeamDto } from '@crm/shared'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { salaryText } from './money-changes'
import type { UserFormValue } from './requests'

/** What the server has of the user that this form created. */
export interface CreatedUser {
  id: string
  /** The salary that was saved. */
  salaryUsd: number | null | undefined
  /** The share in force: a changed one waits for the senior's answer. */
  seniorSharePercent: number
}

/** The email breaks before «@» first; inside a word only when a part is wider than the line. */
function Email({ value }: { value: string }) {
  const at = value.lastIndexOf('@')
  return (
    <>
      {value.slice(0, at)}
      <wbr />
      {value.slice(at)}
    </>
  )
}

/** «Користувача створено»: what was created, and that the contract is a step of its own. */
export function CreateResult({
  value,
  created,
  teams,
  noTemplate,
}: {
  value: UserFormValue
  created: CreatedUser
  /** The drop team a SENIOR joined is one of them. */
  teams: readonly Pick<TeamDto, 'id' | 'name'>[] | undefined
  /** The role has no active contract template. */
  noTemplate: boolean
}) {
  const { t, i18n } = useLingui()
  const heading = useRef<HTMLHeadingElement>(null)
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: equivalent, the heading is mounted when effects run, and a constant list runs them once
  useEffect(() => heading.current?.focus(), [])
  const senior = value.role === 'SENIOR'
  const joined =
    senior && value.teamMode === 'JOIN_DROP_TEAM'
      ? teams?.find((team) => team.id === value.dropTeamId)
      : undefined
  const rows: [string, React.ReactNode][] = [
    [t`Ім’я`, value.displayName],
    [t`Роль`, i18n._(ROLE_LABEL_MESSAGES[value.role])],
    ['Email', <Email key="email" value={value.email} />],
    senior
      ? [t`Частка`, `${created.seniorSharePercent}%`]
      : [t`Зарплата`, salaryText(value.monthlySalary, value.salaryCurrency, created.salaryUsd)],
    ...(joined ? [[t`Команда дропа`, joined.name] satisfies [string, string]] : []),
    [t`Контракт`, t`Не додано`],
  ]
  return (
    <div data-testid="user-create-result">
      <div className="flex items-center gap-3 pb-4">
        <CircleCheck aria-hidden className="h-6 w-6 shrink-0 text-emerald-400" />
        <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
          <Trans>Користувача створено</Trans>
        </h2>
      </div>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] rounded-lg border border-border px-4">
        {rows.map(([label, text]) => (
          <div
            key={label}
            className="col-span-2 grid grid-cols-subgrid border-border py-3 text-sm not-first:border-t"
          >
            <dt className="pr-4 text-muted-foreground">{label}</dt>
            <dd className="text-right [overflow-wrap:anywhere]">{text}</dd>
          </div>
        ))}
      </dl>
      <p className="pt-4 text-sm text-muted-foreground">
        {noTemplate ? (
          <Trans>
            Контракт не створено: для цієї ролі немає активного шаблону. Його можна додати пізніше з
            профілю користувача.
          </Trans>
        ) : (
          <Trans>Контракт можна додати зараз або пізніше з профілю користувача.</Trans>
        )}
      </p>
    </div>
  )
}
