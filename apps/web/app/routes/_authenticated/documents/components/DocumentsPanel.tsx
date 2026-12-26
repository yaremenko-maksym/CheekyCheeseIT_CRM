import { useLayoutEffect, useRef, type ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { useMediaQuery } from '@/hooks/use-device-class'
import { QuietStart, useQuietStart } from '@/hooks/use-quiet-start'
import { useReturnFocus } from '@/hooks/use-return-focus'

/** From here the panel stands beside the list instead of over it (spec §3.3). */
const DOCK_QUERY = '(min-width: 90rem)'

/**
 * The one container of the preview and the upload form: a sheet on a phone, a side panel over the
 * page from 640 px, and from 1440 px a 480 px panel beside the list, which stays usable. It can
 * appear under the hand that pressed a row, and «Видалити» in its footer asks nothing: quiet start.
 */
export function DocumentsPanel({
  open,
  onClose,
  title,
  footer,
  children,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  footer: ReactNode
  children: ReactNode
}) {
  const { t } = useLingui()
  const beside = useMediaQuery(DOCK_QUERY)
  const focus = useReturnFocus(undefined, undefined)
  const quiet = useQuietStart(true, true)

  if (!beside) {
    return (
      <ResponsiveSheet open={open} onOpenChange={onClose} title={title} footer={footer} quietStart>
        {children}
      </ResponsiveSheet>
    )
  }
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onClose} modal={false}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-docked=""
          aria-describedby={undefined}
          onOpenAutoFocus={focus.onOpenAutoFocus}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          // A press on the list is a press on the list, not a way out of the panel.
          onInteractOutside={(event) => event.preventDefault()}
          onKeyDownCapture={quiet.onKeyDownCapture}
          className="quiet-start fixed bottom-[var(--modal-bottom)] right-0 top-[calc(var(--safe-top)+3.5rem)] z-40 flex w-[480px] flex-col border-l border-border bg-card outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-right motion-reduce:animate-none"
        >
          <QuietStart onAppear={quiet.open} />
          <div className="flex min-h-14 shrink-0 items-center gap-3 border-b border-border py-2 pl-6 pr-4">
            <DialogPrimitive.Title className="min-w-0 flex-1 text-[17px] font-semibold leading-6 [overflow-wrap:anywhere]">
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Close
              aria-label={t`Закрити`}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11"
            >
              <X aria-hidden className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-4">
            {children}
          </div>
          <DockFooter>{footer}</DockFooter>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** The messages of the corner stand above the buttons of the panel: they read the height here. */
function tellHeight(box: HTMLElement) {
  const { style } = document.documentElement
  const observer = new ResizeObserver(() =>
    style.setProperty('--dock-footer', `${box.offsetHeight}px`),
  )
  observer.observe(box)
  return () => {
    observer.disconnect()
    style.removeProperty('--dock-footer')
  }
}

function DockFooter({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  // Stryker disable next-line ArrayDeclaration: any constant list runs once
  useLayoutEffect(() => tellHeight(box.current!), [])
  return (
    <div ref={box} className="shrink-0 border-t border-border px-6 py-3">
      {children}
    </div>
  )
}
