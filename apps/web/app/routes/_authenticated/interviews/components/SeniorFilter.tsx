import { ChevronDown, User } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import type { BoardSeniorDto } from '@crm/shared'
import { cn } from '@/lib/utils'

export const ALL_SENIORS = 'all'

/** The toolbar's look for the filter and its links: a 44 px pill on touch, a bordered rectangle on desktop. */
export const TOOLBAR_CHIP =
  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
  'inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-3.5 text-sm font-medium lg:h-9 lg:rounded-lg lg:bg-transparent lg:px-3'

export interface SeniorFilterProps {
  /** ALL_SENIORS or a senior id. */
  value: string
  seniors: readonly BoardSeniorDto[]
  /** Names an open board that the list does not offer (an archived senior opened by a link). */
  boardSeniorName?: string | undefined
  onChange: (value: string) => void
}

/**
 * The chip «Сеньйор: усі». A native select lies over the chip, invisible, so the platform picker opens on
 * every device (a bottom list on phones) and keyboard and screen readers get a real listbox.
 */
export function SeniorFilter({
  value,
  seniors,
  boardSeniorName,
  onChange,
}: SeniorFilterProps): React.JSX.Element {
  const { t } = useLingui()
  const listed = value === ALL_SENIORS || seniors.some((s) => s.id === value)
  const name = seniors.find((s) => s.id === value)?.displayName ?? boardSeniorName ?? '…'
  const label = value === ALL_SENIORS ? t`Сеньйор: усі` : t`Сеньйор: ${name}`

  return (
    <div className="relative inline-flex max-w-full shrink-0 [&:has(select:focus-visible)>span]:ring-2 [&:has(select:focus-visible)>span]:ring-inset [&:has(select:focus-visible)>span]:ring-ring">
      <span
        aria-hidden="true"
        // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
        className={cn(TOOLBAR_CHIP, 'max-w-full lg:text-muted-foreground')}
      >
        <User className="size-4 shrink-0" />
        <span className="truncate">{label}</span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </span>
      <select
        aria-label={t`Сеньйор`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
      >
        <option value={ALL_SENIORS}>{t`усі`}</option>
        {/* Without it the select would show «усі», and picking «усі» would change nothing. */}
        {!listed && <option value={value}>{name}</option>}
        {seniors.map((s) => (
          <option key={s.id} value={s.id}>
            {s.displayName}
          </option>
        ))}
      </select>
    </div>
  )
}
