import { Link, useNavigate } from '@tanstack/react-router'
import { Users } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Vacancy } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { EMPLOYMENT_TYPE_LABEL_MESSAGES, formatVacancySalary, SENIORITY_LABELS } from '../constants'
import type { VacancyActions } from '../use-vacancy-actions'
import type { VacancyWrites } from '../use-vacancy-writes'
import { DomainIcon, VacancyMenu, VacancyStatusPill } from './VacancyMarks'

interface RowsProps {
  vacancies: Vacancy[]
  writes: Pick<VacancyWrites, 'of'>
  actions: VacancyActions
  onEdit: (vacancy: Vacancy) => void
}

const SKELETON_WIDTHS = 'w-[220px] w-40 w-[190px] w-[220px] w-40'.split(' ')

function RowMenu({
  vacancy,
  writes,
  actions,
  onEdit,
  className,
}: Omit<RowsProps, 'vacancies'> & { vacancy: Vacancy; className?: string }) {
  const writer = writes.of(vacancy.id)
  return (
    <VacancyMenu
      vacancy={vacancy}
      actions={actions}
      onEdit={onEdit}
      pending={writer.state === 'pending'}
      blocked={writer.blocked}
      className={className}
    />
  )
}

/**
 * Tile, text, count, menu: tracks of a fixed width, so a title wraps at the same edge in every row.
 * At 320 beside a classic scrollbar (15px of gutter) the title still has 141px.
 */
const TOUCH_ROW =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'relative grid min-h-24 grid-cols-[52px_minmax(0,1fr)_48px_44px] content-start items-start gap-y-0.5 py-3 pl-4 pr-1 after:absolute after:bottom-0 after:left-[68px] after:right-0 after:h-px after:bg-border/70'
const TILE =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'row-span-3 flex size-10 items-center justify-center rounded-[10px] border border-border bg-surface'
/** The second line: the level and the place, then the status at the same right edge in every row. */
const TOUCH_LINE =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'col-span-2 col-start-2 flex min-h-5 items-start justify-between gap-x-3'
const ROW_LINK =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'text-base font-medium leading-[22px] wrap-anywhere before:absolute before:inset-0 before:content-[""] active:before:bg-accent/40 focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring'

/** Phone and tablet (spec §3.1): the whole row is the link, the menu sits above it. */
export function VacanciesTouchList({ vacancies, ...rest }: RowsProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  return (
    <ul data-testid="vacancies-list">
      {vacancies.map((vacancy) => (
        <li
          key={vacancy.id}
          data-list-row
          data-testid={`vacancy-card-${vacancy.id}`}
          className={TOUCH_ROW}
        >
          <DomainIcon domain={vacancy.domain} className={TILE} />
          <Link
            to="/vacancies/$vacancyId"
            params={{ vacancyId: vacancy.id }}
            data-testid={`vacancy-title-link-${vacancy.id}`}
            className={ROW_LINK}
          >
            {vacancy.title}
          </Link>
          <span
            role="img"
            aria-label={t`Відгуків: ${vacancy.applicationsCount}`}
            className="flex h-[22px] items-center gap-1 justify-self-end text-sm tabular-nums text-muted-foreground"
          >
            <Users aria-hidden className="size-3.5" />
            {vacancy.applicationsCount}
          </span>
          <RowMenu
            vacancy={vacancy}
            {...rest}
            className="relative z-[1] col-start-4 row-span-3 row-start-1 self-center"
          />
          <div className={TOUCH_LINE}>
            <p className="flex min-w-0 flex-wrap gap-x-3 text-[13px] leading-[18px] text-muted-foreground">
              <span>{SENIORITY_LABELS[vacancy.seniority]}</span>
              <span className="min-w-0 wrap-anywhere">{vacancy.location}</span>
            </p>
            <VacancyStatusPill
              status={vacancy.status}
              testId={`vacancy-status-badge-${vacancy.id}`}
            />
          </div>
          <p className="col-span-2 col-start-2 text-[13px] leading-[18px] tabular-nums text-muted-foreground">
            {formatVacancySalary(vacancy, locale, i18n)}
          </p>
        </li>
      ))}
    </ul>
  )
}

/** Five rows in the tracks and the height of real ones, so nothing moves when they arrive. */
export function VacanciesTouchSkeleton() {
  return (
    <div aria-hidden data-testid="vacancies-skeleton">
      {SKELETON_WIDTHS.map((width, i) => (
        <div key={i} data-testid="skeleton-row" className={TOUCH_ROW}>
          <Skeleton className="row-span-3 size-10 rounded-[10px]" />
          <span className="flex h-[22px] items-center">
            <Skeleton
              className={cn(
                // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
                'h-3.5 max-w-full',
                width,
              )}
            />
          </span>
          <span className="flex h-[22px] items-center justify-self-end">
            <Skeleton className="h-3 w-8" />
          </span>
          <span className="row-span-3" />
          <span className={TOUCH_LINE}>
            <Skeleton className="h-2.5 w-20" />
            <Skeleton className="h-5 w-20 shrink-0 rounded-md" />
          </span>
          <Skeleton className="col-span-2 col-start-2 my-1 h-2.5 w-28 max-w-full" />
        </div>
      ))}
    </div>
  )
}

