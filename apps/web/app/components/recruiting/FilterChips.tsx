import { useId } from 'react'
import { cn } from '@/lib/utils'

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const TOUCH_ROW = '-mt-1 flex gap-2 overflow-x-auto px-4 pb-1.5 pt-1 [scrollbar-width:none]'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const DESK_ROW = 'flex w-fit gap-1 rounded-xl border border-border bg-surface p-1'
const CHIP =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'group relative flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring'
const TOUCH_CHIP =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'h-11 rounded-full border-input-border bg-surface px-3.5 text-[15px] has-[:checked]:border-primary/30 has-[:checked]:bg-yellow-subtle'
const DESK_CHIP =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'h-8 rounded-lg border-transparent px-3 text-sm text-muted-foreground hover:text-foreground has-[:checked]:bg-accent has-[:checked]:text-foreground pointer-coarse:h-11'

/**
 * One choice out of a few with the count of each: a row of chips that scrolls sideways under 1024 px,
 * one segmented box from there. The labels are the same words on every width. Real radio buttons, so
 * the arrow keys and the group come from the browser.
 */
export function FilterChips<V extends string>({
  label,
  options,
  value,
  onChange,
  desk,
  testId,
}: {
  label: string
  options: readonly { value: V; label: string; count: number | null }[]
  value: V
  onChange: (value: V) => void
  desk: boolean
  testId: string
}) {
  const name = useId()
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
      className={desk ? DESK_ROW : TOUCH_ROW}
    >
      {options.map((option) => (
        <label
          key={option.value}
          data-testid={`${testId}-${option.value}`}
          className={cn(CHIP, desk ? DESK_CHIP : TOUCH_CHIP)}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
            className="absolute inset-0 cursor-pointer appearance-none opacity-0"
          />
          {option.label}
          {/* The place of the count is there before the number is, so nothing moves when it comes. */}
          <span className="min-w-[2ch] tabular-nums text-muted-foreground group-has-[:checked]:text-current">
            {option.count}
          </span>
        </label>
      ))}
    </div>
  )
}
