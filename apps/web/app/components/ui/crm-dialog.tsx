import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { i18n } from '@/lib/i18n'
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { keepOpenOnToast } from '@/lib/keep-open-on-toast'
import { cn } from '@/lib/utils'
import { QuietStart, useQuietStart } from '@/hooks/use-quiet-start'
import { useReturnFocus } from '@/hooks/use-return-focus'
import {
  Dialog,
  DialogClose,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from './dialog'

// CrmDialogContent — always max-h-[90dvh], flex-col, scrollable body.
// A11y contract: the CALLER must place <DialogTitle> and <DialogDescription>
// (visible or sr-only) inside children. CrmDialogContent does NOT inject them.
// The `title` HTML attribute is NOT a substitute — it produces no accessible name.
//
// Correct usage:
//   <CrmDialogContent>
//     <CrmDialogHeader>
//       <DialogTitle>Заголовок</DialogTitle>
//       <DialogDescription className="sr-only">Краткое описание</DialogDescription>
//     </CrmDialogHeader>
//     <CrmDialogBody>...form fields...</CrmDialogBody>
//     <CrmDialogFooter>...buttons...</CrmDialogFooter>
//   </CrmDialogContent>

const CrmDialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    maxWidth?: string
    /** A save is in flight: the corner close button is off. */
    busy?: boolean
    /** It asks about money: the press that opened it cannot answer it (`useQuietStart`). */
    quietStart?: boolean
  }
>(
  (
    {
      className,
      children,
      maxWidth = 'sm:max-w-md',
      busy,
      quietStart = false,
      onOpenAutoFocus,
      onCloseAutoFocus,
      onInteractOutside,
      ...props
    },
    ref,
  ) => {
    // Return focus to a state opener, as DialogContent does: see useReturnFocus.
    const quiet = useQuietStart(quietStart)
    const focus = useReturnFocus(onOpenAutoFocus, onCloseAutoFocus)
    return (
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          ref={ref}
          className={cn(
            'fixed left-[50%] top-[var(--modal-center-y)] z-50 flex flex-col w-full translate-x-[-50%] translate-y-[-50%]',
            'max-h-[min(90dvh,calc(var(--modal-height)-1rem))] border border-border bg-card shadow-xl duration-200',
            // Stryker disable next-line StringLiteral: animation and corner radius only — happy-dom runs no CSS, so no unit test can see them.
            'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] sm:rounded-xl',
            maxWidth,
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
          {children}
          <DialogPrimitive.Close
            // 44 px to press, the icon where it was, as in `DialogContent`.
            // CR-M-4 (fix-round 2): `i18n._()` off the MODULE-LEVEL singleton
            // (`@/lib/i18n`, the same one `activateLocale` mutates) instead of
            // `useLingui()` — reads the CURRENT locale at render time without
            // needing an `I18nProvider` ancestor, unlike `dialog.tsx`'s sibling
            // Close button. Trade-off, spelled out per the experiment's own
            // question: this label does NOT re-render on a LIVE locale switch —
            // only on this component's own next natural re-render — which is
            // an acceptable cost for a Close button's `aria-label` (not a
            // long-lived on-screen string) and is what makes `crm-dialog.tsx`
            // migratable without the `useLingui()` cascade documented in
            // fix-round 1 (SPEC-M-1: 23 test files / ~230 tests break when this
            // same source is wrapped as a hook instead).
            aria-label={i18n._(msg`Закрити`)}
            onMouseDown={keepFieldFocus}
            data-testid="dialog-close"
            disabled={busy}
            className="absolute right-0.5 top-0.5 flex h-11 w-11 items-center justify-center rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-ring disabled:pointer-events-none"
          >
            <X className="h-4 w-4 shrink-0" aria-hidden />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPortal>
    )
  },
)
CrmDialogContent.displayName = 'CrmDialogContent'

// Fixed header — never scrolls away
const CrmDialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  <div className={cn('shrink-0 pt-6 pr-12 pb-4 pl-6', className)} {...props} />
)
CrmDialogHeader.displayName = 'CrmDialogHeader'

// Scrollable body
const CrmDialogBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex-1 overflow-y-auto px-6', className)} {...props} />
)
CrmDialogBody.displayName = 'CrmDialogBody'

// Fixed footer — never scrolls away
const CrmDialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'shrink-0 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end px-6 py-4 border-t border-border/50',
      className,
    )}
    {...props}
  />
)
CrmDialogFooter.displayName = 'CrmDialogFooter'

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogTitle,
  DialogDescription,
}
