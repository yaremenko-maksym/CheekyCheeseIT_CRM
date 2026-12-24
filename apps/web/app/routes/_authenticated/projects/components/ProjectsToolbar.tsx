import { useRef, type ReactNode } from 'react'
import { ArrowUpDown, RefreshCw, Search, X } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { DeviceClass } from '@/hooks/use-device-class'
import { useSearchShortcut } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'
import type { ProjectStatusFilter } from '../constants'
import { PROJECT_SORT_MESSAGES, PROJECT_SORTS, type ProjectSort } from '../projects-list'

/** The status chip below 1024 px names its value; from 1024 px the views are a strip of their own. */
const STATUS_CHIP_MESSAGES = {
  ACTIVE: msg`Статус: активні`,
  PENDING: msg`Статус: очікують рішення`,
  REJECTED: msg`Статус: відхилені`,
  ARCHIVED: msg`Статус: архів`,
} satisfies Record<ProjectStatusFilter, MessageDescriptor>

// Stryker disable next-line StringLiteral: the ring and the touch height only; happy-dom computes neither
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
// Stryker disable next-line StringLiteral: the ring and the touch height only; happy-dom computes neither
const OPTION_CLASS = 'pointer-coarse:min-h-11 pointer-coarse:text-base'

/** One filter control: a 44 px pill on phone and tablet, a 32 px box on desktop (44 px under a finger). */
// Stryker disable next-line BlockStatement,BooleanLiteral: classes only, see below
function controlClass(desk: boolean, active = false): string {
  return cn(
    // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: size and colour classes; happy-dom computes no layout, and the value is read from the label
    'flex w-auto shrink-0 items-center gap-1 whitespace-nowrap border font-medium shadow-none',
    // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: size and colour classes; happy-dom computes no layout, and the value is read from the label
    desk
      ? // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: size and colour classes; happy-dom computes no layout, and the value is read from the label
        'h-8 max-w-60 rounded-lg border-input-border bg-transparent px-2.5 text-[13px] text-muted-foreground hover:text-foreground pointer-coarse:h-11'
      : // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: size and colour classes; happy-dom computes no layout, and the value is read from the label
        'h-11 rounded-full border-border bg-surface px-3.5 text-[15px]',
    // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: size and colour classes; happy-dom computes no layout, and the value is read from the label
    active && 'border-primary/30 bg-yellow-subtle text-foreground',
    FOCUS_RING,
  )
}

export interface ProjectOwner {
  id: string
  displayName: string
  role: string
}

export interface ProjectsToolbarProps {
  device: DeviceClass
  search: string
  onSearchChange: (value: string) => void
  /** The status views of this role; a single one needs no control. */
  views: readonly ProjectStatusFilter[]
  view: ProjectStatusFilter
  onViewChange: (view: ProjectStatusFilter) => void
  viewLabel: (view: ProjectStatusFilter) => string
  /** `null`: this role has no owner filter, or nobody to pick. */
  owners: ProjectOwner[] | null
  /** The people did not load: the control becomes the way to ask again. */
  ownersFailed: boolean
  onRetryOwners: () => void
  ownerId: string
  /** The name of the picked person, even when the current view has no project of theirs. */
  ownerName: string | undefined
  onOwnerChange: (id: string) => void
  sort: ProjectSort
  onSortChange: (sort: ProjectSort) => void
  /** «Показано 6 з 6», in a slot that is there before the number is. */
  count?: ReactNode
  action?: ReactNode
}

