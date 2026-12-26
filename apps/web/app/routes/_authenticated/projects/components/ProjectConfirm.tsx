import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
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
import { useDeviceClass, useMediaQuery } from '@/hooks/use-device-class'
import { usePressGuard } from '@/hooks/use-press-guard'
import { cn } from '@/lib/utils'

/** From here the create form stands beside the list instead of over it (spec §3.3). */
export const DOCK_QUERY = '(min-width: 1440px)'

/** A press beside the card, such as the second one of a double press, would take the focus out of it. */
const keepFocus = (event: MouseEvent) => {
  if (!(event.target as Element).closest('[role="alertdialog"]')) event.preventDefault()
}

const BUTTON =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'relative mt-0 h-auto min-h-11 w-full whitespace-normal px-7 sm:mt-0 lg:pointer-fine:min-h-9'

/**
 * A sheet becomes another component when the width changes its kind, so it mounts anew, over a
 * question that was open before it, and takes its presses. The question follows it
 * one frame later: a bottom sheet hides the rest of the page from readers in an effect of its own.
 */
function useSheetKind(): string {
  const kind = `${useDeviceClass()} ${useMediaQuery(DOCK_QUERY)}`
  const [settled, setSettled] = useState(kind)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setSettled(kind))
    return () => cancelAnimationFrame(frame)
  }, [kind])
  return settled
}

/**
 * A question of the project screens: a card at the bottom edge of a phone with the action on top, a
 * centred dialog with two equal halves from 640. The focus starts on the way back, Escape takes it.
 * On a phone the action comes up under the finger that asked for it, so a question that has just
 * appeared takes no press.
 */
export function ProjectConfirm({
  open,
  title,
  description,
  children,
  back,
  act,
  destructive,
  quiet,
  pending = false,
  disabled = false,
  focus,
  leaveTo,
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
  /** For taking back what nobody has agreed to yet: red words on a quiet button, in a wider card. */
  quiet?: boolean
  /** The request is on its way: the label and the width stay, the card waits for the answer. */
  pending?: boolean
  disabled?: boolean
  /** The field the question starts with; the way back without one. */
  focus?: RefObject<HTMLElement | null>
  /** The id that takes the focus when the button that opened the question is gone by the end of it. */
  leaveTo?: string
  onBack: () => void
  /** Without it there is nothing to confirm, only the way back. */
  onAct?: (() => void) | null | undefined
  testId: string
  actTestId?: string
}) {
  const { t } = useLingui()
  const stopped = pending || disabled
  const sheetKind = useSheetKind()
  const opener = useRef<Element | null>(null)
  const shownAt = useRef(0)
  const guard = usePressGuard(shownAt)
  // As the card comes to the page, so before any press can; the focus moves later.
  const markShown = useCallback(
    () => {
      shownAt.current = performance.now()
      document.addEventListener('mousedown', keepFocus)
      return () => document.removeEventListener('mousedown', keepFocus)
    },
    // Stryker disable next-line ArrayDeclaration: any constant list keeps the callback the same
    [],
  )
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !pending && onBack()}>
      <AlertDialogContent
        key={sheetKind}
        {...guard}
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'bottom-[calc(var(--modal-bottom)+0.75rem)] top-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-4 rounded-xl bg-card p-5 sm:bottom-auto sm:top-[50%] sm:max-w-[440px] sm:translate-y-[-50%]',
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          quiet && 'sm:max-w-[520px]',
        )}
        data-testid={testId}
        onCloseAutoFocus={(event) => {
          const next = leaveTo && document.getElementById(leaveTo)
          if (!next || opener.current!.isConnected) return
          event.preventDefault()
          next.focus()
        }}
        onOpenAutoFocus={(event) => {
          opener.current = document.activeElement
          if (!focus) return
          event.preventDefault()
          focus.current?.focus()
        }}
      >
        <div ref={markShown} className="space-y-1.5">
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
              'order-2 aria-disabled:opacity-45 sm:order-1 sm:only:col-span-2',
            )}
            aria-disabled={pending || undefined}
          >
            {back ?? t`Скасувати`}
          </AlertDialogCancel>
          {onAct ? (
            <AlertDialogAction
              onClick={(event) => {
                // Radix would close the card here; the caller does, once there is an answer.
                event.preventDefault()
                // An answered card is still on the screen while it fades.
                if (open && !stopped) onAct()
              }}
              className={cn(
                BUTTON,
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                'order-1 aria-disabled:cursor-default aria-disabled:not-aria-busy:opacity-45 sm:order-2',
                // The red of the theme leaves white text at 3.6:1.
                destructive && 'bg-red-700 text-white hover:bg-red-700/90',
                quiet && 'bg-secondary text-red-400 hover:bg-secondary/80',
              )}
              aria-busy={pending || undefined}
              aria-disabled={stopped || undefined}
              data-testid={actTestId ?? `${testId}-act`}
            >
              {pending ? (
                <Loader2 aria-hidden className="absolute left-2 h-4 w-4 motion-safe:animate-spin" />
              ) : null}
              {act}
            </AlertDialogAction>
          ) : null}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Old and new side by side, one line per value: the reader compares numbers, not sentences. */
export function WasBecomes({
  rows,
}: {
  rows: readonly { key: string; label: string; was: string; becomes: string }[]
}) {
  const { t } = useLingui()
  // A sum stays with its currency; a card too narrow for two long ones puts the currency below it.
  const cell = (key: string) =>
    cn(
      // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
      'py-1 pl-3 text-right',
      key === 'rate' && 'min-[360px]:whitespace-nowrap',
    )
  return (
    <table className="w-full text-left text-[15px] leading-5 tabular-nums">
      <thead>
        <tr className="text-[13px] text-muted-foreground">
          <td className="py-1" />
          <th scope="col" className="py-1 pl-3 text-right font-normal">{t`Було`}</th>
          <th scope="col" className="py-1 pl-3 text-right font-normal">{t`Стане`}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} data-testid={`becomes-${row.key}`}>
            <th scope="row" className="py-1 font-normal">
              {row.label}
            </th>
            <td className={cell(row.key)}>{row.was}</td>
            <td className={cn(cell(row.key), 'font-semibold')}>{row.becomes}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
