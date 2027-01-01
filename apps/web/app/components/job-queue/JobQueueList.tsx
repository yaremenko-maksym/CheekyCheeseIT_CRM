import { useRoutePending } from '@/hooks/use-route-pending'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { CloudAlert, Inbox, SearchX, WifiOff } from 'lucide-react'
import type { JobQueueListItemDto, JobQueueTab } from '@crm/shared'
import { STATE_BUTTON, StateBlock } from '@/components/recruiting/ScreenStates'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { QueueRole } from '@/hooks/use-job-queue'
import { useMediaQuery, type DeviceClass } from '@/hooks/use-device-class'
import { DESK_TRACKS, DESK_WIDE, JobQueueRow, MENU_TRACK, TOUCH_TRACKS } from './JobQueueRow'

export interface JobQueueListProps {
  items: JobQueueListItemDto[] | undefined
  status: 'pending' | 'error' | 'success'
  tab: JobQueueTab
  role: QueueRole
  device: DeviceClass
  online: boolean
  /** The vacancy whose card is open beside the list. */
  selectedId?: string | undefined
  /** The authorized count of the current tab (server `counts[tab]`). */
  total: number
  /** A search / filter group is applied — an empty page then means "nothing matched", not "empty queue". */
  hasSearch: boolean
  hasFilters: boolean
  hasNextPage: boolean
  /** Any fetch of this query: an append started now would abort a running background refetch. */
  isFetching: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  /** The cursor is dead: the foot swaps its count, sentinel and retry for the restart, because the page's notice is out of view after a long scroll. */
  refreshRequired: boolean
  /** The element that scrolls the list: `rootMargin` applies only against an explicit root. */
  scrollRoot: HTMLElement | null
  onLoadMore: () => void
  onRetry: () => void
  onRestart: () => void
  onOpen: (opportunityId: string, newTab?: true) => void
  onHide: (item: JobQueueListItemDto) => void
  onResetFilters: () => void
  onClearSearch: () => void
}

const EMPTY: Record<JobQueueTab, { title: MessageDescriptor; body: MessageDescriptor }> = {
  NEW: {
    title: msg`Нових вакансій немає`,
    body: msg`Тут з’являються вакансії з джерел, які мають збіг зі стеком сеньйорів.`,
  },
  SUBMITTED: {
    title: msg`Ваша команда ще нікого не подала`,
    body: msg`Тут будуть вакансії, на які ваша команда подала сеньйорів.`,
  },
  HIDDEN: {
    title: msg`Немає прихованих вакансій`,
    body: msg`Тут будуть приховані вакансії.`,
  },
}

const DESK_HEAD =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'flex h-9 items-center border-b border-border bg-card pr-1 text-xs font-semibold text-muted-foreground'
// the rows of a phone go from edge to edge: their own inset is the one of the bars above them
// clipped so a hovered row stays inside the rounded corners
const DESK_CARD =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'max-lg:-mx-4 lg:overflow-hidden lg:rounded-xl lg:border lg:border-border lg:bg-card'

/** The column names, for the eye: every cell says its own to a screen reader. */
function DeskHead() {
  return (
    <div aria-hidden="true" className={DESK_HEAD}>
      <div className="min-w-0 flex-1 pl-3">
        <div className={DESK_TRACKS}>
          <span className="col-span-2">
            <Trans>Вакансія</Trans>
          </span>
          <span>
            <Trans>Рівень</Trans>
          </span>
          <span>
            <Trans>Збіг</Trans>
          </span>
          <span className={DESK_WIDE}>
            <Trans>Джерела</Trans>
          </span>
          <span>
            <Trans>Опубліковано</Trans>
          </span>
        </div>
      </div>
      <span className={MENU_TRACK} />
    </div>
  )
}

