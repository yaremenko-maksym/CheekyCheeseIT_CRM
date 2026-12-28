import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { keepOpenOnToast } from '@/lib/keep-open-on-toast'
import { cn } from '@/lib/utils'
import { QuietStart, useQuietStart } from '@/hooks/use-quiet-start'
import { useReturnFocus } from '@/hooks/use-return-focus'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogPortal = DialogPrimitive.Portal
const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-50 bg-black/60 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none',
      className,
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

interface DialogContentProps extends React.ComponentPropsWithoutRef<
  typeof DialogPrimitive.Content
> {
  /** Default `true`. `false` drops the built-in close control (e.g. while a write is in flight). */
  showCloseButton?: boolean | undefined
  /** It asks about money: the press that opened it cannot answer it (`useQuietStart`). */
  quietStart?: boolean
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(
  (
    {
      className,
      children,
      showCloseButton = true,
      quietStart = false,
      onOpenAutoFocus,
      onCloseAutoFocus,
      onInteractOutside,
      ...props
    },
    ref,
  ) => {
    const { t } = useLingui()
    // Return focus to a state opener (shell-v2 §6): see useReturnFocus.
    const quiet = useQuietStart(quietStart)
    const focus = useReturnFocus(onOpenAutoFocus, onCloseAutoFocus)
    return (
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          ref={ref}
          className={cn(
            'fixed left-[50%] top-[var(--modal-center-y)] z-50 grid max-h-[calc(var(--modal-height)-1rem)] w-full grid-rows-[minmax(0,1fr)] max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border border-border bg-card p-6 shadow-xl duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none sm:rounded-xl',
            quiet.className,
            className,
          )}
          {...focus}
          onInteractOutside={keepOpenOnToast((event) => {
            if (quiet.isTooEarly(event)) event.preventDefault()
            onInteractOutside?.(event)
          })}
          onKeyDownCapture={quiet.onKeyDownCapture}
          {...props}
        >
          <QuietStart onAppear={quiet.open} />
          {/* The body scrolls, not the frame, so the absolute close control stays in view in a tall
              dialog. It inherits the frame's layout (grid or a caller's flex column) so children
              lay out as before; -m-1 p-1 keeps edge focus rings clear of the scroll clip. */}
          <div
            data-slot="dialog-body"
            className="-m-1 min-h-0 overflow-y-auto p-1 [align-items:inherit] [display:inherit] [flex-direction:inherit] [gap:inherit] [justify-items:inherit]"
          >
            {children}
          </div>
          {showCloseButton ? (
            // 44 px hit area, icon centred where the 24 px control used to sit.
            <DialogPrimitive.Close
              aria-label={t`Закрити`}
              onMouseDown={keepFieldFocus}
              data-testid="dialog-close"
              className="absolute right-0.5 top-0.5 flex h-11 w-11 items-center justify-center rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground"
            >
              <X className="h-4 w-4 shrink-0" aria-hidden />
            </DialogPrimitive.Close>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPortal>
    )
  },
)
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col space-y-1.5 text-center sm:text-left', className)} {...props} />
)
DialogHeader.displayName = 'DialogHeader'

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
    {...props}
  />
)
DialogFooter.displayName = 'DialogFooter'

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('text-lg font-semibold leading-none tracking-tight', className)}
    {...props}
  />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('text-sm text-muted-foreground', className)}
    {...props}
  />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
