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
import { useDeviceClass } from '@/hooks/use-device-class'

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
  const phone = useDeviceClass() === 'mobile'
  if (projects.length < 2) return null
  const label = t`Вибір проєкту`
  if (projects.length <= SEGMENTS) {
    return (
      <SectionNav
        label={label}
        testId="project-switcher"
        fill={phone}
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
        className="h-11 w-full sm:w-72 lg:pointer-fine:h-9"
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
