import * as React from 'react'
import { createPortal } from 'react-dom'
import { useDeviceClass, useMediaQuery, type DeviceClass } from '@/hooks/use-device-class'
import { cn } from '@/lib/utils'
import { BottomSheet, type SheetDetents } from './bottom-sheet'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './sheet'

/** From here a docked panel stands beside the page instead of over it. */
const DOCK_QUERY = '(min-width: 90rem)'

/** On the root of a page with a docked sheet: the room the open sheet takes. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
export const DOCK_ROOM = '[body:has([data-docked][data-state=open])_&]:pr-[480px]'

// The sheet's own close, so one button serves all three presentations.
const CloseContext = React.createContext<() => void>(() => {})

/**
 * A close button for `children` or `footer` that works in whichever presentation is active.
 * A bare `SheetClose` / `DialogClose` / `Drawer.Close` has no context in the other presentations.
 * It calls `onOpenChange(false)` even while `dismissible={false}`: pressing it is an explicit
 * close, which `dismissible` does not guard; hide or disable it while a write is in flight.
 */
export function ResponsiveSheetClose(
  props: React.ButtonHTMLAttributes<HTMLButtonElement>,
): React.JSX.Element {
  const close = React.useContext(CloseContext)
  return (
    <button
      type="button"
      {...props}
      onClick={(event) => {
        props.onClick?.(event)
        close()
      }}
    />
  )
}

/**
 * The device class a sheet is shown for: the one it opened with, until it closes. A rotation or a
 * resize across a breakpoint then never remounts the content under the person's hands.
 */
export function useSheetDevice(open: boolean): DeviceClass {
  const live = useDeviceClass()
  const [opened, setOpened] = React.useState(live)
  if (!open && opened !== live) setOpened(live)
  return opened
}

export interface ResponsiveSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode // rendered as the accessible name on every class
  description?: React.ReactNode | undefined
  detents?: SheetDetents | undefined // mobile only; default ['content']
  side?: 'right' | 'center' | undefined // tablet/desktop presentation; default 'right'
  dismissible?: boolean | undefined // default true; false while a write is in flight
  footer?: React.ReactNode | undefined // sticky action bar, above the keyboard on mobile
  lead?: React.ReactNode | undefined // a text control before the title; it replaces the ✕ (not on 'center')
  testId?: string | undefined // of the dialog element, the same in every presentation
  initialFocus?: (() => HTMLElement | null) | undefined // focused on open; null = the first control
  returnFocus?: (() => HTMLElement | null) | undefined // focused after the close; null = the opener
  /**
   * From 1440 px the side panel is not modal: it stands beside the page, which stays in view and in
   * use. The page leaves the room for it with `DOCK_ROOM`. Not for `side="center"`.
   */
  docked?: boolean | undefined
  /** Docked with input that would be lost: a press on the page asks to close instead of acting. */
  guarded?: boolean | undefined
  children: React.ReactNode
}

/**
 * One sheet API, three presentations picked by `useDeviceClass()`: a Base UI bottom sheet on
 * mobile, the Radix side `Sheet` (`side="right"`) or the centred `Dialog` (`side="center"`) on
 * tablet and desktop. The dialog element carries `data-presentation="bottom" | "side" | "center"`.
 *
 * `children` and `footer` render inside the active presentation, so nested popovers and selects
 * behave as in any dialog. Close from inside with `ResponsiveSheetClose` (or `onOpenChange(false)`),
 * never a presentation's own `*Close` part. An open sheet keeps the presentation it
 * opened with (`useSheetDevice`): crossing a breakpoint only resizes it and remounts nothing.
 *
 * `docked`: from 1440 px the side panel is a non-modal column beside the page. Crossing 1440 px
 * mounts the content again, so what must survive lives above the sheet.
 *
 * `dismissible={false}`: Escape, an outside press, swipe-down, Android back and the built-in close
 * controls do not reach `onOpenChange` on any class; `ResponsiveSheetClose` still does. On mobile
 * this holds for every Android back press, including a later one the browser does not let the page
 * cancel: the sheet and its content stay as they are (nothing remounts), and the bottom sheet arms
 * its own close watcher for the next back. A back with a select or popover open closes that layer.
 * Known limit: an Android browser without `window.CloseWatcher` gives the page no way to catch
 * back, so back navigates history and unmounts the sheet even while not dismissible (a history-state
 * guard would be the fix; tracked as a follow-up).
 *
 * Never open a mobile (bottom) sheet from inside a Radix modal dialog: it reads the global
 * `pointer-events: none` that dialog puts on <body> as a nested layer, so every outside press is
 * refused and Android back is sent to the dialog underneath as an Escape.
 */
