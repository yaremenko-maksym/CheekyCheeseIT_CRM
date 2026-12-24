import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { PublicColumn } from '@/components/public-column'
import { cn } from '@/lib/utils'

/** True where a frame around the state has the `<main>` and the brand: `AppShell`, the onboarding card. */
export const InShellContext = createContext(false)

/** False while `AppShell` keeps its page hidden behind the skeleton: nothing in it can take the focus. */
export const PageShownContext = createContext(true)

/** Buttons of a state: 44 px under a finger, 36 px on the desktop. */
export const STATE_ACTION_CLASS = 'h-11 lg:h-9 pointer-coarse:h-11'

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
  const inShell = useContext(InShellContext)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const isShown = useContext(PageShownContext)
  useEffect(() => {
    if (isShown) titleRef.current?.focus()
  }, [isShown])

  const block = (
    <div
      role={isError ? 'alert' : undefined}
      className={cn(
        'flex max-w-[520px] flex-col items-start gap-1.5',
        inShell && 'px-4 pt-4 pb-6 sm:px-6 lg:pt-16',
      )}
    >
      <span
        className={cn(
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
          'text-[17px] leading-[22px] font-semibold outline-none',
          // On the phone and the tablet the state title is the large page title, above the icon.
          inShell &&
            'max-lg:order-first max-lg:mb-2 max-lg:text-[28px] max-lg:leading-[34px] max-lg:font-bold max-lg:tracking-[-0.02em]',
        )}
      >
        {title}
      </h1>
      <p className="max-w-[420px] text-[13px] leading-[18px] text-muted-foreground">{text}</p>
      <div className="mt-3.5 flex flex-wrap gap-2">{actions}</div>
    </div>
  )
  return inShell ? block : <PublicColumn>{block}</PublicColumn>
}
