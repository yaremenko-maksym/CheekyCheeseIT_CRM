import { CircleHelp } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import type { JobHealthState } from '@crm/shared'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useSourceHealthLabels } from './use-source-health-labels'

/**
 * Backlog 345 (vi): a help button beside a health label whose threshold is not obvious (SILENT).
 * A popover, not a tooltip: it opens on tap, so the threshold is reachable on touch screens too.
 * Renders nothing for a state without help text.
 */
export function HealthStateHelp({ state }: { state: JobHealthState | null }) {
  const { t } = useLingui()
  const { stateLabel, stateHelp } = useSourceHealthLabels()
  const help = stateHelp(state)
  if (!help) return null
  const label = stateLabel(state)
  return (
    <Popover>
      <PopoverTrigger
        data-testid="source-health-help"
        aria-label={t`Що означає «${label}»`}
        // 44 px hit area around a 14 px icon, without growing the visible control.
        className="relative inline-flex size-5 items-center justify-center rounded-full text-muted-foreground after:absolute after:left-1/2 after:top-1/2 after:size-11 after:-translate-x-1/2 after:-translate-y-1/2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CircleHelp aria-hidden className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent data-testid="source-health-help-text" className="text-xs">
        {help}
      </PopoverContent>
    </Popover>
  )
}
