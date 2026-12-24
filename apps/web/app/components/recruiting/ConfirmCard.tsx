import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Loader2 } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const BUTTON =
  'relative mt-0 h-auto min-h-11 w-full whitespace-normal px-7 sm:mt-0 lg:pointer-fine:min-h-9'

/**
 * A question of the recruiting screens: a card at the bottom edge of a phone with the action on top,
 * a centred dialog with two equal halves from 640. The focus starts on the way back, Escape takes it.
 */
export function ConfirmCard({
  open,
  title,
  description,
  children,
  back,
  act,
  destructive = false,
  pending = false,
  onBack,
  onAct,
  testId,
  actTestId,
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  children?: ReactNode
  /** The way back; «Скасувати» unless the question needs its own words. */
  back?: ReactNode
  act: ReactNode
  destructive?: boolean
  /** The request is on its way: the label and the width stay, the card waits for the answer. */
  pending?: boolean
  onBack: () => void
  onAct: () => void
  testId: string
  actTestId?: string | undefined
}) {
  const { t } = useLingui()
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !pending && onBack()}>
      <AlertDialogContent
        className={
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'bottom-[calc(var(--modal-bottom)+0.75rem)] top-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-4 rounded-xl bg-card p-5 sm:bottom-auto sm:top-[50%] sm:max-w-[440px] sm:translate-y-[-50%]'
        }
        data-testid={testId}
      >
        <div className="space-y-1.5">
          <AlertDialogTitle className="text-[17px] leading-6 wrap-anywhere">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-[15px] leading-5 wrap-anywhere">
            {description}
          </AlertDialogDescription>
        </div>
        <div className="min-h-0 overflow-y-auto">{children}</div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <AlertDialogCancel
            className={cn(
              BUTTON,
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'order-2 aria-disabled:opacity-45 sm:order-1',
              // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: weight only, the label says what the button does
              destructive && 'font-semibold',
            )}
            aria-disabled={pending || undefined}
            data-testid={`${testId}-back`}
          >
            {back ?? t`Скасувати`}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              // Radix would close the card here; the caller does, once there is an answer.
              event.preventDefault()
              if (!pending) onAct()
            }}
            className={cn(
              BUTTON,
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'order-1 aria-disabled:cursor-default sm:order-2',
              // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: colour only, the label says what the button does
              destructive && 'border border-border bg-transparent text-red-400 hover:bg-red-400/10',
            )}
            aria-busy={pending || undefined}
            aria-disabled={pending || undefined}
            data-testid={actTestId ?? `${testId}-act`}
          >
            {pending ? (
              <Loader2 aria-hidden className="absolute left-2 h-4 w-4 animate-spin" />
            ) : null}
            {act}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** The facts of a question or a read view: one key track, one value track. */
export function Facts({
  rows,
  className,
}: {
  rows: readonly { label: string; value: ReactNode }[]
  className?: string
}) {
  return (
    <dl
      className={cn('grid grid-cols-[minmax(96px,max-content)_minmax(0,1fr)] gap-x-4', className)}
    >
      {rows.map(({ label, value }) => (
        <div key={label} className="contents">
          <dt className="py-1.5 text-[13px] leading-5 text-muted-foreground">{label}</dt>
          <dd className="py-1.5 text-[15px] leading-5 wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
