import { useRef, type ReactNode } from 'react'
import { Archive, ArrowDown, Search, X } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { DocumentCategory, UserProfileDto } from '@crm/shared'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { DeviceClass } from '@/hooks/use-device-class'
import { SORT_OPTION_MESSAGES, type SortKey } from '@/lib/documents-filter-sort'
import { useSearchShortcut } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'
import type { DocumentFilters } from '../documents-list'
import { CATEGORY_FILTER_MESSAGES, SECTION_MESSAGES } from '../messages'
import type { CategoryFilter } from '../types'

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0'
const CONTROL =
  'relative flex w-auto max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap border font-medium shadow-none'
/** 32 px on desktop, 44 px under a finger. */
const DESK_CONTROL =
  'h-8 rounded-lg border-input-border px-2.5 text-[13px] text-muted-foreground hover:text-foreground pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center'
const TOUCH_CONTROL = 'h-11 rounded-full border-input-border bg-card px-4 text-[15px]'
const ACTIVE_CONTROL = 'border-primary/40 bg-primary/10 text-foreground'

/** One filter control: a 44 px pill on touch layouts, a box on desktop. */
function controlClass(desk: boolean, active = false): string {
  const shape = desk ? DESK_CONTROL : TOUCH_CONTROL
  return cn(CONTROL, shape, active && ACTIVE_CONTROL, FOCUS_RING)
}

/** Beside a filter by owner the desktop row is full: at 1024 px and beside a preview two texts give way. */
const YIELDS = '@max-[760px]:sr-only'

const OPTION_CLASS = 'pointer-coarse:min-h-11 pointer-coarse:text-base'

export interface DocumentsToolbarProps {
  device: DeviceClass
  searchInput: string
  onSearchInputChange: (value: string) => void
  filters: DocumentFilters
  onFiltersChange: (patch: Partial<DocumentFilters>) => void
  sortKey: SortKey
  onSortKeyChange: (value: SortKey) => void
  availableCategories: DocumentCategory[]
  showOwnerFilter: boolean
  showArchive: boolean
  users: UserProfileDto[] | undefined
  /** MANAGER's invoice tab: the feed is searched by counterparty, not by document name. */
  invoiceFeed: boolean
  /** The primary button of the screen; the phone has its own «+» instead. */
  action?: ReactNode
}

/** Search and filters. Every value lives in the page, so a breakpoint change keeps them. */
export function DocumentsToolbar({
  device,
  searchInput,
  onSearchInputChange,
  filters,
  onFiltersChange,
  sortKey,
  onSortKeyChange,
  availableCategories,
  showOwnerFilter,
  showArchive,
  users,
  invoiceFeed,
  action,
}: DocumentsToolbarProps) {
  const { t, i18n } = useLingui()
  const search = useRef<HTMLInputElement>(null)
  useSearchShortcut(search)
  const desk = device === 'desktop'
  const owner = users?.find((u) => u.id === filters.ownerId)?.displayName
  const searchLabel = invoiceFeed ? t`Пошук за контрагентом` : t`Пошук за назвою`

  const yields = desk && showOwnerFilter ? YIELDS : undefined
  const field = (
    <div
      className={
        desk
          ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'relative max-w-[260px] min-w-0 flex-[1_1_140px]'
          : // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'relative min-w-0 flex-1'
      }
    >
      <Search
        aria-hidden
        className={cn(
          'pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground',
          desk
            ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'left-2.5 h-3.5 w-3.5'
            : // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'left-3 h-4 w-4',
        )}
      />
      <input
        ref={search}
        type="search"
        enterKeyHint="search"
        data-testid="documents-search"
        placeholder={searchLabel}
        aria-label={searchLabel}
        value={searchInput}
        onChange={(e) => onSearchInputChange(e.target.value)}
        className={cn(
          // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
          'w-full border placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none',
          desk
            ? 'h-8 rounded-lg border-input-border bg-surface pl-8 pr-8 text-[13px] pointer-coarse:h-11 pointer-coarse:pr-11 pointer-coarse:text-base'
            : 'h-11 rounded-xl border-input-border bg-card pl-9 pr-11 text-base',
          FOCUS_RING,
        )}
      />
      {searchInput ? (
        <button
          type="button"
          aria-label={t`Очистити пошук`}
          onClick={() => {
            onSearchInputChange('')
            // This button goes away with the text; the field takes the focus.
            search.current!.focus()
          }}
          className={cn(
            // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'absolute right-0 top-0 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground',
            desk ? 'h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11' : 'h-11 w-11',
            FOCUS_RING,
          )}
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      ) : (
        <kbd
          aria-hidden
          className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-border px-1.5 text-[11px] leading-4 text-muted-foreground pointer-fine:block"
        >
          /
        </kbd>
      )}
    </div>
  )

  const controls = (
    <>
      <Select
        value={filters.category}
        onValueChange={(v) => onFiltersChange({ category: v as CategoryFilter })}
      >
        <SelectTrigger
          data-testid="documents-category-filter"
          aria-label={t`Категорія`}
          className={controlClass(desk, filters.category !== 'ALL')}
        >
          <SelectValue>{i18n._(CATEGORY_FILTER_MESSAGES[filters.category])}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ALL" className={OPTION_CLASS}>
            <Trans>Усі категорії</Trans>
          </SelectItem>
          {availableCategories.map((category) => (
            <SelectItem key={category} value={category} className={OPTION_CLASS}>
              {i18n._(SECTION_MESSAGES[category])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {showOwnerFilter ? (
        <Select value={filters.ownerId} onValueChange={(ownerId) => onFiltersChange({ ownerId })}>
          <SelectTrigger
            data-testid="documents-owner-filter"
            aria-label={t`Власник`}
            className={controlClass(desk, filters.ownerId !== 'ALL')}
          >
            <SelectValue>{owner ? t`Власник: ${owner}` : t`Власник: усі`}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL" className={OPTION_CLASS}>
              <Trans>Усі власники</Trans>
            </SelectItem>
            {users?.map((u) => (
              <SelectItem key={u.id} value={u.id} className={OPTION_CLASS}>
                {u.displayName} ({u.email})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {showArchive ? (
        <button
          type="button"
          data-testid="documents-archive"
          aria-pressed={filters.archive}
          onClick={() => onFiltersChange({ archive: !filters.archive })}
          title={t`Архів`}
          className={controlClass(desk, filters.archive)}
        >
          {desk ? <Archive aria-hidden className="h-3.5 w-3.5" /> : null}
          <span data-testid="documents-archive-text" className={yields}>
            <Trans>Архів</Trans>
          </span>
        </button>
      ) : null}

      <Select value={sortKey} onValueChange={(v) => onSortKeyChange(v as SortKey)}>
        <SelectTrigger
          data-testid="documents-sort"
          aria-label={t`Сортування`}
          title={t`Сортування`}
          className={cn(controlClass(desk), '[&>svg:last-child]:hidden')}
        >
          <ArrowDown aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span data-testid="documents-sort-text" className={yields}>
            <SelectValue />
          </span>
        </SelectTrigger>
        <SelectContent>
          {SORT_OPTION_MESSAGES.map((option) => (
            <SelectItem key={option.value} value={option.value} className={OPTION_CLASS}>
              {i18n._(option.label)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  )

  if (desk) {
    return (
      <div className="@container flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {field}
          {controls}
        </div>
        {action}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2 px-4 pb-2 pt-3">
      <div className="flex items-center gap-3">
        {field}
        {action}
      </div>
      <div className="flex flex-wrap items-center gap-2">{controls}</div>
    </div>
  )
}
