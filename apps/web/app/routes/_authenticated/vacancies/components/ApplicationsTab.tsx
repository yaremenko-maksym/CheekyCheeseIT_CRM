import { useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Users } from 'lucide-react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { VacancyApplication, VacancyApplicationStatus } from '@crm/shared'
import { FilterChips } from '@/components/recruiting/FilterChips'
import {
  isRefusal,
  LoadFailure,
  STATE_BUTTON,
  StateBlock,
} from '@/components/recruiting/ScreenStates'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useRoutePending } from '@/hooks/use-route-pending'
import type { ApplicationActions } from '../use-application-actions'
import {
  ApplicationsDeskTable,
  ApplicationsTouchList,
  ApplicationsTouchSkeleton,
} from './ApplicationRows'

export type ApplicationsFilter = 'ALL' | VacancyApplicationStatus

/** The card of the table on a desktop; under 1024 px the rows stand on the page itself. */
const CARD =
  // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
  'lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:rounded-xl lg:border lg:border-border lg:bg-card lg:[scrollbar-gutter:stable]'

/** The tab while the vacancy itself is not there yet: the place of the filter and the rows. */
export function ApplicationsSkeleton({
  desk,
  actions,
}: {
  desk: boolean
  actions: ApplicationActions
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5">
      <Skeleton className="mx-4 mb-1.5 h-11 rounded-full lg:mx-0 lg:mb-0 lg:h-[42px] lg:w-105 lg:rounded-xl lg:pointer-coarse:h-[54px]" />
      <div className={CARD}>
        {desk ? (
          <ApplicationsDeskTable
            applications={null}
            actions={actions}
            // Stryker disable next-line BooleanLiteral: equivalent, `applications={null}` draws no row that could be deleted
            canDelete={false}
            onOpen={() => {}}
            selectedId={undefined}
          />
        ) : (
          <ApplicationsTouchSkeleton />
        )}
      </div>
    </div>
  )
}

/** «Відгуки» (spec §3.1, §3.3, §8): the filter stays in place whatever stands under it. */
export function ApplicationsTab({
  query,
  desk,
  online,
  filter,
  onFilterChange,
  actions,
  canDelete,
  siteUrl,
  selectedId,
  onOpen,
}: {
  query: UseQueryResult<VacancyApplication[]>
  desk: boolean
  online: boolean
  filter: ApplicationsFilter
  onFilterChange: (filter: ApplicationsFilter) => void
  actions: ApplicationActions
  canDelete: boolean
  siteUrl: string | null
  selectedId: string | undefined
  onOpen: (application: VacancyApplication) => void
}) {
  const { t } = useLingui()
  const scroller = useRef<HTMLDivElement>(null)
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)

  const applications = isRefusal(query.error) ? undefined : query.data
  const matching = (status: ApplicationsFilter) =>
    applications?.filter((a) => status === 'ALL' || a.status === status)
  const shown = matching(filter)
  const count = (status: ApplicationsFilter) => matching(status)?.length ?? null
  const options = [
    { value: 'ALL', label: t`Усі`, count: count('ALL') },
    { value: 'NEW', label: t`Нові`, count: count('NEW') },
    { value: 'VIEWED', label: t`Переглянуті`, count: count('VIEWED') },
    { value: 'REJECTED', label: t`Відмова`, count: count('REJECTED') },
  ] as const
  const filterLabel = options.find((option) => option.value === filter)!.label

  const rows = { actions, canDelete, onOpen }
  const body = pending ? (
    showSkeleton ? (
      desk ? (
        <ApplicationsDeskTable {...rows} applications={null} selectedId={undefined} />
      ) : (
        <ApplicationsTouchSkeleton />
      )
    ) : null
  ) : !shown ? (
    <LoadFailure
      title={<Trans>Не вдалося завантажити відгуки</Trans>}
      error={query.error}
      online={online}
      busy={query.isFetching}
      onRetry={() => void query.refetch()}
      testId="applications-load-failure"
    />
  ) : count('ALL') === 0 ? (
    <StateBlock
      icon={Users}
      testId="applications-empty-state"
      title={<Trans>Поки немає відгуків</Trans>}
      text={<Trans>Відгуки з’являються тут, коли кандидат надсилає форму на сайті.</Trans>}
    >
      {siteUrl ? (
        <Button asChild variant="secondary" className={STATE_BUTTON}>
          <a href={siteUrl} target="_blank" rel="noopener noreferrer">
            <Trans>На сайті</Trans>
          </a>
        </Button>
      ) : null}
    </StateBlock>
  ) : shown.length === 0 ? (
    <StateBlock
      icon={Users}
      testId="applications-filtered-empty"
      title={<Trans>Немає відгуків із таким статусом</Trans>}
    >
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        onClick={() => onFilterChange('ALL')}
      >
        <Trans>Показати всі</Trans>
      </Button>
    </StateBlock>
  ) : desk ? (
    <ApplicationsDeskTable {...rows} applications={shown} selectedId={selectedId} />
  ) : (
    <ApplicationsTouchList {...rows} applications={shown} />
  )

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3.5"
      aria-busy={pending}
      data-testid="applications-tab"
    >
      {/* The result of a filter lies outside the focused control, so it is announced. */}
      <p role="status" className="sr-only">
        {pending
          ? t`Завантаження відгуків`
          : shown
            ? t`${filterLabel}. Показано відгуків: ${shown.length}.`
            : null}
      </p>
      <FilterChips<ApplicationsFilter>
        label={t`Фільтр відгуків за статусом`}
        options={options}
        value={filter}
        onChange={(next) => {
          // Every view starts from its first row.
          scroller.current!.scrollTop = 0
          onFilterChange(next)
        }}
        desk={desk}
        testId="applications-status-filter"
      />
      <div ref={scroller} data-testid="applications-scroller" className={CARD}>
        {body}
      </div>
    </div>
  )
}
