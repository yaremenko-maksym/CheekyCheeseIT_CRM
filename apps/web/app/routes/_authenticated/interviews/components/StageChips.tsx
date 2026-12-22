import { useRef, type KeyboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { InterviewStage } from '@crm/shared'
import { cn } from '@/lib/utils'
import { ALL_STAGES, STAGE_LABEL_MESSAGES } from '../constants'

export interface StageChipsProps {
  value: InterviewStage
  counts: Record<InterviewStage, number>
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

  function select(stage: InterviewStage) {
    onChange(stage)
    const chip = chips.current.get(stage)
    chip?.focus()
    chip?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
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
      className="flex gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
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
              'inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-[15px] transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              checked
                ? 'border-primary/40 bg-yellow-subtle text-foreground'
                : 'border-border bg-card text-foreground hover:bg-accent/50',
            )}
          >
            <span>{i18n._(STAGE_LABEL_MESSAGES[stage])}</span>{' '}
            <span className="tabular-nums text-muted-foreground">{counts[stage]}</span>
          </button>
        )
      })}
    </div>
  )
}
