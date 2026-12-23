import { ChevronDown } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import type { BoardSeniorDto } from '@crm/shared'

export const ALL_SENIORS = 'all'

export interface SeniorFilterProps {
  /** ALL_SENIORS or a senior id. */
  value: string
  seniors: readonly BoardSeniorDto[]
  onChange: (value: string) => void
}

/**
 * The chip «Сеньйор: усі». A native select lies over the chip, invisible, so the platform picker opens on
 * every device (a bottom list on phones) and keyboard and screen readers get a real listbox.
 */
export function SeniorFilter({ value, seniors, onChange }: SeniorFilterProps): React.JSX.Element {
  const { t } = useLingui()
  const name = seniors.find((s) => s.id === value)?.displayName
  const label = name ? t`Сеньйор: ${name}` : t`Сеньйор: усі`

  return (
    <div className="relative inline-flex max-w-full [&:has(select:focus-visible)>span]:ring-2 [&:has(select:focus-visible)>span]:ring-ring">
      <span
        aria-hidden="true"
        className="inline-flex h-11 max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-sm font-medium text-foreground lg:h-9"
      >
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
        {seniors.map((s) => (
          <option key={s.id} value={s.id}>
            {s.displayName}
          </option>
        ))}
      </select>
    </div>
  )
}
