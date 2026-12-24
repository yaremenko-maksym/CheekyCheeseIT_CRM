import type { ReactNode } from 'react'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { useDeviceClass, useMediaQuery } from '@/hooks/use-device-class'

/** From here a docked panel stands beside the page instead of over it. */
export const DOCK_QUERY = '(min-width: 1440px)'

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

  if (mobile) {
    return (
      <ResponsiveSheet
        open={open}
        onOpenChange={(next) => !next && onClose()}
        title={title}
        description={<span className="sr-only">{description}</span>}
        detents={tall ? ['full'] : undefined}
        dismissible={dismissible}
        footer={footer}
      >
        <div data-testid={testId} aria-busy={busy || undefined}>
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
        // Docked it stands under the snackbars, whose corner it shares: their undo stays in reach.
        className="flex w-full flex-col data-[presentation=docked]:z-40 sm:max-w-[400px] lg:max-w-[420px] min-[90rem]:w-[480px] min-[90rem]:max-w-[480px]"
        // The list beside the panel is there to be used; pressing it is no way out of the panel.
        onInteractOutside={beside ? (event) => event.preventDefault() : undefined}
        {...(onEscapeKeyDown ? { onEscapeKeyDown } : {})}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SheetHeader className="pr-8 text-left">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="sr-only">{description}</SheetDescription>
        </SheetHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">{children}</div>
        {footer ? <div className="flex shrink-0 border-t border-border pt-4">{footer}</div> : null}
      </SheetContent>
    </Sheet>
  )
}
