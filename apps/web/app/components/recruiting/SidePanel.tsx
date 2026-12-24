import type { ReactNode } from 'react'
import type { SheetDetents } from '@/components/ui/bottom-sheet'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { useMediaQuery } from '@/hooks/use-device-class'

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
  docked = false,
  dismissible = true,
  detents,
  onClose,
  footer,
  children,
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  docked?: boolean
  /** False while a write is on its way. */
  dismissible?: boolean
  detents?: SheetDetents
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}) {
  const roomToDock = useMediaQuery(DOCK_QUERY)

  if (docked && roomToDock) {
    return (
      <Sheet open={open} onOpenChange={(next) => !next && onClose()} modal={false}>
        <SheetContent
          side="right"
          data-presentation="docked"
          className="flex w-[480px] flex-col sm:max-w-[480px]"
          // The list beside the panel is there to be used; pressing it is no way out of the panel.
          onInteractOutside={(event) => event.preventDefault()}
        >
          <SheetHeader className="pr-8">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription className="sr-only">{description}</SheetDescription>
          </SheetHeader>
          <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">{children}</div>
          {footer ? (
            <div className="flex shrink-0 border-t border-border pt-4">{footer}</div>
          ) : null}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={title}
      description={<span className="sr-only">{description}</span>}
      detents={detents}
      dismissible={dismissible}
      footer={footer}
    >
      {children}
    </ResponsiveSheet>
  )
}
