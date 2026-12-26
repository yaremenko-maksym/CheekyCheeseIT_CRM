import { Ellipsis, Video } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { InterviewDto } from '@crm/shared'
import { cn } from '@/lib/utils'
import { safeHttpUrl } from '@/lib/safe-http-url'
import { useLocale } from '@/lib/i18n'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { STAGE_BADGE_COLORS, isResubmitted } from '../constants'
import { interviewCardId } from '../focus-moved-card'
import { formatInterviewWhen } from '../interview-when'

export interface InterviewRowProps {
  interview: InterviewDto
  /** ADMIN / HR true; SENIOR false (no senior name on line 2). */
  showSenior: boolean
  /** false: no «Дії» button; the 44 px track stays empty so rows align. */
  canMove: boolean
  onOpen: (interview: InterviewDto) => void
  /** «Дії» > «Перемістити». */
  onMove: (interview: InterviewDto) => void
}

/**
 * Spec §3.1: `40 | 1fr | 96 | 44`, `36 | 1fr | 88 | 44` under 360 px. Shared with the skeleton so loading never shifts.
 * -mr-3: on a phone «Дії» sits 4 px from the edge, which leaves the text column its width.
 */
const ROW_GRID =
  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
  'grid min-h-16 grid-cols-[36px_minmax(0,1fr)_88px_44px] grid-rows-[auto_auto] items-start gap-x-2.5 -mr-3 py-3 sm:mr-0 min-[360px]:gap-x-3 min-[360px]:grid-cols-[40px_minmax(0,1fr)_96px_44px]'

const TILE =
  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
  'col-start-1 row-span-2 row-start-1 flex size-9 items-center justify-center rounded-lg border border-border bg-card min-[360px]:size-10'

export function InterviewRow({
  interview,
  showSenior,
  canMove,
  onOpen,
  onMove,
}: InterviewRowProps): React.JSX.Element {
  const { t } = useLingui()
  // primitives-v2 §12: each row's actions button has its own name
  const title = interview.companyName
  const locale = useLocale()
  const callUrl = interview.callUrl ? safeHttpUrl(interview.callUrl) : null
  const hrName = interview.hrName

  return (
    // The open button's ::after stretches over this box, so the whole row opens the interview while
    // «Дзвінок» and «Дії» stay separate, focusable siblings above it (no nested interactive elements).
    // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
    <div className={cn('relative', ROW_GRID)}>
      <span
        aria-hidden="true"
        className={cn(
          TILE,
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'text-sm font-semibold uppercase',
        )}
      >
        {interview.companyName.charAt(0)}
      </span>
      <button
        type="button"
        id={interviewCardId(interview.id)}
        onClick={() => onOpen(interview)}
        className={cn(
          'col-start-2 row-start-1 text-left text-base font-medium leading-[22px] [overflow-wrap:anywhere]',
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          "after:absolute after:inset-0 after:rounded-md after:content-['']",
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring',
        )}
      >
        {interview.companyName}
      </button>
      <span className="col-start-3 row-start-1 whitespace-nowrap text-right text-[13px] leading-5 tabular-nums text-muted-foreground">
        {formatInterviewWhen(interview, locale)}
      </span>
      {/* Line 2 runs under the date track; «Дзвінок» keeps its right edge in every row. */}
      <div className="col-span-2 col-start-2 row-start-2 flex items-start gap-3 text-[13px] leading-5 text-muted-foreground">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 [overflow-wrap:anywhere]">
          {showSenior ? <span>{interview.seniorName}</span> : null}
          {hrName ? <span>{t`HR ${hrName}`}</span> : null}
          {isResubmitted(interview) ? (
            <span
              className={cn(
                // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                'inline-flex rounded-md border px-1.5 py-0.5 text-xs',
                STAGE_BADGE_COLORS.SUBMITTED,
              )}
            >
              <Trans>Подано повторно</Trans>
            </span>
          ) : null}
        </div>
        {callUrl ? (
          <a
            href={callUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              // -my-3 py-3: a 44 px touch target inside the 20 px line.
              'relative -my-3 inline-flex shrink-0 items-center gap-1 py-3 text-primary',
              // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
              'rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            )}
          >
            <Video aria-hidden="true" className="size-4 shrink-0" />
            <Trans>Дзвінок</Trans>
          </a>
        ) : null}
      </div>
      {canMove ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t`Дії: ${title}`}
              className="relative col-start-4 row-span-2 row-start-1 flex size-11 items-center justify-center self-center rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Ellipsis aria-hidden="true" className="size-5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onMove(interview)}>
              <Trans>Перемістити</Trans>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}

/** A loading row with the real row's geometry. */
export function InterviewRowSkeleton(): React.JSX.Element {
  return (
    <div data-testid="interview-row-skeleton" className={ROW_GRID}>
      <Skeleton
        className={cn(
          TILE,
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'border-0',
        )}
      />
      <Skeleton className="col-start-2 row-start-1 h-4 w-3/5" />
      <Skeleton className="col-start-3 row-start-1 h-4 w-16 justify-self-end" />
      <Skeleton className="col-start-2 row-start-2 mt-2 h-3 w-2/5" />
    </div>
  )
}
