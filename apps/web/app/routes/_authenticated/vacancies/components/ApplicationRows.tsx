import { Trans, useLingui } from '@lingui/react/macro'
import type { VacancyApplication, VacancyApplicationStatus } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { RowMenuTrigger } from '@/components/recruiting/RowMenuTrigger'
import { getInitials } from '@/components/users/constants'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { APPLICATION_STATUS_LABEL_MESSAGES } from '../constants'
import type { ApplicationActions } from '../use-application-actions'

export const APPLICATION_STATUSES = ['NEW', 'VIEWED', 'REJECTED'] as const

interface RowsProps {
  applications: VacancyApplication[]
  actions: Pick<ApplicationActions, 'of' | 'statusOf' | 'setStatus' | 'remove'>
  /** The API removes an application for ADMIN and HR only. */
  canDelete: boolean
  onOpen: (application: VacancyApplication) => void
}

// Stryker disable next-line ObjectLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
const STATUS_CLASS: Record<VacancyApplicationStatus, string> = {
  // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
  NEW: 'border-orange-500/40 bg-orange-500/15 text-orange-300',
  // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
  VIEWED: 'border-border bg-surface text-foreground',
  // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
  REJECTED: 'border-red-500/30 bg-red-500/10 text-red-400',
}

function StatusPill({ id, status }: { id: string; status: VacancyApplicationStatus }) {
  const { i18n } = useLingui()
  return (
    <span
      data-testid={`candidate-status-badge-${id}`}
      className={cn(
        // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
        'inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-md border px-1.5 text-xs font-medium',
        // Stryker disable next-line StringLiteral: colour only; the label names the status
        STATUS_CLASS[status],
      )}
    >
      {i18n._(APPLICATION_STATUS_LABEL_MESSAGES[status])}
    </span>
  )
}

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const MENU_ITEM = 'max-lg:min-h-11 pointer-coarse:min-h-11'

