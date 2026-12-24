import * as React from 'react'
import { Drawer } from '@base-ui/react/drawer'
import { useLingui } from '@lingui/react/macro'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'

type HeightDetent = 'half' | 'full'
/**
 * `['content']`: no snap points, the sheet is as tall as its content (capped at the viewport).
 * Otherwise the sheet is viewport-tall and opens at the first detent: `half` shows the top 50 %,
 * `full` all of it. Base UI snap points are heights, so "as tall as the content" cannot be one of
 * several; the type keeps `content` alone.
 */
export type SheetDetents = readonly ['content'] | readonly [HeightDetent, ...HeightDetent[]]

const SNAP_POINT: Record<HeightDetent, number> = { half: 0.5, full: 1 }

// An open Radix layer: a modal one (Select, DropdownMenu) sets `pointer-events: none` on <body>;
// every popper (Popover, Select in popper mode, menus) renders this wrapper. A tooltip's own popper
// is not a layer to close first, so it does not count; a layer that merely holds a tooltip deeper
// down still does. The body style is global, so a bottom sheet must never be opened from inside a
// Radix modal dialog.
function radixLayerOpen(): boolean {
  return (
    document.body.style.pointerEvents === 'none' ||
    Array.from(document.querySelectorAll('[data-radix-popper-content-wrapper]')).some(
      (wrapper) => !isTooltipPopper(wrapper),
    )
  )
}

// Radix puts `role="tooltip"` on the tooltip content, or on its visually hidden child when the
// content has an `aria-label`.
function isTooltipPopper(wrapper: Element): boolean {
  const content = wrapper.firstElementChild
  if (!content) return false
  return [content, ...Array.from(content.children)].some(
    (el) => el.getAttribute('role') === 'tooltip',
  )
}

// Radix DismissableLayer closes the top layer on an Escape keydown it hears on the document, and
// marks it handled (defaultPrevented), which the sheet's own Escape check reads as nested.
function dismissTopRadixLayer(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
}

// Android back: true when the sheet keeps it (a nested Radix layer took it, or not dismissible).
function keepOnBack(dismissible: boolean): boolean {
  // Radix layers do not hear Android back: hand it to the top one as an Escape. A tooltip portaled
  // above an open popover is the top layer, so that back closes the tooltip and the next the popover.
  if (radixLayerOpen()) {
    dismissTopRadixLayer()
    return true
  }
  return !dismissible
}

type Watcher = EventTarget & { destroy(): void }

export interface BottomSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode | undefined
  /** Default `['content']`. */
  detents?: SheetDetents | undefined
  /** `false` hides the icon close; Escape, swipe-down and an outside press are refused. */
  dismissible?: boolean | undefined
  /**
   * Text of the close control in the mobile form chrome (foundation «Mobile form chrome»): it leads
   * the header, the title is centred, the description is for screen readers only. While the sheet is
   * not dismissible the control keeps its place and its focus, and a press on it is refused.
   */
  closeLabel?: React.ReactNode | undefined
  footer?: React.ReactNode | undefined
  /** What takes focus on open; unset keeps the Base UI default (the first tabbable element). */
  /** `alertdialog`: a question that has to be answered. */
  role?: 'dialog' | 'alertdialog'
  initialFocus?: React.RefObject<HTMLElement | null> | undefined
  /** What takes focus back on close; unset keeps the Base UI default (the previous focus). */
  finalFocus?: React.RefObject<HTMLElement | null> | undefined
  children: React.ReactNode
}

/**
 * Mobile bottom sheet on the Base UI `Drawer`: drag handle, detents, safe-area padding and a footer
 * that rides above the on-screen keyboard. The popup carries `role="dialog"` and
 * `data-state="open"` like a Radix dialog, so `useAnyDialogOpen()` counts it.
 */
