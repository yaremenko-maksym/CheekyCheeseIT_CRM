import type { ReactNode, RefObject } from 'react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { Archive, ArrowUpDown, Search, WifiOff, X } from 'lucide-react'
import { StaleNotice } from '@/components/user-profile/ProfileStates'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useOnline } from '@/hooks/use-online'
import { useSearchText } from '@/hooks/use-search-text'
import { useSearchShortcut } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'
import { OptionPicker } from '../../../users/components/OptionPicker'
import { FOCUS_RING } from '../../../users/components/UsersTouchRow'
import {
  TEAMS_QUERY_MAX,
  type TeamsSearch,
  type TeamsSearchPatch,
  type TeamsSort,
  type TeamsStatus,
} from '../teams-search'

const TAB_LABEL: Record<TeamsStatus, MessageDescriptor> = {
  active: msg`Активні`,
  all: msg`Усі`,
  archived: msg`Архів`,
}

const MOST_FIRST = msg`Спочатку найбільше`
const SORTS: ReadonlyArray<{
  value: TeamsSort
  label: MessageDescriptor
  hint: MessageDescriptor
}> = [
  { value: 'name', label: msg`Назва`, hint: msg`А → Я` },
  { value: 'members', label: msg`Учасники`, hint: MOST_FIRST },
  { value: 'projects', label: msg`Проєкти`, hint: MOST_FIRST },
]

const COUNT = msg`{n, plural, one {# команда} few {# команди} many {# команд} other {# команди}}`

/** 44 px under a finger on any width, 36 px under a mouse on the desktop. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const CONTROL_HEIGHT = 'h-11 lg:pointer-fine:h-9'

function StatusTabs({
  statuses,
  status,
  onChange,
}: {
  statuses: readonly TeamsStatus[]
  status: TeamsStatus
  onChange: (next: TeamsStatus) => void
}) {
  const { t, i18n } = useLingui()
  return (
    <div
      role="tablist"
      aria-label={t`Фільтр команд`}
      data-testid="team-status-tabs"
      className="flex w-full rounded-xl border border-border bg-card p-0.5 lg:w-auto"
      onKeyDown={(event) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (step === 0) return
        event.preventDefault()
        const next = (statuses.indexOf(status) + step + statuses.length) % statuses.length
        onChange(statuses[next]!)
        ;(event.currentTarget.children[next] as HTMLElement).focus()
      }}
    >
      {statuses.map((value) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={value === status}
          tabIndex={value === status ? 0 : -1}
          data-testid={value === 'archived' ? 'toggle-archived-teams' : undefined}
          onClick={() => value !== status && onChange(value)}
          className={cn(
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            'flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[10px] px-4 text-sm font-semibold text-muted-foreground aria-selected:bg-accent aria-selected:text-foreground lg:min-w-24 lg:pointer-fine:h-8',
            FOCUS_RING,
          )}
        >
          {
            // Stryker disable next-line all: look only, the icon is hidden from a reader and the word says it
            value === 'archived' ? <Archive aria-hidden className="size-4" /> : null
          }
          {i18n._(TAB_LABEL[value])}
        </button>
      ))}
    </div>
  )
}

/**
 * Status, search and sort of the team list. One piece for every width: only CSS moves it, so a
 * turned tablet keeps the focus and what is being typed.
 */
