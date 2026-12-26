import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import type { MessageDescriptor } from '@lingui/core'
import { jobQueueTabSchema, type JobQueueTab, type JobQueueListResponseDto } from '@crm/shared'
import type { ReactNode } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

const TAB_LABEL: Record<JobQueueTab, MessageDescriptor> = {
  NEW: msg`Нові`,
  SUBMITTED: msg`Подані`,
  HIDDEN: msg`Приховані`,
}

const SECTION = msg`Розділ черги`

/** Spec §4.1: a count above 999 reads «999+» so the three equal columns never overflow at 320 px. */
function formatCount(n: number): string {
  return n > 999 ? '999+' : String(n)
}

export function JobQueueStatusTabs({
  value,
  counts,
  onChange,
  toolbar,
  children,
}: {
  value: JobQueueTab
  /** `null` before the first page arrives — labels only, never a fake 0. */
  counts: JobQueueListResponseDto['counts'] | null
  onChange: (tab: JobQueueTab) => void
  /** The search and the filters, on the line of the tabs where there is room. */
  toolbar?: ReactNode
  /** The selected tab's content: rendered in the tabpanel its trigger's `aria-controls` points at. */
  children?: ReactNode
}) {
  const { i18n } = useLingui()
  return (
    <Tabs
      value={value}
      onValueChange={(v) => onChange(jobQueueTabSchema.parse(v))}
      className="min-w-0 gap-4"
    >
      <div className="flex min-w-0 flex-col gap-2.5 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-4">
        <TabsList
          aria-label={i18n._(SECTION)}
          className="grid h-auto w-full grid-cols-3 rounded-xl border border-border bg-surface p-1 lg:w-auto"
        >
          {jobQueueTabSchema.options.map((tab) => (
            <TabsTrigger
              key={tab}
              value={tab}
              data-testid={`job-queue-tab-${tab}`}
              className="min-h-11 min-w-0 gap-1.5 rounded-lg px-1 text-[13px] min-[360px]:text-[15px] data-[state=active]:bg-accent sm:gap-2 sm:px-3 lg:pointer-fine:min-h-8 lg:pointer-fine:text-sm"
            >
              <span className="truncate">{i18n._(TAB_LABEL[tab])}</span>
              {/* The place is there before the number: from 1024 px the box is as wide as its tabs, and
                  the search stands beside it. Under that the three tracks are equal anyway. */}
              <span
                data-testid="job-queue-tab-count"
                className="text-left tabular-nums text-muted-foreground lg:min-w-[4ch]"
              >
                {counts && formatCount(counts[tab])}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
        {toolbar}
      </div>
      <TabsContent
        value={value}
        className="mt-0 flex min-w-0 flex-col gap-4 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {children}
      </TabsContent>
    </Tabs>
  )
}
