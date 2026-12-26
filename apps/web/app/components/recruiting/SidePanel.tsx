import { useEffect, useLayoutEffect, type ReactNode } from 'react'
import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { useDeviceClass, useMediaQuery } from '@/hooks/use-device-class'
import { focusPanel, openPanelTitle } from './focus-panel'

/** From here a docked panel stands beside the page instead of over it. */
export const DOCK_QUERY = '(min-width: 1440px)'

/**
 * The right padding of a page that a docked panel stands beside: the panel and 24 px. The shell caps
 * a page at 1152 px, so a wide window has part of that free already.
 */
export const DOCK_ROOM =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'min-[90rem]:pr-[max(4px,calc(24px+var(--dock-inset,0px)-(100vw-1400px)/2))]'

/** One docked panel can open in the moment another one closes. */
let standing = 0

/** Tells the page and the messages of the shell what a docked panel takes, while it stands. */
function useDock(docked: boolean) {
  // Before the paint: the page, the messages and the panel move together.
  useLayoutEffect(() => {
    if (!docked) return
    standing += 1
    const { style } = document.documentElement
    style.setProperty('--dock-inset', '480px')
    const content = document.getElementById(SHELL_CONTENT_ID)
    // The header stays free, and it grows with the banners under it.
    const place = () =>
      content && style.setProperty('--dock-top', `${content.getBoundingClientRect().top}px`)
    place()
    const observer = new ResizeObserver(place)
    if (content) observer.observe(content)
    return () => {
      observer.disconnect()
      standing -= 1
      if (standing > 0) return
      style.removeProperty('--dock-inset')
      style.removeProperty('--dock-top')
    }
  }, [docked])
}

/** In the bottom sheet, whose own first focus lets go once the focus is inside. */
function FocusStart() {
  // Stryker disable next-line ArrayDeclaration: equivalent, any constant list focuses once
  useEffect(focusPanel, [])
  return null
}

/**
 * One object beside its list: a sheet on a phone, a side panel from 640 and, when `docked`, a panel
 * from 1440 that leaves the page in use. Keep the state of the content above this component: another
 * device class remounts the inside.
 */
export function SidePanel({
  open,
  title,
  description,
  docked,
  dismissible = true,
  tall,
  busy = false,
  testId,
  onClose,
  onEscapeKeyDown,
  onCloseAutoFocus,
  footer,
  children,
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  docked?: boolean
  /** False while a write is on its way. */
  dismissible?: boolean
  /** On a phone the sheet takes the whole height at once. */
  tall?: boolean
  /** The content is still loading. */
  busy?: boolean
  testId?: string
  onClose: () => void
  /** From 640, where the panel may leave Escape to a part of its content. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  /** From 640: `preventDefault` takes over where the focus goes on close. */
  onCloseAutoFocus?: (event: Event) => void
  footer?: ReactNode
  children: ReactNode
}) {
  const mobile = useDeviceClass() === 'mobile'
  const beside = useMediaQuery(DOCK_QUERY) && Boolean(docked)
  useDock(beside && open && !mobile)
  const heading = (
    <span data-panel-title tabIndex={-1} className="outline-none">
      {title}
    </span>
  )

  if (mobile) {
    return (
      <ResponsiveSheet
        open={open}
        onOpenChange={(next) => !next && onClose()}
        title={heading}
        description={<span className="sr-only">{description}</span>}
        detents={tall ? ['full'] : undefined}
        dismissible={dismissible}
        footer={footer}
      >
        <div data-testid={testId} aria-busy={busy || undefined}>
          <FocusStart />
          {children}
        </div>
      </ResponsiveSheet>
    )
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && (dismissible || beside) && onClose()}
      modal={!beside}
    >
      <SheetContent
        side="right"
        data-presentation={beside ? 'docked' : 'side'}
        data-testid={testId}
        aria-busy={busy || undefined}
        showCloseButton={dismissible || beside}
        className="flex w-full flex-col data-[presentation=docked]:top-[var(--dock-top,var(--safe-top))] data-[presentation=docked]:z-40 sm:max-w-[400px] lg:max-w-[420px] min-[90rem]:w-[480px] min-[90rem]:max-w-[480px]"
        // The list beside the panel is there to be used; pressing it is no way out of the panel.
        onInteractOutside={beside ? (event) => event.preventDefault() : undefined}
        {...(onEscapeKeyDown ? { onEscapeKeyDown } : {})}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusPanel()
        }}
        onCloseAutoFocus={(event) => {
          // Another panel took the place of this one, and the focus with it.
          if (openPanelTitle()) event.preventDefault()
          else onCloseAutoFocus?.(event)
        }}
      >
        <SheetHeader className="pr-8 text-left">
          <SheetTitle>{heading}</SheetTitle>
          <SheetDescription className="sr-only">{description}</SheetDescription>
        </SheetHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">{children}</div>
        {footer ? <div className="flex shrink-0 border-t border-border pt-4">{footer}</div> : null}
      </SheetContent>
    </Sheet>
  )
}
