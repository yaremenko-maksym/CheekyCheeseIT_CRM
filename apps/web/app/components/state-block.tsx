import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { PublicColumn } from '@/components/public-column'
import { cn } from '@/lib/utils'

/**
 * The frame around the state, which has the `<main>` and the brand: `AppShell`, a section `page` in it
 * that brings its own padding, or the onboarding `card`, which has its padding too and no way home.
 */
export const StateFrameContext = createContext<'shell' | 'page' | 'card' | null>(null)

/** False while `AppShell` keeps its page hidden behind the skeleton: nothing in it can take the focus. */
export const PageShownContext = createContext(true)

/** Buttons of a state: 44 px and 16 px text under a finger, 36 px and 14 px on the desktop. */
export const STATE_ACTION_CLASS =
  'h-11 rounded-xl text-base font-semibold lg:pointer-fine:h-9 lg:pointer-fine:rounded-md lg:pointer-fine:text-sm'

interface StateBlockProps {
  icon: LucideIcon
  /** An error is announced as an alert and tints the icon. */
  isError?: boolean
  eyebrow?: ReactNode
  title: ReactNode
  text: ReactNode
  actions: ReactNode
}

/**
 * A state that takes the whole page: 404, a failed page, a crashed app. Inside the shell it is the
 * page content; outside it brings the login page's column. Its title is the page's only `h1` and
 * takes the focus, so a screen reader hears the state.
 */
export function StateBlock({
  icon: Icon,
  isError,
  eyebrow,
  title,
  text,
  actions,
}: StateBlockProps) {
  const frame = useContext(StateFrameContext)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const isShown = useContext(PageShownContext)
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: an effect runs after the ref of the always rendered title is set
    if (isShown) titleRef.current?.focus()
  }, [isShown])

  const block = (
    <div
      role={isError ? 'alert' : undefined}
      className={cn(
        // Stryker disable next-line StringLiteral: presentational classes, no browser check
        'flex max-w-[520px] flex-col items-start gap-1.5',
        frame === 'shell' && 'px-4 pt-4 pb-6 sm:px-6 lg:pt-16',
      )}
    >
      <span
        className={cn(
          // Stryker disable next-line StringLiteral: presentational classes, no browser check
          'mb-2 grid size-12 place-items-center rounded-[14px] border border-border bg-card',
          isError ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        <Icon className="size-[22px]" aria-hidden="true" />
      </span>
      {eyebrow && (
        <p className="text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase">
          {eyebrow}
        </p>
      )}
      <h1
        ref={titleRef}
        tabIndex={-1}
        className={cn(
          // The focus is a message to a screen reader; a ring would read as a control.
          'outline-none',
          // Stryker disable next-line StringLiteral: presentational classes, no browser check
          'text-[17px] leading-[22px] font-semibold',
          // On the phone and the tablet the state title is the large page title, above the icon.
          frame &&
            'max-lg:order-first max-lg:mb-2 max-lg:text-[28px] max-lg:leading-[34px] max-lg:font-bold max-lg:tracking-[-0.02em]',
        )}
      >
        {title}
      </h1>
      <p className="max-w-[420px] text-[13px] leading-[18px] text-pretty text-muted-foreground">
        {text}
      </p>
      <div className="mt-3.5 flex flex-wrap gap-2">{actions}</div>
    </div>
  )
  return frame ? block : <PublicColumn>{block}</PublicColumn>
}
