import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'

/** The line of the reading text, `leading-[22px]`. */
const LINE_PX = 22

/** One part of a read view under its small heading; `h3` inside a panel, whose title is the `h2`. */
export function Section({
  title,
  heading: Heading = 'h2',
  children,
}: {
  title: ReactNode
  heading?: 'h2' | 'h3'
  children: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="pt-6">
      <Heading
        id={id}
        className="pb-1 text-xs font-semibold uppercase leading-5 tracking-wide text-muted-foreground"
      >
        {title}
      </Heading>
      {children}
    </section>
  )
}

/** Label and value, one ruled row each, on the same two tracks everywhere. */
export function FactRows({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl>
      {rows.map(({ label, value }) => (
        <div
          key={label}
          className="grid min-h-10 grid-cols-[120px_minmax(0,1fr)] items-center gap-x-4 border-b border-border py-2 text-[15px] leading-5"
        >
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Long text shows its first lines; the button is there only when something is really cut. */
export function Clamped({ lines, children }: { lines: number; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null)
  // measured before the first paint
  const [cut, setCut] = useState<boolean>()
  const [open, setOpen] = useState(false)
  const limit = lines * LINE_PX

  useLayoutEffect(() => {
    const node = content.current!
    const measure = () => setCut(node.offsetHeight > limit)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [limit])

  return (
    <div>
      <div
        data-testid="clamped"
        data-clamped={(cut && !open) || undefined}
        className="overflow-hidden data-[clamped]:[mask-image:linear-gradient(to_bottom,black_40%,transparent)]"
        style={open ? undefined : { maxHeight: limit }}
      >
        <div ref={content} className="flow-root text-[15px] leading-[22px] wrap-anywhere">
          {children}
        </div>
      </div>
      {cut ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-2 min-h-11 rounded-md px-2 text-[15px] font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-8"
        >
          {open ? <Trans>Згорнути</Trans> : <Trans>Читати повністю</Trans>}
        </button>
      ) : null}
    </div>
  )
}
