import type React from 'react'
import { cn } from '@/lib/utils'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

// Stryker disable StringLiteral: layout and colour only; happy-dom computes no layout.
// 44 px under a coarse pointer at every width, 36 px under a fine one.
const BUTTON = 'mt-0 h-auto min-h-11 w-full whitespace-normal [@media(pointer:fine)]:min-h-9'
// Stryker restore StringLiteral

/**
 * A question of the money sheet: a card at the bottom edge on the phone, a 440 px dialog from 640.
 * The focus starts on the safe answer.
 */
export function ConfirmCard({
  open,
  title,
  children,
  safe,
  act,
  destructive = false,
  onSafe,
  onAct,
  testId,
}: {
  open: boolean
  title: React.ReactNode
  /** The sentence under the title. */
  children: React.ReactNode
  safe: React.ReactNode
  /** `null`: there is nothing to do but acknowledge. */
  act: React.ReactNode
  destructive?: boolean
  onSafe: () => void
  onAct: () => void
  /** Of the card; its buttons are `{testId}-safe` and `{testId}-act`. */
  testId: string
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onSafe()}>
      <AlertDialogContent
        className="bottom-[calc(var(--modal-bottom)+0.75rem)] top-auto w-[calc(100%-1.5rem)] translate-y-0 gap-5 rounded-lg bg-card p-5 sm:bottom-auto sm:top-[50%] sm:max-w-[440px] sm:translate-y-[-50%]"
        data-testid={testId}
      >
        <div className="space-y-1.5 text-center sm:text-left">
          <AlertDialogTitle className="text-base">{title}</AlertDialogTitle>
          <AlertDialogDescription>{children}</AlertDialogDescription>
        </div>
        {/* Equal halves from 640; on the phone the way out stands above the safe choice. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <AlertDialogCancel
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className={`${BUTTON} order-2 sm:order-1 sm:mt-0`}
            data-testid={`${testId}-safe`}
          >
            {safe}
          </AlertDialogCancel>
          {act && (
            <AlertDialogAction
              onClick={(e) => {
                // Radix would also report a close here, which is the safe answer.
                e.preventDefault()
                onAct()
              }}
              // Stryker disable all: layout and colour only; happy-dom computes no layout.
              className={cn(
                BUTTON,
                'order-1 sm:order-2',
                destructive && 'bg-destructive text-white hover:bg-destructive/90',
              )}
              // Stryker restore all
              data-testid={`${testId}-act`}
            >
              {act}
            </AlertDialogAction>
          )}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
