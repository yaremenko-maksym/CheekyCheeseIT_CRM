import { Fragment, useId, type ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'

/**
 * One group of a record (`profiles.md`, Design): a heading with at most one action, then the keys
 * and values. On the phone the key stands above its value inside a grouped surface; from 640 px the
 * keys have a 144 px track of their own. One markup for both, so nothing mounts twice.
 */
export function RecordSection({
  title,
  action,
  children,
  testId,
}: {
  title: ReactNode
  action?: ReactNode
  children: ReactNode
  testId?: string
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} data-testid={testId}>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2
          id={id}
          className="text-xs leading-4 font-medium tracking-wide text-muted-foreground uppercase"
        >
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The one action of a group. Its name says which group, for those who hear it out of place. */
export function SectionAction({
  label,
  onClick,
  children,
  testId,
}: {
  label: string
  onClick: () => void
  children: ReactNode
  testId?: string
}) {
  return (
    <Button
      variant="link"
      aria-label={label}
      onClick={onClick}
      data-testid={testId}
      className="h-11 pr-0 pl-2 text-[13px] font-semibold"
    >
      {children}
    </Button>
  )
}

export function RecordFields({ children }: { children: ReactNode }) {
  return (
    <dl className="rounded-xl border border-border bg-card sm:rounded-none sm:border-0 sm:bg-transparent">
      {children}
    </dl>
  )
}

export function RecordField({
  label,
  children,
  testId,
}: {
  label: ReactNode
  children?: ReactNode
  testId?: string
}) {
  // `false`: a condition for the value that did not hold.
  const empty = children == null || children === '' || children === false
  return (
    <div
      data-testid={testId}
      className="ml-4 border-t border-border py-3 pr-4 first:border-t-0 sm:ml-0 sm:grid sm:grid-cols-[144px_minmax(0,1fr)] sm:gap-4 sm:pr-0 sm:first:border-t"
    >
      <dt className="text-[13px] leading-5 text-muted-foreground sm:text-[15px]">{label}</dt>
      <dd className="min-w-0 text-base leading-[22px] [overflow-wrap:anywhere] sm:text-[15px] sm:leading-5">
        {empty ? (
          <span className="text-muted-foreground">
            <Trans>Не вказано</Trans>
          </span>
        ) : (
          children
        )}
      </dd>
    </div>
  )
}

/** People, projects: one row each, the whole of it a link. */
export function RecordList({ children }: { children: ReactNode }) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {children}
    </ul>
  )
}
export const ROW_LINK =
  'flex min-h-[58px] items-center gap-3 px-4 py-2 transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset'

/** `part`: a run of the text that stays whole as long as it fits on a line. */
const broken = (text: string, part: RegExp) =>
  text
    .match(part)!
    .filter(Boolean)
    .map((run, at) => (
      <Fragment key={at}>
        {at > 0 ? <wbr /> : null}
        {run}
      </Fragment>
    ))

/** An address breaks before its «@» or after a dot, if it has to break at all. */
export function EmailText({ children }: { children: string }) {
  return broken(children, /@?[^@.]*\.?/g)
}

/** A Telegram name breaks after «_», if it has to break at all. */
export function TelegramText({ children }: { children: string }) {
  return broken(children, /[^_]*_?/g)
}