export function TeamsToolbar({
  search,
  status,
  statuses,
  onSearchChange,
  searchBox,
  total,
  shown,
  stale,
  create,
}: {
  search: TeamsSearch
  status: TeamsStatus
  statuses: readonly TeamsStatus[]
  onSearchChange: (patch: TeamsSearchPatch, opts?: { replace?: boolean }) => void
  searchBox: RefObject<HTMLInputElement | null>
  /** The loaded teams and those the search left; `undefined` while there are none to count. */
  total: number | undefined
  shown: number
  /** The newest answer was a failure, and older rows are on the screen. */
  stale: { refetch: () => Promise<unknown> } | null
  /** The create button of the phone and the tablet; the desktop has it in the page header. */
  create: ReactNode
}) {
  const { t, i18n } = useLingui()
  const online = useOnline()
  const device = useDeviceClass()
  useSearchShortcut(searchBox)
  const { text, type } = useSearchText(search.q ?? '', (q) =>
    onSearchChange({ q: q || undefined }, { replace: true }),
  )
  const sort = SORTS.find(({ value }) => value === (search.sort ?? 'name'))!
  const filtering = (search.q ?? '').trim() !== ''

  return (
    <div className="@container flex flex-col gap-3">
      {online || total === undefined ? null : (
        <p
          role="status"
          data-testid="teams-offline"
          className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground"
        >
          <WifiOff aria-hidden className="size-4 shrink-0" />
          <Trans>Немає з’єднання. Показано збережені дані.</Trans>
        </p>
      )}
      {stale && online ? <StaleNotice query={stale} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        {statuses.length > 0 ? (
          <StatusTabs
            statuses={statuses}
            status={status}
            onChange={(next) => onSearchChange({ status: next })}
          />
        ) : null}
        <div className="relative min-w-[200px] flex-1 lg:max-w-[280px] lg:basis-[200px]">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            ref={searchBox}
            type="search"
            enterKeyHint="search"
            maxLength={TEAMS_QUERY_MAX}
            value={text}
            onChange={(event) => type(event.target.value)}
            placeholder={t`Пошук за назвою`}
            aria-label={t`Пошук команд`}
            className={cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'w-full rounded-xl border border-input-border bg-card pl-9 pr-11 text-base placeholder:text-muted-foreground lg:pointer-fine:text-sm [&::-webkit-search-cancel-button]:appearance-none',
              CONTROL_HEIGHT,
              FOCUS_RING,
            )}
          />
          {text ? (
            <button
              type="button"
              aria-label={t`Очистити пошук`}
              onClick={() => {
                // The button goes away with the text: the focus stays in the field.
                searchBox.current!.focus()
                type('')
              }}
              className={cn(
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                'absolute right-0 top-0 flex w-11 items-center justify-center rounded-xl text-muted-foreground',
                CONTROL_HEIGHT,
                FOCUS_RING,
              )}
            >
              <X aria-hidden className="size-4" />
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
        <OptionPicker<TeamsSort>
          // Stryker disable next-line StringLiteral: equivalent, the picker only asks whether it is a tablet
          device={device === 'mobile' ? 'mobile' : 'tablet'}
          desk={device === 'desktop'}
          title={t`Сортування`}
          listLabel={t`Сортування`}
          value={sort.value}
          options={SORTS.map(({ value, label, hint }) => ({
            value,
            label: i18n._(label),
            hint: i18n._(hint),
          }))}
          onPick={(next) => onSearchChange({ sort: next })}
          triggerProps={{
            'aria-label': t`Сортування: ${i18n._(sort.label)}, ${i18n._(sort.hint)}`,
            'data-testid': 'teams-sort',
            className: cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'flex w-11 shrink-0 items-center justify-center rounded-xl border border-input-border bg-card hover:bg-accent lg:pointer-fine:w-9',
              CONTROL_HEIGHT,
              FOCUS_RING,
            ),
          }}
        >
          <ArrowUpDown aria-hidden className="size-4" />
        </OptionPicker>
        {create}
        <p
          role="status"
          data-testid="teams-count"
          // Phone and tablet frames, and a table beside a team, have no room for it: there it is
          // only read out.
          className="max-lg:sr-only @max-[680px]:sr-only ml-auto shrink-0 whitespace-nowrap text-[13px] text-muted-foreground tabular-nums"
        >
          {!total ? '' : filtering ? t`${shown} з ${total}` : i18n._(COUNT.id, { n: total })}
        </p>
      </div>
    </div>
  )
}