/** Rows in the tracks and the height of real ones, so nothing moves when they arrive. */
function SkeletonRows({ desk, rows }: { desk: boolean; rows: number }) {
  return Array.from({ length: rows }, (_, i) => (
    <div
      key={i}
      aria-hidden="true"
      data-testid="job-queue-skeleton-row"
      className="group flex border-b border-border/70 pr-1"
    >
      <div className="h-[106px] min-w-0 flex-1 py-3 pl-4 lg:h-[86px] lg:py-2 lg:pl-3">
        <div className={desk ? DESK_TRACKS : TOUCH_TRACKS}>
          <Skeleton className="size-4 max-lg:size-10 max-lg:rounded-[10px]" />
          <div className="space-y-2 pt-1 *:max-w-full">
            <Skeleton className="h-3.5 w-[220px] group-even:w-40" />
            <Skeleton className="h-2.5 w-32" />
            <Skeleton className="h-5 w-40 rounded-md" />
          </div>
          <Skeleton className="mt-1 h-3 w-8" />
          {desk ? <Skeleton className="mt-1 h-3 w-4" /> : null}
          {desk ? (
            <div className={DESK_WIDE}>
              <Skeleton className="mt-1 h-3 w-14" />
            </div>
          ) : null}
          {desk ? <Skeleton className="mt-1 h-3 w-18" /> : null}
        </div>
      </div>
      <span className={MENU_TRACK} />
    </div>
  ))
}

/** The list before its first page. */
export function JobQueueSkeleton({ desk }: { desk: boolean }) {
  return (
    <div data-testid="job-queue-loading" aria-busy="true" className={DESK_CARD}>
      {desk ? <DeskHead /> : null}
      <SkeletonRows desk={desk} rows={5} />
    </div>
  )
}

export function JobQueueList(props: JobQueueListProps) {
  // without a connection the first page is not on its way: the list says so instead of loading for ever
  const { pending, showSkeleton } = useRoutePending(
    !props.items && props.status === 'pending' && props.online,
  )
  const root = useRef<HTMLDivElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // backlog 381: a first-load retry unmounts its button; focus waits on the root until the result
  const retrying = useRef(false)

  useEffect(() => {
    if (!retrying.current || pending) return
    retrying.current = false
    const active = document.activeElement
    // focus the actor moved meanwhile is theirs
    if (active !== root.current && active !== document.body) return
    ;(listRef.current ?? retry.current)?.focus()
  }, [pending, props.items, props.status])

  return (
    <div ref={root} tabIndex={-1} className="outline-none">
      <ListBody
        {...props}
        pending={pending}
        showSkeleton={showSkeleton}
        listRef={listRef}
        retryRef={retry}
        onRetry={() => {
          retrying.current = true
          root.current!.focus()
          props.onRetry()
        }}
      />
    </div>
  )
}

