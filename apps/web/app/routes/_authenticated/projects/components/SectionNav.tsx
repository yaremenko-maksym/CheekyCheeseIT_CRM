import { cn } from '@/lib/utils'

export interface SectionNavItem<T extends string> {
  value: T
  label: string
  testId?: string
}

/** One view out of a few, as a strip of equal-height segments (spec §3.3, §7): 44 px under a finger. */
export function SectionNav<T extends string>({
  items,
  value,
  onChange,
  label,
  // Stryker disable next-line BooleanLiteral: width only, see below
  fill = false,
  wrap = false,
  testId,
}: {
  items: readonly SectionNavItem<T>[]
  value: T
  onChange: (value: T) => void
  label: string
  /** Segments share the whole width (phone and tablet) instead of taking their own. */
  fill?: boolean
  /** For labels of any length: they wrap, and share the lines of a phone two by two. */
  wrap?: boolean
  testId?: string
}) {
  return (
    <nav
      aria-label={label}
      data-testid={testId}
      className={cn(
        // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
        'gap-1 rounded-xl border border-border bg-surface p-[3px]',
        fill ? 'flex' : 'inline-flex max-w-full',
        wrap && 'flex-wrap max-sm:flex',
      )}
    >
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          data-testid={item.testId}
          aria-current={item.value === value ? 'page' : undefined}
          onClick={() => onChange(item.value)}
          className={cn(
            'min-h-11 whitespace-nowrap rounded-[9px] px-2.5 text-[15px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-foreground',
            fill ? 'flex-1' : 'lg:text-sm lg:pointer-fine:min-h-8',
            wrap &&
              'min-w-0 whitespace-normal py-1.5 wrap-anywhere max-sm:flex-1 max-sm:basis-2/5 aria-[current=page]:bg-foreground aria-[current=page]:text-background',
          )}
        >
          {item.label}
        </button>
      ))}
    </nav>
  )
}