export function ResponsiveSheet({
  open,
  onOpenChange,
  title,
  description,
  detents,
  side,
  dismissible = true,
  footer,
  lead,
  testId,
  initialFocus,
  returnFocus,
  docked = false,
  guarded = false,
  children,
}: ResponsiveSheetProps): React.JSX.Element {
  const device = useSheetDevice(open)
  const hasRoom = useMediaQuery(DOCK_QUERY)
  const close = () => onOpenChange(false)

  if (device === 'mobile') {
    return (
      <CloseContext.Provider value={close}>
        <BottomSheet
          open={open}
          onOpenChange={onOpenChange}
          title={title}
          description={description}
          detents={detents}
          dismissible={dismissible}
          footer={footer}
          lead={lead}
          testId={testId}
          initialFocus={initialFocus}
          returnFocus={returnFocus}
        >
          {children}
        </BottomSheet>
      </CloseContext.Provider>
    )
  }

  const handleOpenChange = (next: boolean) => {
    if (next || dismissible) onOpenChange(next)
  }
  const focusOnOpen = (event: Event) => {
    const target = initialFocus?.()
    if (!target) return
    event.preventDefault()
    target.focus()
  }
  const focusOnClose = (event: Event) => {
    const target = returnFocus?.()
    if (!target) return
    event.preventDefault()
    target.focus()
  }
  // Inner padding keeps focus rings of edge-to-edge fields clear of the scroll container's clip.
  const scrollArea = (
    <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">{children}</div>
  )

  if (side === 'center') {
    return (
      <CloseContext.Provider value={close}>
        <Dialog open={open} onOpenChange={handleOpenChange}>
          <DialogContent
            data-presentation="center"
            data-testid={testId}
            onOpenAutoFocus={focusOnOpen}
            onCloseAutoFocus={focusOnClose}
            showCloseButton={dismissible}
            className="flex max-h-[calc(var(--modal-height)-2rem)] flex-col"
          >
            {/* pr-8 keeps a long title clear of the absolutely placed close control. */}
            <DialogHeader className="pr-8">
              <DialogTitle>{title}</DialogTitle>
              {description ? <DialogDescription>{description}</DialogDescription> : null}
            </DialogHeader>
            {scrollArea}
            {footer ? (
              <div data-slot="sheet-footer" className="flex shrink-0 justify-end gap-2">
                {footer}
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
      </CloseContext.Provider>
    )
  }

  const isBeside = docked && hasRoom
  // Stryker disable all: layout only; happy-dom computes no layout.
  const panel = cn(
    'flex w-full flex-col sm:max-w-[400px] lg:max-w-[420px] min-[90rem]:max-w-[480px]',
    // Under the top bar, over the guard.
    isBeside && 'top-[calc(var(--safe-top)+3.5rem)] z-41 shadow-none',
  )
  // Stryker restore all
  return (
    <CloseContext.Provider value={close}>
      {isBeside && open && guarded
        ? createPortal(
            // The page stays in view under it.
            <div
              aria-hidden
              data-testid="sheet-guard"
              className="fixed inset-0 z-40"
              onClick={close}
            />,
            document.body,
          )
        : null}
      <Sheet open={open} onOpenChange={handleOpenChange} modal={!isBeside}>
        <SheetContent
          side="right"
          data-presentation="side"
          data-testid={testId}
          onOpenAutoFocus={focusOnOpen}
          onCloseAutoFocus={focusOnClose}
          showCloseButton={dismissible && !lead}
          data-docked={isBeside || undefined}
          // Beside the page a press on it is a press on the page, not a way out.
          onInteractOutside={isBeside ? (event) => event.preventDefault() : undefined}
          className={panel}
        >
          {lead ? (
            <div className="flex shrink-0 items-center gap-5">
              {lead}
              <div className="min-w-0">
                <SheetTitle>{title}</SheetTitle>
                {description ? <SheetDescription>{description}</SheetDescription> : null}
              </div>
            </div>
          ) : (
            <SheetHeader className="pr-8">
              <SheetTitle>{title}</SheetTitle>
              {description ? <SheetDescription>{description}</SheetDescription> : null}
            </SheetHeader>
          )}
          {scrollArea}
          {footer ? (
            <div
              data-slot="sheet-footer"
              className="flex shrink-0 justify-end gap-2 border-t border-border pt-4"
            >
              {footer}
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </CloseContext.Provider>
  )
}
