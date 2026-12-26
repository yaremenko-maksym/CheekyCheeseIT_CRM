import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useQuestionGuard } from '@/hooks/use-double-press'
import { DOUBLE_PRESS_MS } from '@/lib/double-press'
import { cn } from '@/lib/utils'
import { useRoomToDock } from './use-room-to-dock'

const BUTTON = 'mt-0 h-auto min-h-11 w-full whitespace-normal lg:pointer-fine:min-h-9'

/**
 * A question above the user form: a card at the bottom edge on a phone, a centred dialog from 640.
 * The focus starts on the safe answer, and Escape gives it.
 */
export function ConfirmCard({
  open,
  title,
  description,
  children,
  safe,
  act,
  destructive,
  wide,
  onSafe,
  tooSoon,
  onAct,
  testId,
}: {
  open: boolean
  title: React.ReactNode
  description: React.ReactNode
  children?: React.ReactNode
  safe: React.ReactNode
  act: React.ReactNode
  destructive?: boolean
  wide?: boolean
  onSafe: () => void
  /** For a way back that loses something: true while a press on it may be the rest of a double one. */
  tooSoon?: (() => boolean) | undefined
  onAct: () => void
  /** Of the card; its buttons are `{testId}-safe` and `{testId}-act`. */
  testId: string
}) {
  const nowhere = useRef<boolean>(null)
  const guard = useQuestionGuard(open)
  // Where the form changes its container it joins the page again, over an open question: so the
  // question joins again after it.
  const container = `${useDeviceClass()} ${useRoomToDock()}`
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onSafe()}>
      <AlertDialogContent
        key={container}
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'bottom-[calc(var(--modal-bottom)+0.75rem)] top-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-4 rounded-lg bg-card p-5 sm:bottom-auto sm:top-[50%] sm:translate-y-[-50%]',
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          wide ? 'sm:max-w-[520px]' : 'sm:max-w-[420px]',
        )}
        data-testid={testId}
        {...guard}
        // Safari gives no focus to a clicked button, so there is nothing to give it back to: then the
        // form under the question takes it, not the page body (#1846).
        onOpenAutoFocus={() => {
          nowhere.current = document.activeElement === document.body
        }}
        onCloseAutoFocus={(e) => {
          const under = document.querySelector<HTMLElement>('[role="dialog"]')
          if (!nowhere.current || !under) return
          e.preventDefault()
          under.focus()
        }}
      >
        <div className="space-y-1.5 text-center sm:text-left">
          <AlertDialogTitle className="text-base">{title}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {description}
          </AlertDialogDescription>
        </div>
        <div className="min-h-0 overflow-y-auto">{children}</div>
        {/* Equal halves from 640; on a phone the action stands above the way back. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <AlertDialogCancel
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            className={cn(BUTTON, 'order-2 sm:order-1 sm:mt-0')}
            onClick={(e) => tooSoon?.() && e.preventDefault()}
            data-testid={`${testId}-safe`}
          >
            {safe}
          </AlertDialogCancel>
          <ActButton destructive={destructive} onAct={onAct} testId={`${testId}-act`}>
            {act}
          </ActButton>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * Silent for as long as a double press lasts. One question can follow another, and on a phone the
 * buttons of both are in the same place: the second tap must not answer what nobody has read.
 */
function ActButton({
  destructive,
  onAct,
  testId,
  children,
}: {
  destructive: boolean | undefined
  onAct: () => void
  testId: string
  children: React.ReactNode
}) {
  const [early, setEarly] = useState(DOUBLE_PRESS_MS > 0)
  useEffect(
    () => {
      const timer = setTimeout(() => setEarly(false), DOUBLE_PRESS_MS)
      return () => clearTimeout(timer)
    },
    // Stryker disable next-line ArrayDeclaration: equivalent, any list that never changes runs it once
    [],
  )
  return (
    <AlertDialogAction
      aria-disabled={early || undefined}
      onClick={(e) => {
        // Radix would also report a close here, which is the safe answer.
        e.preventDefault()
        if (!early) onAct()
      }}
      className={cn(
        BUTTON,
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'order-1 sm:order-2',
        // The red of the theme leaves white text at 3.6:1.
        // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: colour only, the label says what the button does
        destructive && 'bg-red-700 text-white hover:bg-red-700/90',
      )}
      data-testid={testId}
    >
      {children}
    </AlertDialogAction>
  )
}