function RowMenu({
  application,
  actions,
  canDelete,
  className,
}: Omit<RowsProps, 'applications' | 'onOpen'> & {
  application: VacancyApplication
  className?: string
}) {
  const { t, i18n } = useLingui()
  const { id, fullName } = application
  const { state, blocked } = actions.of(id)
  return (
    <DropdownMenu>
      <RowMenuTrigger
        label={t`Дії: ${fullName}`}
        pending={state === 'pending'}
        blocked={blocked}
        testId={`candidate-more-${id}`}
        className={className}
      />
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          aria-label={t`Статус відгуку`}
          value={application.status}
          onValueChange={(status) =>
            actions.setStatus(application, status as VacancyApplicationStatus)
          }
        >
          {APPLICATION_STATUSES.map((status) => (
            <DropdownMenuRadioItem
              key={status}
              value={status}
              data-testid={`candidate-set-${status}-${id}`}
              className={MENU_ITEM}
            >
              {i18n._(APPLICATION_STATUS_LABEL_MESSAGES[status])}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {canDelete ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => actions.remove(application)}
              data-testid={`candidate-menu-delete-${id}`}
              className={cn(
                MENU_ITEM,
                // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
                'text-red-400 focus:text-red-400',
              )}
            >
              <Trans>Видалити відгук</Trans>
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const SKELETON_WIDTHS = 'w-40 w-48 w-36 w-44 w-32'.split(' ')

/** Initials, name over date and status, menu: the same tracks in every row and in the skeleton. */
const TOUCH_ROW =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'relative grid min-h-16 grid-cols-[40px_minmax(0,1fr)_auto_44px] items-center gap-x-3 gap-y-0.5 py-2 pl-4 pr-1 after:absolute after:bottom-0 after:left-[68px] after:right-0 after:h-px after:bg-border/70'
const TILE =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'row-span-2 flex size-10 items-center justify-center self-start rounded-full border border-border bg-surface text-sm font-semibold'
const ROW_BUTTON =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'col-span-2 text-left text-base font-medium leading-[22px] wrap-anywhere before:absolute before:inset-0 before:content-[""] active:before:bg-accent/40 focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring'

/** Phone and tablet (spec §3.1): the whole row opens the application, the menu sits above it. */
export function ApplicationsTouchList({ applications, onOpen, ...rest }: RowsProps) {
  const locale = useLocale()
  return (
    <ul data-testid="applications-list">
      {applications.map((application) => {
        const { id, fullName, createdAt } = application
        return (
          <li key={id} data-list-row data-testid={`candidate-card-${id}`} className={TOUCH_ROW}>
            <span aria-hidden className={TILE}>
              {getInitials(fullName).slice(0, 2)}
            </span>
            <button
              type="button"
              data-testid={`candidate-open-${id}`}
              onClick={() => onOpen(application)}
              className={ROW_BUTTON}
            >
              {fullName}
            </button>
            <RowMenu
              application={application}
              {...rest}
              className="relative z-[1] col-start-4 row-span-2 row-start-1"
            />
            <span className="col-start-2 text-[13px] leading-[18px] tabular-nums text-muted-foreground">
              {formatDate(createdAt, locale)}
            </span>
            <span className="col-start-3 flex justify-self-end">
              <StatusPill id={id} status={rest.actions.statusOf(application)} />
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function ApplicationsTouchSkeleton() {
  return (
    <div aria-hidden data-testid="applications-skeleton">
      {SKELETON_WIDTHS.map((width) => (
        <div key={width} data-testid="skeleton-row" className={TOUCH_ROW}>
          <Skeleton className="row-span-2 size-10 rounded-full" />
          <Skeleton
            className={cn(
              // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
              'col-span-2 h-3.5 max-w-full',
              width,
            )}
          />
          <span className="row-span-2" />
          <Skeleton className="col-start-2 h-2.5 w-18" />
          <Skeleton className="col-start-3 h-5 w-16 rounded-md" />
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
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const QUIET = 'whitespace-nowrap tabular-nums text-muted-foreground'

/** The desktop table (spec §3.3). Fixed tracks: loading, loaded and filtered rows share one grid. */
export function ApplicationsDeskTable({
  applications,
  selectedId,
  onOpen,
  ...rest
}: Omit<RowsProps, 'applications'> & {
  /** `null` while they load: skeleton rows in the same tracks. */
  applications: VacancyApplication[] | null
  /** The application open in the panel beside the table. */
  selectedId: string | undefined
}) {
  const { t } = useLingui()
  const locale = useLocale()
  return (
    <table
      aria-label={t`Відгуки`}
      data-testid={applications ? 'applications-list' : 'applications-skeleton'}
      className="w-full table-fixed border-separate border-spacing-0"
    >
      <colgroup>
        <col />
        <col className="w-28" />
        <col className="w-26" />
        <col className="w-[132px]" />
        <col className="w-12 pointer-coarse:w-15" />
      </colgroup>
      <thead className="sticky top-0 z-[3] bg-card">
        <tr>
          <th scope="col" className={TH}>
            <Trans>Кандидат</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Отримано</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Резюме</Trans>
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
      <tbody aria-hidden={!applications || undefined}>
        {applications
          ? applications.map((application) => {
              const { id } = application
              return (
                <tr
                  key={id}
                  data-list-row
                  data-testid={`candidate-card-${id}`}
                  aria-current={id === selectedId || undefined}
                  // A press anywhere in the row opens it; the name is the keyboard and screen reader
                  // way. The menu bubbles through React from its portal, so only presses inside count.
                  onClick={(event) => {
                    const target = event.target as Element
                    if (event.currentTarget.contains(target) && !target.closest('button')) {
                      onOpen(application)
                    }
                  }}
                  className="cursor-pointer hover:bg-accent/50 aria-[current]:bg-accent aria-[current]:shadow-[inset_2px_0_0_var(--primary)]"
                >
                  <td className={TD}>
                    <button
                      type="button"
                      data-testid={`candidate-open-${id}`}
                      onClick={() => onOpen(application)}
                      className="rounded-sm text-left font-medium wrap-anywhere hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {application.fullName}
                    </button>
                    <p className="text-[13px] leading-[18px] text-muted-foreground wrap-anywhere">
                      {application.email}
                    </p>
                  </td>
                  <td className={cn(TD, QUIET)}>{formatDate(application.createdAt, locale)}</td>
                  <td className={cn(TD, QUIET)}>
                    {application.resumeSizeBytes === null ? <Trans>Видалено</Trans> : 'PDF'}
                  </td>
                  <td className={TD}>
                    <StatusPill id={id} status={rest.actions.statusOf(application)} />
                  </td>
                  <td className="border-b border-border/70 px-2 py-1 align-top">
                    <RowMenu application={application} {...rest} />
                  </td>
                </tr>
              )
            })
          : SKELETON_WIDTHS.map((width) => (
              <tr key={width} className="h-[55px]">
                <td className={TD}>
                  <div className="space-y-2 pt-1">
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
                  <Skeleton className="mt-1 h-3 w-18" />
                </td>
                <td className={TD}>
                  <Skeleton className="mt-1 h-3 w-8" />
                </td>
                <td className={TD}>
                  <Skeleton className="h-5 w-18 rounded-md" />
                </td>
                <td className={TD} />
              </tr>
            ))}
      </tbody>
    </table>
  )
}
