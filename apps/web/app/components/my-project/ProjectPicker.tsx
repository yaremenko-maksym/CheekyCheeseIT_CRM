import { useLingui } from '@lingui/react/macro'
import type { ProjectDto } from '@crm/shared'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SectionNav } from '@/routes/_authenticated/projects/components/SectionNav'

/** More of them do not fit side by side on a phone (spec §4). */
const SEGMENTS = 4

/** Which project the page is about: nothing for one, segments up to four, a menu above that. */
export function ProjectPicker({
  projects,
  value,
  onChange,
}: {
  projects: ProjectDto[]
  value: string
  onChange: (id: string) => void
}) {
  const { t } = useLingui()
  if (projects.length < 2) return null
  const label = t`Вибір проєкту`
  if (projects.length <= SEGMENTS) {
    return (
      <SectionNav
        label={label}
        testId="project-switcher"
        wrap
        items={projects.map((p) => ({ value: p.id, label: p.companyName }))}
        value={value}
        onChange={onChange}
      />
    )
  }
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={label}
        data-testid="project-switcher"
        className="h-auto min-h-11 w-full whitespace-normal py-1.5 text-left wrap-anywhere sm:w-72 lg:pointer-fine:min-h-9 [&>span]:line-clamp-none"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {projects.map((p) => (
          <SelectItem key={p.id} value={p.id} className="pointer-coarse:min-h-11">
            {p.companyName}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
