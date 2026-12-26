import type { ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { OUTLINE_DESTRUCTIVE } from '@/components/ui/outline-destructive'
import { cn } from '@/lib/utils'

/** Asked before an unpublished text is dropped; the first focus is on the answer that keeps it. */
export function Question({
  open,
  title,
  text,
  keep,
  drop,
  onKeep,
  onDrop,
}: {
  open: boolean
  title: ReactNode
  text: ReactNode
  keep: ReactNode
  drop: ReactNode
  onKeep: () => void
  onDrop: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={onKeep}>
      <AlertDialogContent
        quietStart
        className="rounded-xl bg-card max-sm:bottom-[var(--modal-bottom)] max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[440px]"
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2 sm:grid sm:grid-cols-2 sm:space-x-0">
          <AlertDialogCancel className="mt-0 h-11 lg:pointer-fine:h-9">{keep}</AlertDialogCancel>
          <AlertDialogAction
            className={cn(OUTLINE_DESTRUCTIVE, 'h-11 lg:pointer-fine:h-9')}
            // The dialog's own close would also run `onKeep`.
            onClick={(event) => {
              event.preventDefault()
              onDrop()
            }}
          >
            {drop}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
