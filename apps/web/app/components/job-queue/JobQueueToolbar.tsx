import type { ComponentProps } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { ArrowDown, Bookmark, CircleHelp, Plus, Search, X } from 'lucide-react'
import type { JobQueueSort, JobQueueTab } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { ExternalSourcesBlock } from './ExternalSourcesBlock'
import {
  JobQueueAppliedFilters,
  JobQueueFilters,
  TOOL_CHIP,
  type JobQueueFilterValue,
} from './JobQueueFilters'
import { JobQueueSkeleton } from './JobQueueList'
import { JobQueueStatusTabs } from './JobQueueStatusTabs'

/** What stands above the tabs: record a submission from elsewhere, and the bookmarklet. */
export function QueueTools({
  onRegister,
  onInstall,
}: {
  /** Absent = nobody to register for: no button. */
  onRegister?: (() => void) | undefined
  onInstall: () => void
}) {
  const { t } = useLingui()
  return (
    <div className="flex flex-wrap gap-2">
      {onRegister && (
        <Button
          type="button"
          variant="outline"
          data-testid="job-queue-external-open"
          className={TOOL_CHIP}
          onClick={onRegister}
        >
          <Plus aria-hidden="true" className="size-4" />
          <Trans>Записати зовнішню подачу</Trans>
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        data-testid="job-queue-bookmarklet-open"
        className={TOOL_CHIP}
        onClick={onInstall}
      >
        <Bookmark aria-hidden="true" className="size-4" />
        <Trans>Додати закладку «До CRM»</Trans>
      </Button>
      <Button
        type="button"
        variant="outline"
        data-testid="job-queue-bookmarklet-help"
        aria-label={t`Як працює закладка «До CRM»`}
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
        className={cn(TOOL_CHIP, 'w-11 px-0 lg:pointer-fine:w-8')}
        onClick={onInstall}
      >
        <CircleHelp aria-hidden="true" className="size-4" />
      </Button>
    </div>
  )
}

/** The search, the filters and the order, on the line of the tabs where there is room. */
export function QueueToolbar({
  draft,
  onDraft,
  onSearch,
  onClear,
  filters,
  sort,
  onSort,
}: {
  /** What is typed; it is applied on submit. */
  draft: string
  onDraft: (text: string) => void
  onSearch: () => void
  /** Absent = no search is applied: nothing to clear. */
  onClear?: (() => void) | undefined
  filters: ComponentProps<typeof JobQueueFilters>
  sort: JobQueueSort
  onSort: (sort: JobQueueSort) => void
}) {
  const { t } = useLingui()
  return (
    <div
      data-testid="job-queue-search-row"
      // From 1024 px one line: beside the tabs, or whole under them where a docked card takes the room.
      className="flex min-w-0 flex-1 flex-wrap items-center gap-2 lg:basis-[min(100%,33rem)] lg:flex-nowrap"
    >
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          onSearch()
        }}
        className="relative w-full min-w-0 lg:w-60"
      >
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          enterKeyHint="search"
          data-testid="job-queue-search"
          aria-label={t`Пошук за назвою або компанією`}
          placeholder={t`Назва або компанія`}
          maxLength={200}
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          // the native cancel X would sit under the custom clear button
          className="h-11 rounded-[10px] bg-surface pl-9 pr-11 text-base lg:pointer-fine:h-8 lg:pointer-fine:text-[13px] [&::-webkit-search-cancel-button]:appearance-none"
        />
        {onClear && (
          <button
            type="button"
            aria-label={t`Очистити пошук`}
            onClick={onClear}
            className="absolute right-0 top-0 flex size-11 items-center justify-center text-muted-foreground rounded-md lg:pointer-fine:size-8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        )}
      </form>
      <JobQueueFilters {...filters} />
      <Select
        value={sort}
        onValueChange={(next) => onSort(next === 'published' ? 'published' : 'relevance')}
      >
        <SelectTrigger
          data-testid="job-queue-sort"
          aria-label={t`Сортування`}
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
          className={cn(TOOL_CHIP, 'w-auto [&>svg:last-child]:hidden')}
        >
          <ArrowDown aria-hidden="true" className="size-4" />
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="relevance">{t`За релевантністю`}</SelectItem>
          <SelectItem value="published">{t`Спочатку нові`}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

const nothing = () => {}

/**
 * The queue while the teams of its reader load (spec §6): the same bars over skeleton rows, so the
 * page does not jump when they arrive. `inert`, because without the teams there is no list to act on.
 */
export function QueueFrame({
  tab,
  search,
  value,
  sort,
  desk,
}: {
  tab: JobQueueTab
  search: string
  value: JobQueueFilterValue
  sort: JobQueueSort
  desk: boolean
}) {
  return (
    <div inert data-testid="job-queue-frame" className="flex min-w-0 flex-col gap-3">
      <QueueTools onRegister={nothing} onInstall={nothing} />
      <ExternalSourcesBlock roles={[]} onRegister={nothing} />
      <JobQueueStatusTabs
        value={tab}
        counts={null}
        onChange={nothing}
        toolbar={
          <QueueToolbar
            draft={search}
            onDraft={nothing}
            onSearch={nothing}
            onClear={search ? nothing : undefined}
            filters={{ value, onApply: nothing }}
            sort={sort}
            onSort={nothing}
          />
        }
      >
        <JobQueueAppliedFilters value={value} onReset={nothing} />
        <JobQueueSkeleton desk={desk} />
      </JobQueueStatusTabs>
    </div>
  )
}