/** Search, filters and order. Every value lives in the page, so a breakpoint change keeps them. */
export function ProjectsToolbar({
  device,
  search,
  onSearchChange,
  views,
  view,
  onViewChange,
  viewLabel,
  owners,
  ownersFailed,
  onRetryOwners,
  ownerId,
  ownerName,
  onOwnerChange,
  sort,
  onSortChange,
  count,
  action,
}: ProjectsToolbarProps) {
  const { t, i18n } = useLingui()
  const input = useRef<HTMLInputElement>(null)
  useSearchShortcut(input)
  const desk = device === 'desktop'

  const field = (
    <div className={cn('relative min-w-0', desk ? 'w-70' : 'flex-1')}>
      <Search
        aria-hidden
        className={cn(
          'pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground',
          desk ? 'left-2.5 size-3.5' : 'left-3 size-[18px]',
        )}
      />
      <input
        ref={input}
        type="search"
        enterKeyHint="search"
        data-testid="projects-search-input"
        placeholder={t`Компанія або проєкт`}
        aria-label={t`Пошук за компанією, проєктом, сеньйором або технологією`}
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        className={cn(
          'w-full border bg-surface placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none',
          desk
            ? 'h-8 rounded-lg border-input-border pl-8 pr-8 text-[13px] pointer-coarse:h-11 pointer-coarse:pr-11 pointer-coarse:text-base'
            : 'h-11 rounded-xl border-transparent pl-10 pr-11 text-base',
          FOCUS_RING,
        )}
      />
      {search ? (
        <button
          type="button"
          aria-label={t`Очистити пошук`}
          onClick={() => {
            onSearchChange('')
            // This button goes away with the text; the field takes the focus.
            input.current!.focus()
          }}
          className={cn(
            'absolute right-0 top-0 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground',
            desk ? 'size-8 pointer-coarse:size-11' : 'size-11',
            FOCUS_RING,
          )}
        >
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  )

  const statusChip =
    !desk && views.length > 1 ? (
      <Select value={view} onValueChange={(v) => onViewChange(v as ProjectStatusFilter)}>
        <SelectTrigger
          data-testid="projects-status-filter"
          aria-label={i18n._(STATUS_CHIP_MESSAGES[view])}
          // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator,BooleanLiteral: colour only; the label names the view
          className={controlClass(false, view !== 'ACTIVE')}
        >
          <SelectValue>{i18n._(STATUS_CHIP_MESSAGES[view])}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {views.map((v) => (
            <SelectItem key={v} value={v} className={OPTION_CLASS}>
              {viewLabel(v)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : null

  const ownerLabel = ownerName ? t`Відповідальний: ${ownerName}` : t`Відповідальний: усі`
  const ownerFilter = ownersFailed ? (
    <button
      type="button"
      data-testid="projects-owners-retry"
      onClick={onRetryOwners}
      className={controlClass(desk)}
    >
      <RefreshCw aria-hidden className="size-3.5" />
      <Trans>Повторити список відповідальних</Trans>
    </button>
  ) : owners ? (
    <Select value={ownerId} onValueChange={onOwnerChange}>
      <SelectTrigger
        data-testid="projects-senior-filter"
        aria-label={ownerLabel}
        // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral: colour only; the label names the person
        className={controlClass(desk, ownerId !== 'ALL')}
      >
        <SelectValue>{ownerLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="ALL" className={OPTION_CLASS}>
          <Trans>Усі відповідальні</Trans>
        </SelectItem>
        {owners.map(({ id, displayName, role }) => (
          <SelectItem key={id} value={id} className={OPTION_CLASS}>
            {role === 'ADMIN' ? t`${displayName} (адмін)` : displayName}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : null

  const sortLabel = i18n._(PROJECT_SORT_MESSAGES[sort])
  const sortControl = (
    <Select value={sort} onValueChange={(v) => onSortChange(v as ProjectSort)}>
      <SelectTrigger
        data-testid="projects-sort"
        aria-label={t`Сортування: ${sortLabel}`}
        // Stryker disable next-line StringLiteral: hides the chevron; the arrows say it is an order
        className={cn(controlClass(desk), '[&>svg:last-child]:hidden')}
      >
        <ArrowUpDown aria-hidden className="size-3.5 shrink-0" />
        <SelectValue>{sortLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {PROJECT_SORTS.map((value) => (
          <SelectItem key={value} value={value} className={OPTION_CLASS}>
            {i18n._(PROJECT_SORT_MESSAGES[value])}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  if (desk) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {field}
        {ownerFilter}
        {sortControl}
        <span className="ml-auto">{count}</span>
        {action}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2.5 pt-1">
      <div className="flex items-center gap-3 px-4">
        {field}
        {action}
      </div>
      {/* Scrolls sideways and never wraps, so the list starts at one height in every state. */}
      <div
        data-testid="projects-chip-row"
        className="flex gap-2 overflow-x-auto px-4 pb-1.5 [scrollbar-width:none]"
      >
        {statusChip}
        {ownerFilter}
        {sortControl}
      </div>
    </div>
  )
}