const TH =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'h-9 whitespace-nowrap border-b border-border px-3 text-left text-xs font-semibold text-muted-foreground'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const TD = 'border-b border-border/70 px-3 py-2 align-top text-sm leading-5'
/** Room for a salary of two lines, so a row with one is as high as the others and as the skeleton. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const DESK_ROW = 'h-[57px]'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const NUM = 'whitespace-nowrap tabular-nums'
/** «Опубліковано» needs a wide table: it goes at 1024 px and beside a docked form. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const WIDE = 'hidden @min-[1000px]:table-cell'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const WIDE_COL = 'hidden w-[116px] @min-[1000px]:table-column'

function DeskRow({
  vacancy,
  selected,
  ...rest
}: Omit<RowsProps, 'vacancies'> & { vacancy: Vacancy; selected: boolean }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const navigate = useNavigate()
  const about = [
    SENIORITY_LABELS[vacancy.seniority],
    i18n._(EMPLOYMENT_TYPE_LABEL_MESSAGES[vacancy.employmentType]),
    vacancy.location,
  ].join(', ')
  return (
    <tr
      data-list-row
      data-testid={`vacancy-card-${vacancy.id}`}
      aria-current={selected || undefined}
      // A press anywhere in the row opens the vacancy; the title is the keyboard and screen reader
      // way. The menu lives in a portal but bubbles through React, so only presses inside count.
      onClick={(event) => {
        const target = event.target as Element
        if (event.currentTarget.contains(target) && !target.closest('a, button')) {
          void navigate({ to: '/vacancies/$vacancyId', params: { vacancyId: vacancy.id } })
        }
      }}
      className={cn(
        DESK_ROW,
        // Stryker disable next-line StringLiteral: colour only, no test can tell these classes from none
        'cursor-pointer hover:bg-accent/50 aria-[current]:bg-accent aria-[current]:shadow-[inset_2px_0_0_var(--primary)]',
      )}
    >
      <td className={TD}>
        <div className="flex items-start gap-2.5">
          <DomainIcon domain={vacancy.domain} className="mt-0.5" />
          <div className="min-w-0">
            <Link
              to="/vacancies/$vacancyId"
              params={{ vacancyId: vacancy.id }}
              data-testid={`vacancy-title-link-${vacancy.id}`}
              className="rounded-sm font-medium wrap-anywhere hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {vacancy.title}
            </Link>
            <p className="text-[13px] leading-[18px] text-muted-foreground wrap-anywhere">
              {about}
            </p>
          </div>
        </div>
      </td>
      <td className={TD}>
        <span className="tabular-nums">{formatVacancySalary(vacancy, locale, i18n)}</span>
      </td>
      <td className={cn(TD, NUM)}>{vacancy.applicationsCount}</td>
      <td className={cn(TD, NUM, WIDE)}>
        <span className="text-muted-foreground">
          {vacancy.publishedAt ? formatDate(vacancy.publishedAt, locale) : null}
        </span>
      </td>
      <td className={TD}>
        <VacancyStatusPill status={vacancy.status} testId={`vacancy-status-badge-${vacancy.id}`} />
      </td>
      <td className="border-b border-border/70 px-2 py-1 align-top">
        <RowMenu vacancy={vacancy} {...rest} />
      </td>
    </tr>
  )
}

/** The desktop table (spec §3.3). Fixed tracks: loading, loaded and filtered rows share one grid. */
export function VacanciesDeskTable({
  vacancies,
  selectedId,
  ...rest
}: Omit<RowsProps, 'vacancies'> & {
  /** `null` while they load: skeleton rows in the same tracks. */
  vacancies: Vacancy[] | null
  /** The vacancy open in the panel beside the table. */
  selectedId: string | undefined
}) {
  const { t } = useLingui()
  return (
    <table
      aria-label={t`Вакансії`}
      data-testid={vacancies ? 'vacancies-list' : 'vacancies-skeleton'}
      className="w-full table-fixed border-separate border-spacing-0"
    >
      <colgroup>
        <col />
        <col className="w-[164px]" />
        <col className="w-24" />
        <col className={WIDE_COL} />
        <col className="w-[132px]" />
        <col className="w-12 pointer-coarse:w-15" />
      </colgroup>
      <thead className="sticky top-0 z-[3] bg-card">
        <tr>
          <th scope="col" className={TH}>
            <Trans>Вакансія</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Зарплата</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Відгуки</Trans>
          </th>
          <th scope="col" className={cn(TH, WIDE)}>
            <Trans>Опубліковано</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Статус</Trans>
          </th>
          <th scope="col" className={TH}>
            <span className="sr-only">
              <Trans>Дії</Trans>
            </span>
          </th>
        </tr>
      </thead>
      <tbody aria-hidden={!vacancies || undefined}>
        {vacancies
          ? vacancies.map((vacancy) => (
              <DeskRow
                key={vacancy.id}
                vacancy={vacancy}
                selected={vacancy.id === selectedId}
                {...rest}
              />
            ))
          : SKELETON_WIDTHS.map((width, i) => (
              <tr key={i} className={DESK_ROW}>
                <td className={TD}>
                  <div className="space-y-2 pl-6.5 pt-1">
                    <Skeleton
                      className={cn(
                        // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
                        'h-3 max-w-full',
                        width,
                      )}
                    />
                    <Skeleton className="h-2.5 w-48 max-w-full" />
                  </div>
                </td>
                <td className={TD}>
                  <Skeleton className="mt-1 h-3 w-24" />
                </td>
                <td className={TD}>
                  <Skeleton className="mt-1 h-3 w-6" />
                </td>
                <td className={cn(TD, WIDE)}>
                  <Skeleton className="mt-1 h-3 w-18" />
                </td>
                <td className={TD}>
                  <Skeleton className="h-5 w-22 rounded-md" />
                </td>
                <td className={TD} />
              </tr>
            ))}
      </tbody>
    </table>
  )
}
