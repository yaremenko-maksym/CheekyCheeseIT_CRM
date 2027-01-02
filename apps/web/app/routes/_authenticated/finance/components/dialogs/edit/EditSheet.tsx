import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { Loader2 } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { FINE_POINTER_QUERY, useMediaQuery } from '@/hooks/use-media-query'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { focusFirstInvalid, keepFieldFocus } from '@/lib/focus-first-invalid'
import { Button } from '@/components/ui/button'
import { ResponsiveSheet, useSheetDevice } from '@/components/ui/responsive-sheet'
import type { LeaveSheet } from '../CreateTransactionDialog'
import { ConfirmCard } from '../create-transaction/ConfirmCard'
import { KeyHint } from '../create-transaction/SubmitBar'
import { txRowControl } from '../../../draft-view'
import { EditOutcomeAlert } from './EditOutcomeAlert'
import type { useEditErrors } from './use-edit-errors'
import type { EditState } from './use-edit-form'

const FIRST_FIELD = 'input:not(:disabled):not([type="file"]), textarea:not(:disabled)'

export interface EditSheetProps {
  open: boolean
  onClose: () => void
  /** From a page that makes room for the docked sheet and stays in use beside it. */
  leaveRef?: Ref<LeaveSheet> | undefined
  state: EditState
  testId: string
  title: ReactNode
  description: ReactNode
  /** `null`: the row can only be read. */
  submit: { label: ReactNode; testId: string } | null
  /** Why the save waits; `id` names the element that says so. */
  held?: { id: string } | null | undefined
  /** A definite failure of the last save, unless a field or a panel says it. */
  failure: string | null
  errors: Pick<ReturnType<typeof useEditErrors>, 'wrong' | 'show'>
  onSubmit: () => void
  /** The receipt is all the sheet asks for, so the focus starts on it, also on touch. */
  isReceiptFirst?: boolean
  children: ReactNode
}

/**
 * The frame of every edit of an existing transaction: the sheet, its way out, the outcome of the
 * last save and the one primary action. While a save runs the form keeps its place, locked.
 */
export function EditSheet({
  open,
  onClose,
  leaveRef,
  state,
  testId,
  title,
  description,
  submit,
  held,
  failure,
  errors,
  isReceiptFirst = false,
  onSubmit,
  children,
}: EditSheetProps) {
  const { write, isDirty, isSaving, isLocked } = state
  const isDesktop = useSheetDevice(open) === 'desktop'
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  const titleRef = useRef<HTMLSpanElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [leaving, setLeaving] = useState<{ next: () => void } | null>(null)
  const [failedSubmits, setFailedSubmits] = useState(0)
  const mayLose = isDirty && !isLocked
  const blocker = useLeaveGuard(open && mayLose)

  function leave(next: () => void) {
    if (mayLose) return setLeaving({ next })
    if (!isLocked) state.discard()
    next()
  }
  useImperativeHandle(leaveRef, () => leave)

  function press() {
    if (!submit || isLocked) return
    errors.show(errors.wrong)
    if (errors.wrong.length > 0) return setFailedSubmits((n) => n + 1)
    if (!held) onSubmit()
  }
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: on mount no field is marked, so there is nothing to focus.
    if (failedSubmits > 0) focusFirstInvalid(bodyRef.current)
  }, [failedSubmits])

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    const target = e.target as HTMLElement
    // React also sends the keys of the pickers and confirms opened from the sheet: they keep theirs.
    if (!target.closest(`[data-testid="${testId}"]`) || target.closest('[aria-expanded="true"]'))
      return
    const isField = target instanceof HTMLInputElement
    if (e.metaKey || e.ctrlKey || (isField && finePointer)) {
      e.preventDefault()
      press()
    } else if (isField) {
      // A touch keyboard's Enter never submits: it closes the keyboard.
      e.preventDefault()
      target.blur()
    }
  }

  return (
    <div className="contents" onKeyDown={handleKeyDown}>
      <ResponsiveSheet
        open={open}
        onOpenChange={(next) => !next && leave(onClose)}
        testId={testId}
        docked={leaveRef !== undefined}
        // Stryker disable next-line ArrayDeclaration,StringLiteral: the height of the phone sheet; happy-dom computes no layout.
        detents={['full']}
        lead={
          <button
            type="button"
            onClick={() => leave(onClose)}
            onMouseDown={keepFieldFocus}
            className="-mx-2 flex min-h-11 shrink-0 items-center gap-2 rounded-md px-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid={`${testId}-cancel`}
          >
            {isLocked || !submit ? <Trans>Закрити</Trans> : <Trans>Скасувати</Trans>}
            {finePointer && <KeyHint>Esc</KeyHint>}
          </button>
        }
        title={
          <span ref={titleRef} tabIndex={-1} className="outline-none">
            {title}
          </span>
        }
        description={<span className="text-[13px] tabular-nums">{description}</span>}
        // On touch the title, so that no keyboard opens.
        initialFocus={() =>
          (isReceiptFirst &&
            // Stryker disable next-line OptionalChaining: the body is mounted with the sheet.
            bodyRef.current?.querySelector<HTMLElement>('[data-receipt-picker]')) ||
          // Stryker disable next-line OptionalChaining: the body is mounted with the sheet.
          (isDesktop && !isLocked && bodyRef.current?.querySelector<HTMLElement>(FIRST_FIELD)) ||
          titleRef.current
        }
        // The row shows the outcome; a row that is not listed leaves the focus to the opener.
        returnFocus={() => txRowControl(state.base.id)}
        footer={
          submit && (
            <div className="w-full" onMouseDown={keepFieldFocus}>
              <Button
                onClick={press}
                aria-disabled={isLocked || !!held}
                aria-busy={isSaving}
                aria-describedby={held?.id}
                className="relative h-11 w-full text-base font-semibold aria-disabled:bg-secondary aria-disabled:text-muted-foreground"
                data-testid={submit.testId}
              >
                {/* The spinner stands beside the label, so the label never moves. */}
                <span className="relative">
                  {isSaving && (
                    <Loader2
                      className="absolute -left-6 top-1 animate-spin"
                      aria-hidden
                      data-testid="edit-spinner"
                    />
                  )}
                  {submit.label}
                </span>
                {finePointer && <KeyHint>⌘↵</KeyHint>}
              </Button>
              <p role="status" className="sr-only">
                {isSaving && <Trans>Зберігаємо</Trans>}
              </p>
            </div>
          )
        }
      >
        <div ref={bodyRef}>
          {write && <EditOutcomeAlert write={write} error={failure} />}
          {/* What was sent cannot be edited while its outcome is not known; its contrast stays. */}
          <fieldset
            disabled={isLocked}
            className="min-w-0 space-y-6 pb-2 [&_:disabled]:opacity-100"
          >
            {children}
          </fieldset>
        </div>
      </ResponsiveSheet>
      <ConfirmCard
        open={open && (leaving !== null || blocker.status === 'blocked')}
        title={<Trans>Вийти без збереження?</Trans>}
        safe={<Trans>Залишитися</Trans>}
        act={<Trans>Вийти</Trans>}
        destructive
        onSafe={() => {
          blocker.reset?.()
          setLeaving(null)
        }}
        onAct={() => {
          state.discard()
          // The closed form lets the navigation go on (`useLeaveGuard`).
          if (leaving) leaving.next()
          else onClose()
        }}
        testId="edit-dirty-close"
      >
        <Trans>Введені зміни не збережуться.</Trans>
      </ConfirmCard>
    </div>
  )
}