function ListBody({
  pending,
  showSkeleton,
  listRef,
  retryRef,
  ...props
}: JobQueueListProps & {
  pending: boolean
  showSkeleton: boolean
  listRef: RefObject<HTMLUListElement | null>
  retryRef: RefObject<HTMLButtonElement | null>
}) {
  const { i18n } = useLingui()
  const { items, tab, scrollRoot, device } = props
  const desk = device === 'desktop'
  const roomy = useMediaQuery('(min-width: 360px)')
  const chips = desk ? 5 : device === 'tablet' ? 4 : roomy ? 3 : 2
  const foot = useRef<HTMLButtonElement>(null)
  const refreshFoot = useRef<HTMLButtonElement>(null)
  // read before the commit: a removal blurs with no event (React suppresses them during commit),
  // and a window switch leaves activeElement on the button. `contains` so a null activeElement
  // does not match an unmounted button's null ref.
  const footFocused =
    foot.current?.contains(document.activeElement) ||
    refreshFoot.current?.contains(document.activeElement)
  const loadMore = useRef(props.onLoadMore)
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)

  // "Завантажено ще N" only for a real append: same first row, longer list. A replaced list resets it.
  const first = items?.[0]?.opportunityId
  const length = items?.length ?? 0
  const [seenFirst, setSeenFirst] = useState(first)
  const [seenLength, setSeenLength] = useState(length)
  // rows added by the last append; 0 (or less, for a shrunk list) = nothing to announce
  const [added, setAdded] = useState(0)
  if (seenFirst !== first || seenLength !== length) {
    setSeenFirst(first)
    setSeenLength(length)
    // an empty list has no first row, so a first page after it never counts as an append
    setAdded(seenFirst === first ? length - seenLength : 0)
  }

  useEffect(() => {
    loadMore.current = props.onLoadMore
  })

  useEffect(() => {
    if (!sentinel || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMore.current()
      },
      { root: scrollRoot, rootMargin: '400px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [sentinel, scrollRoot])

  // `added` is positive only for a real append, so the list and the first new row both exist.
  // Keyed on the append: `added` outlives it and must not fire again when the button refocuses.
  useEffect(() => {
    if (footFocused && added > 0) {
      listRef
        .current!.querySelectorAll<HTMLButtonElement>('[data-row-open]')
        .item(length - added)
        .focus()
    }
  }, [length, added])

  // after the handoff above: focus on `body` here means the button went with no page to take over
  useEffect(() => {
    if (footFocused && document.activeElement === document.body) {
      ;(
        foot.current ??
        refreshFoot.current ??
        listRef.current?.querySelector<HTMLButtonElement>(':scope > li:last-child [data-row-open]')
      )?.focus()
    }
  })

  // `status` matters only without rows: a failed next page / refetch keeps them on screen
  if (pending && !showSkeleton) return <div className="min-h-60" aria-busy="true" />
  if (pending || !items) {
    return pending ? (
      <JobQueueSkeleton desk={desk} />
    ) : !props.online ? (
      <StateBlock
        area
        failed
        icon={WifiOff}
        testId="job-queue-offline"
        title={<Trans>Немає з’єднання</Trans>}
        text={<Trans>Дані з’являться, щойно з’єднання повернеться.</Trans>}
      />
    ) : (
      <StateBlock
        area
        failed
        icon={CloudAlert}
        testId="job-queue-error"
        title={<Trans>Не вдалося завантажити чергу</Trans>}
        text={<Trans>Спробуйте ще раз трохи пізніше.</Trans>}
      >
        <Button ref={retryRef} variant="secondary" className={STATE_BUTTON} onClick={props.onRetry}>
          <Trans>Повторити</Trans>
        </Button>
      </StateBlock>
    )
  }

  if (items.length === 0) {
    return props.hasSearch || props.hasFilters ? (
      <StateBlock
        area
        icon={SearchX}
        testId="job-queue-filtered-empty"
        title={<Trans>Нічого не знайдено</Trans>}
        text={
          !props.hasFilters ? (
            <Trans>Змініть пошук.</Trans>
          ) : !props.hasSearch ? (
            <Trans>Скиньте фільтри.</Trans>
          ) : (
            <Trans>Змініть пошук або скиньте фільтри.</Trans>
          )
        }
      >
        <div className="flex flex-wrap justify-center gap-2">
          {props.hasSearch && (
            <Button variant="secondary" className={STATE_BUTTON} onClick={props.onClearSearch}>
              <Trans>Очистити пошук</Trans>
            </Button>
          )}
          {props.hasFilters && (
            <Button variant="secondary" className={STATE_BUTTON} onClick={props.onResetFilters}>
              <Trans>Скинути фільтри</Trans>
            </Button>
          )}
        </div>
      </StateBlock>
    ) : (
      <StateBlock
        area
        icon={Inbox}
        testId="job-queue-empty"
        title={i18n._(EMPTY[tab].title)}
        text={i18n._(EMPTY[tab].body)}
      />
    )
  }

  const shown = items.length
  const total = props.total
  const armed = props.hasNextPage && !props.isFetching && !props.isFetchNextPageError
  // the count of all the tab's vacancies is not the count of what a search or filter matched
  const scoped = props.hasSearch || props.hasFilters
  return (
    <div className="flex flex-col gap-3">
      <div className={DESK_CARD}>
        {desk ? <DeskHead /> : null}
        <ul
          ref={listRef}
          // backlog 381: where focus lands after a first-load retry
          tabIndex={-1}
          data-testid="job-queue-list"
          className="outline-none"
        >
          {items.map((item) => (
            <li key={item.opportunityId} className="min-w-0">
              <JobQueueRow
                item={item}
                tab={tab}
                role={props.role}
                desk={desk}
                chips={chips}
                selected={item.opportunityId === props.selectedId}
                onOpen={props.onOpen}
                onHide={tab === 'HIDDEN' ? undefined : props.onHide}
              />
            </li>
          ))}
        </ul>
        {props.isFetchingNextPage && !props.refreshRequired ? (
          <div data-testid="job-queue-appending">
            <SkeletonRows desk={desk} rows={2} />
          </div>
        ) : null}
      </div>
      {!props.refreshRequired && (
        <div
          data-testid="job-queue-foot"
          // After a failed append: the height with the alert, kept while the retry shows one line
          // instead, so the scroll position does not jump.
          className={`flex flex-col items-center gap-2 text-sm text-muted-foreground ${
            props.isFetchNextPageError ? 'min-h-36 justify-between @min-[560px]:min-h-31' : ''
          }`}
        >
          {armed && <div ref={setSentinel} data-testid="job-queue-sentinel" aria-hidden="true" />}
          {/* remounted per tab: an in-place text change on a tab switch would be read out */}
          <p
            key={tab}
            data-testid="job-queue-live"
            aria-live="polite"
            className="text-center text-balance tabular-nums"
          >
            {props.hasNextPage ? (
              <span data-testid="job-queue-shown">
                {scoped ? (
                  added > 0 ? (
                    <Trans>
                      Завантажено ще {added}. Показано {shown}
                    </Trans>
                  ) : (
                    <Trans>Показано {shown}</Trans>
                  )
                ) : added > 0 ? (
                  <Trans>
                    Завантажено ще {added}. Показано {shown} із {total}
                  </Trans>
                ) : (
                  <Trans>
                    Показано {shown} із {total}
                  </Trans>
                )}
              </span>
            ) : (
              <span data-testid="job-queue-end">
                {added > 0 ? (
                  <Trans>
                    Завантажено ще {added}. Усі вакансії показано: {shown}
                  </Trans>
                ) : (
                  <Trans>Усі вакансії показано: {shown}</Trans>
                )}
              </span>
            )}
          </p>
          {/* a retry keeps the query's error flag until it settles; the loading line replaces the alert */}
          {props.hasNextPage && props.isFetchNextPageError && !props.isFetchingNextPage && (
            <div
              data-testid="job-queue-append-error"
              role="alert"
              className="flex flex-col items-center gap-1 text-center"
            >
              <p className="font-medium text-foreground">
                <Trans>Не вдалося завантажити ще</Trans>
              </p>
              <p>
                <Trans>Уже завантажені вакансії залишаються на екрані.</Trans>
              </p>
            </div>
          )}
          {props.hasNextPage && props.isFetchingNextPage && (
            <p role="status" className="sr-only">
              <Trans>Завантажуємо ще</Trans>
            </p>
          )}
          {/* a focus stop past the last row: without it Tab falls to `body` when it outruns the fetch.
              Becomes the retry after a failed append (the sentinel stays unmounted until a refetch clears the error).
              It stays mounted while a fetch is in flight, so keyboard focus is not dropped. */}
          {props.hasNextPage && (
            <Button
              ref={foot}
              data-testid={props.isFetchNextPageError ? 'job-queue-retry' : 'job-queue-load-more'}
              variant="outline"
              className="min-h-11 w-full text-foreground aria-disabled:cursor-default aria-disabled:opacity-45 @min-[560px]:w-auto lg:pointer-fine:min-h-9"
              aria-disabled={props.isFetching}
              onClick={(e) => {
                // an append started now would abort a running refetch
                if (props.isFetching) return
                e.currentTarget.focus() // Safari does not focus a clicked button
                props.onLoadMore()
              }}
            >
              {props.isFetchNextPageError ? <Trans>Повторити</Trans> : <Trans>Показати ще</Trans>}
            </Button>
          )}
        </div>
      )}
      {props.refreshRequired && (
        <div className="flex flex-col items-center gap-2 text-sm">
          <p className="text-center font-medium">
            <Trans>З’явилися оновлення</Trans>
          </p>
          <Button
            ref={refreshFoot}
            data-testid="job-queue-refresh-foot"
            variant="outline"
            className="min-h-11 w-full @min-[560px]:w-auto"
            onClick={props.onRestart}
          >
            <Trans>Показати</Trans>
          </Button>
        </div>
      )}
    </div>
  )
}
