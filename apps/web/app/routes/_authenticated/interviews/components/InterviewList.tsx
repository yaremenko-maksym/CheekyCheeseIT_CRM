import { CalendarX } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { InterviewDto } from '@crm/shared'
import { InterviewRow, InterviewRowSkeleton } from './InterviewRow'

export interface InterviewListProps {
  /** Already the selected stage's cards, already sorted. */
  interviews: readonly InterviewDto[]
  /** true: skeleton rows, aria-busy, sr-only «Завантаження співбесід». */
  isLoading: boolean
  showSenior: boolean
  /** One answer for every row, or per card (MANAGER writes only on the seniors marked canWrite). */
  canMove: boolean | ((interview: InterviewDto) => boolean)
  onOpen: (interview: InterviewDto) => void
  onMove: (interview: InterviewDto) => void
}

const SKELETON_ROWS = 5

/** Divider inset to the text column (tile + gap), as in the frames; the last row keeps its line too. */
const ITEM =
  "relative after:absolute after:right-0 after:bottom-0 after:left-12 after:h-px after:bg-border after:content-[''] min-[360px]:after:left-[52px]"

export function InterviewList({
  interviews,
  isLoading,
  showSenior,
  canMove,
  onOpen,
  onMove,
}: InterviewListProps): React.JSX.Element {
  if (isLoading) {
    return (
      <div aria-busy="true" data-testid="interview-list-loading">
        <span className="sr-only">
          <Trans>Завантаження співбесід</Trans>
        </span>
        <ul aria-hidden="true">
          {Array.from({ length: SKELETON_ROWS }, (_, i) => (
            <li key={i} className={ITEM}>
              <InterviewRowSkeleton />
            </li>
          ))}
        </ul>
      </div>
    )
  }

  if (interviews.length === 0) {
    return (
      <div className="flex flex-col items-center px-4 py-16 text-center">
        <span className="mb-4 flex size-12 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
          <CalendarX aria-hidden="true" className="size-5" />
        </span>
        <p className="text-base font-semibold text-foreground">
          <Trans>На цій стадії немає співбесід</Trans>
        </p>
        <p className="mt-1 max-w-xs text-sm text-muted-foreground">
          <Trans>Співбесіда з’явиться тут, коли її перемістять на цю стадію.</Trans>
        </p>
      </div>
    )
  }

  return (
    <ul>
      {interviews.map((interview) => (
        <li key={interview.id} className={ITEM}>
          <InterviewRow
            interview={interview}
            showSenior={showSenior}
            canMove={typeof canMove === 'function' ? canMove(interview) : canMove}
            onOpen={onOpen}
            onMove={onMove}
          />
        </li>
      ))}
    </ul>
  )
}
