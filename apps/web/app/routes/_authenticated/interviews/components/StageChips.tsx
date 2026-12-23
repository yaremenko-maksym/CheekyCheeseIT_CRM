import { useEffect, useRef, type KeyboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { InterviewStage } from '@crm/shared'
import { cn } from '@/lib/utils'
import { ALL_STAGES, STAGE_LABEL_MESSAGES } from '../constants'

export interface StageChipsProps {
  value: InterviewStage
  /** Absent until the board has an answer: a «0» would be a guess. */
  counts?: Record<InterviewStage, number> | undefined
  onChange: (stage: InterviewStage) => void
}

const STEP: Partial<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
}

/** The phone / tablet stage switch: one scrollable chip row, an ARIA APG radiogroup with a roving tab stop. */
export function StageChips({ value, counts, onChange }: StageChipsProps): React.JSX.Element {
  const { t, i18n } = useLingui()
  const chips = useRef(new Map<InterviewStage, HTMLButtonElement | null>())

  // Stryker disable next-line EqualityOperator: hasCounts is only an effect dependency; its negation flips on the same renders, so the effect runs the same
  const hasCounts = counts !== undefined

  // Also for the stage the page picks on load: it may lie outside the row's visible part.
  // Again when the counts arrive: they widen every chip.
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: every stage always has a mounted chip when effects run (ALL_STAGES is the whole enum)
    chips.current.get(value)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [value, hasCounts])

  function select(stage: InterviewStage) {
    onChange(stage)
    // Stryker disable next-line OptionalChaining: stage comes from ALL_STAGES, and every one of them has a mounted chip
    chips.current.get(stage)?.focus()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = ALL_STAGES.length - 1
    const current = ALL_STAGES.indexOf(value)
    const step = STEP[event.key]
    let target: number
    if (step !== undefined) target = (current + step + ALL_STAGES.length) % ALL_STAGES.length
    else if (event.key === 'Home') target = 0
    else if (event.key === 'End') target = last
    else return
    event.preventDefault()
    select(ALL_STAGES[target]!)
  }

  return (
    <div
      role="radiogroup"
      aria-label={t`Стадія`}
      onKeyDown={handleKeyDown}
      className="flex scroll-px-4 gap-2 overflow-x-auto overscroll-x-contain px-4 [scrollbar-width:none] sm:scroll-px-0 sm:px-0"
    >
      {ALL_STAGES.map((stage) => {
        const checked = stage === value
        return (
          <button
            key={stage}
            ref={(el) => {
              chips.current.set(stage, el)
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(stage)}
            className={cn(
              // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
              'inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-[15px] transition-colors',
              // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              checked
                ? // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                  'border-primary/40 bg-yellow-subtle text-foreground'
                : // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                  'border-border bg-card text-foreground hover:bg-accent/50',
            )}
          >
            <span>{i18n._(STAGE_LABEL_MESSAGES[stage])}</span>
            {counts && (
              <>
                {' '}
                <span className="tabular-nums text-muted-foreground">{counts[stage]}</span>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}