export function BottomSheet({
  open,
  onOpenChange,
  title,
  description,
  detents = ['content'],
  dismissible = true,
  closeLabel,
  footer,
  role = 'dialog',
  initialFocus,
  finalFocus,
  children,
}: BottomSheetProps): React.JSX.Element {
  const { t } = useLingui()
  const snapPoints =
    detents[0] === 'content'
      ? undefined
      : [...new Set((detents as readonly HeightDetent[]).map((d) => SNAP_POINT[d]))]
  // Controlled, so every open starts at the first detent: Base UI keeps the last one across a
  // caller-driven close.
  const [snapPoint, setSnapPoint] = React.useState<Drawer.Root.SnapPoint | null | undefined>(
    snapPoints?.[0],
  )
  const [wasOpen, setWasOpen] = React.useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    // Stryker disable next-line ConditionalExpression: a reset on close too differs only during the exit animation (the detent jumps while sliding out), which happy-dom cannot render
    if (open) setSnapPoint(snapPoints?.[0])
  }
  // The sheet's own CloseWatcher, armed after a back Base UI could not refuse (see below). At most
  // one of it and Base UI's watcher is live: arming destroys the previous one, and Base UI handling
  // a back destroys it (Base UI re-arms its own after a nested drawer closes).
  const ownWatcher = React.useRef<Watcher | null>(null)
  const destroyOwnWatcher = (): void => {
    ownWatcher.current?.destroy()
    ownWatcher.current = null
  }
  // Stryker disable next-line ObjectLiteral: the layout effect below overwrites it before any back can reach the listener
  const latest = React.useRef({ dismissible, onOpenChange })
  React.useLayoutEffect(() => {
    latest.current = { dismissible, onOpenChange }
  })
  // Gone on close and unmount: Base UI arms its own watcher on the next open.
  React.useEffect(() => destroyOwnWatcher, [open])
  // A back that asked the caller to close consumed its watcher. If the caller keeps the sheet open,
  // the next render re-arms one, so that back is still caught instead of leaving the page.
  const backClosePending = React.useRef(false)
  const [, forceRender] = React.useState({})
  const closeOnBack = (): void => {
    backClosePending.current = true
    forceRender({})
    latest.current.onOpenChange(false)
  }
  const armOwnWatcher = (): void => {
    // Only reached after a close-watcher back, which Base UI reports only when it exists.
    const Ctor = (window as unknown as { CloseWatcher: new () => Watcher }).CloseWatcher
    // Stryker disable next-line all: defensive; every caller arms after the previous watcher is gone (destroyed by Base UI's branch, or by the browser right after a non-cancelable cancel)
    destroyOwnWatcher()
    const watcher = new Ctor()
    ownWatcher.current = watcher
    watcher.addEventListener('cancel', (event) => {
      if (!keepOnBack(latest.current.dismissible)) {
        closeOnBack()
        return
      }
      if (event.cancelable) event.preventDefault()
      // Not cancelable: the browser destroys this watcher, so the next back needs a new one.
      else armOwnWatcher()
    })
  }
  React.useEffect(() => {
    if (!backClosePending.current) return
    backClosePending.current = false
    if (open) armOwnWatcher()
  })
  // Radix closes its layer on pointerdown, before Base UI reads the click as an outside press, so
  // whether a layer was open is recorded when the gesture starts.
  // Stryker disable next-line BooleanLiteral: every outside press starts with a pointerdown, which overwrites the initial value first
  const layerAtPointerDown = React.useRef(false)
  React.useEffect(
    () => {
      const record = () => {
        layerAtPointerDown.current = radixLayerOpen()
      }
      window.addEventListener('pointerdown', record, true)
      // Stryker disable next-line all: cleanup only; a leaked listener writes a ref of an unmounted sheet, nothing reads it
      return () => window.removeEventListener('pointerdown', record, true)
    },
    // Stryker disable next-line ArrayDeclaration: any constant dependency list runs the effect once per mount, as [] does
    [],
  )

  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next, details) => {
        if (details.reason === 'close-watcher') {
          // Base UI's watcher is live and handles this back, so the sheet's own one is redundant.
          destroyOwnWatcher()
          if (!keepOnBack(dismissible)) {
            closeOnBack()
            return
          }
          // Only one back press per user activation can be refused. On a later one Base UI's
          // `cancel()` is a no-op: it closes its internal state (the controlled `open` keeps the
          // sheet and its content as they are) and loses its watcher, so the sheet arms its own.
          if (details.event.cancelable) details.cancel()
          else armOwnWatcher()
          return
        }
        const nestedLayerDismiss =
          // A Radix layer inside the sheet (date popover, select) dismissed itself on this Escape.
          (details.reason === 'escape-key' && details.event.defaultPrevented) ||
          (details.reason === 'outside-press' && layerAtPointerDown.current)
        if (!nestedLayerDismiss && (next || dismissible)) {
          onOpenChange(next)
          return
        }
        // Refused, not ignored: Base UI then settles a swipe back on its snap point.
        details.cancel()
      }}
      snapPoints={snapPoints}
      snapPoint={snapPoints ? snapPoint : undefined}
      onSnapPointChange={(next, details) => {
        // Base UI resets to the first detent on every close it runs, also on a back the sheet
        // refused; an open sheet keeps its detent, and the next open starts at the first anyway.
        if (details.reason === 'close-watcher') {
          details.cancel()
          return
        }
        // Base UI reports a dismissing swipe as a `null` snap point before it asks to close;
        // cancelling that rejects the dismissal before the exit styles start.
        if (next === null && !dismissible) {
          details.cancel()
          return
        }
        setSnapPoint(next)
      }}
    >
      <Drawer.VirtualKeyboardProvider>
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm transition-opacity duration-300 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none" />
          {/* Ends above the mobile tab bar when the shell shows one (--sheet-bottom, globals.css). */}
          <Drawer.Viewport className="fixed inset-x-0 top-0 bottom-[var(--sheet-bottom,0px)] z-50 flex items-end">
            <Drawer.Popup
              role={role}
              initialFocus={initialFocus}
              finalFocus={finalFocus}
              data-presentation="bottom"
              data-state={
                open
                  ? 'open'
                  : // Stryker disable next-line StringLiteral: the popup stays mounted while closed only during its exit animation, which happy-dom never runs; the closed case of useAnyDialogOpen is asserted after unmount.
                    'closed'
              }
              className={cn(
                // Stryker disable next-line StringLiteral: pure layout and surface (flex/width/radius/colour); happy-dom computes no layout, so no test can tell these classes apart from none.
                'flex max-h-[calc(100dvh-env(safe-area-inset-top)-0.5rem-var(--sheet-bottom,0px))] w-full flex-col rounded-t-xl border-t border-border bg-card text-card-foreground shadow-xl outline-none',
                snapPoints &&
                  'h-[calc(100dvh-env(safe-area-inset-top)-0.5rem-var(--sheet-bottom,0px))]',
                // Stryker disable next-line StringLiteral: visual position only; Base UI resolves the snap offset itself (asserted through --drawer-snap-point-offset), happy-dom applies no transform.
                '[transform:translateY(calc(var(--drawer-snap-point-offset,0px)_+_var(--drawer-swipe-movement-y,0px)))]',
                // A fixed-height sheet slides down by the snap offset; the same padding keeps the footer
                // in view. A content sheet would only grow by it, so it gets none.
                snapPoints &&
                  '[padding-bottom:max(0px,calc(var(--drawer-snap-point-offset,0px)_+_var(--drawer-swipe-movement-y,0px)))] data-[ending-style]:[padding-bottom:0] data-[starting-style]:[padding-bottom:0]',
                'transition-transform duration-300 ease-out data-[swiping]:transition-none motion-reduce:transition-none',
                // Stryker disable next-line StringLiteral: enter and exit slide only; happy-dom runs no transitions and Base UI never sets starting/ending style there.
                'data-[ending-style]:[transform:translateY(100%)] data-[starting-style]:[transform:translateY(100%)]',
              )}
            >
              <div className="flex min-h-0 flex-1 flex-col">
                {/* Decorative: the close control and Escape are the accessible ways out. */}
                <div aria-hidden className="flex h-6 shrink-0 items-center justify-center">
                  <div className="h-[5px] w-9 rounded-full bg-muted-foreground/40" />
                </div>
                {closeLabel ? (
                  <div className="grid shrink-0 grid-cols-[minmax(max-content,1fr)_max-content_minmax(max-content,1fr)] items-center gap-2 px-4 pb-1">
                    <Drawer.Close
                      aria-disabled={!dismissible || undefined}
                      // The press leaves the focus in a field, so a layout that follows the focus
                      // (and the keyboard) does not move the control from under the finger.
                      onMouseDown={(e) => e.preventDefault()}
                      className={cn(
                        // Stryker disable next-line StringLiteral: size, colour and focus ring only; happy-dom computes none of them.
                        '-ml-2 h-11 justify-self-start rounded-sm px-2 text-[17px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        !dismissible && 'cursor-default opacity-45',
                      )}
                    >
                      {closeLabel}
                    </Drawer.Close>
                    <Drawer.Title className="text-[17px] font-semibold text-foreground">
                      {title}
                    </Drawer.Title>
                    {description ? (
                      <Drawer.Description className="sr-only">{description}</Drawer.Description>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex shrink-0 items-start gap-2 px-4 pb-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <Drawer.Title className="text-lg font-semibold text-foreground">
                        {title}
                      </Drawer.Title>
                      {description ? (
                        <Drawer.Description className="text-sm text-muted-foreground">
                          {description}
                        </Drawer.Description>
                      ) : null}
                    </div>
                    {dismissible ? (
                      <Drawer.Close
                        aria-label={t`Закрити`}
                        className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-opacity hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <X className="h-5 w-5" aria-hidden />
                      </Drawer.Close>
                    ) : null}
                  </div>
                )}
                <Drawer.Content
                  className={cn(
                    // Stryker disable next-line StringLiteral: pure layout (scroll container sizing and padding); happy-dom computes no layout or overflow.
                    'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4',
                    footer
                      ? 'pb-4'
                      : 'pb-[max(1rem,var(--sheet-safe-bottom,env(safe-area-inset-bottom)))]',
                  )}
                >
                  {children}
                </Drawer.Content>
                {footer ? (
                  <div
                    data-slot="sheet-footer"
                    className="shrink-0 border-t border-border bg-card px-4 pt-3 pb-[calc(0.75rem+max(var(--sheet-safe-bottom,env(safe-area-inset-bottom)),calc(var(--drawer-keyboard-inset,0px)-var(--sheet-bottom,0px))))]"
                  >
                    {footer}
                  </div>
                ) : null}
              </div>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.VirtualKeyboardProvider>
    </Drawer.Root>
  )
}
