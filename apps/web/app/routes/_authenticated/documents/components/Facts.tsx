import type { ReactNode } from 'react'

/** Label and value rows of the preview and the confirmations. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="flex flex-col text-left text-sm">{children}</dl>
}

/** One row; a value that is not known leaves the row out instead of drawing an empty one. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined) return null
  return (
    <div className="grid grid-cols-[minmax(96px,38%)_minmax(0,1fr)] gap-3 border-b border-border/60 py-2.5 leading-5 last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}
