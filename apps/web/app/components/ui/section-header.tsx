import type { ReactNode } from 'react'

interface SectionHeaderProps {
  children: ReactNode
  /** Per-currency day total or count; never summed across currencies by the caller. */
  trailing?: ReactNode
}

/** Overline section label; sticks to the top of its scroll pane, or below what is pinned there (`--section-top`). */
export function SectionHeader({ children, trailing }: SectionHeaderProps) {
  return (
    <div
      data-slot="section-header"
      className="sticky top-[var(--section-top,0px)] z-[1] flex items-center justify-between gap-3 bg-background/92 px-4 py-2 backdrop-blur-md"
    >
      <h2 className="text-xs leading-4 font-medium tracking-wide text-muted-foreground uppercase">
        {children}
      </h2>
      {trailing ? (
        <span className="text-xs leading-4 whitespace-nowrap tabular-nums text-muted-foreground">
          {trailing}
        </span>
      ) : null}
    </div>
  )
}
