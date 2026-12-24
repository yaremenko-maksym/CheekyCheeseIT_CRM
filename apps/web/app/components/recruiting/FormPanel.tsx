import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { FINE_POINTER_QUERY, useMediaQuery } from '@/hooks/use-device-class'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import type { ObjectWriter } from '@/hooks/use-object-writer'
import { IS_APPLE } from '@/lib/shortcuts'
import { ConfirmCard } from './ConfirmCard'
import { PendingButton } from './PendingButton'
import { UnansweredWrite } from './UnansweredWrite'

/** The fields of the frames: 48 px, in one place for the shared inputs and selects. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const FIELDS =
  'space-y-5 pb-2 [&_:is(input,[role=combobox])]:h-12 [&_:is(input,textarea,[role=combobox])]:rounded-[10px] [&_:is(input,textarea,[role=combobox])]:text-base max-lg:[&_button]:min-h-11'

/** From here a docked form stands beside the list instead of over it. */
export const DOCK_QUERY = '(min-width: 1440px)'
// Stryker disable next-line StringLiteral: the keys of the other system are never drawn where the tests run
const SUBMIT_KEYS = IS_APPLE ? '⌘↵' : 'Ctrl ↵'

/** «Закрити без збереження?»: the one question before typed text is lost. */
export function DiscardQuestion({
  open,
  onBack,
  onAct,
}: {
  open: boolean
  onBack: () => void
  onAct: () => void
}) {
  const { t } = useLingui()
  return (
    <ConfirmCard
      open={open}
      title={t`Закрити без збереження?`}
      description={t`Введене у формі буде втрачено.`}
      back={t`Повернутися до форми`}
      act={t`Закрити`}
      destructive
      testId="form-discard"
      onBack={onBack}
      onAct={onAct}
    />
  )
}

/**
 * The container of a form: a sheet on a phone, a side panel from 640 and, when `docked`, a panel
 * beside the page from 1440, where the page keeps working. It asks before unsaved text is lost, on
 * its own close and on any way off the page, and nothing when there is none.
 *
 * The caller keeps the form state above this component: another device class remounts the inside.
 */
export function FormPanel({
  open,
  title,
  description,
  docked = false,
  dirty,
  writer,
  submitLabel,
  submitTrack,
  onSubmit,
  onClose,
  onSettled,
  testId,
  children,
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  docked?: boolean
  dirty: boolean
  writer: ObjectWriter
  submitLabel: string
  submitTrack?: string | undefined
  onSubmit: () => void
  onClose: () => void
  /** A check found out what became of a write that got no answer. */
  onSettled: (result: 'saved' | 'unchanged') => void
  /** Of the form; its buttons are `<testId>-cancel` and `<testId>-submit`. */
  testId: string
  children: ReactNode
}) {
  const { t } = useLingui()
  const roomToDock = useMediaQuery(DOCK_QUERY)
  const keyboard = useMediaQuery(FINE_POINTER_QUERY)
  const [asking, setAsking] = useState(false)
  const leave = useLeaveGuard(open && dirty)
  const pending = writer.state === 'pending'

  const requestClose = () => {
    if (pending) return
    if (dirty) setAsking(true)
    else onClose()
  }
  const submit = () => {
    if (!writer.blocked) onSubmit()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(IS_APPLE ? event.metaKey : event.ctrlKey)) return
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    event.preventDefault()
    submit()
  }

  const body = (
    <form
      noValidate
      className={FIELDS}
      data-testid={testId}
      onKeyDown={onKeyDown}
      onSubmit={(event) => event.preventDefault()}
    >
      <UnansweredWrite writer={writer} onSettled={onSettled} />
      {children}
    </form>
  )
  const footer = (
    <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
      <PendingButton
        variant="outline"
        className="order-2 sm:order-1"
        blocked={pending}
        onClick={requestClose}
        data-testid={`${testId}-cancel`}
      >
        {t`Скасувати`}
      </PendingButton>
      <PendingButton
        className="order-1 sm:order-2"
        pending={pending}
        blocked={writer.blocked}
        onClick={submit}
        data-testid={`${testId}-submit`}
        data-track={submitTrack}
      >
        {submitLabel}
        {keyboard ? (
          <kbd aria-hidden className="ml-2 rounded bg-primary-foreground/10 px-1 text-[11px]">
            {SUBMIT_KEYS}
          </kbd>
        ) : null}
      </PendingButton>
    </div>
  )

  const discard = (
    <DiscardQuestion
      open={asking || leave.status === 'blocked'}
      onBack={() => {
        setAsking(false)
        leave.reset?.()
      }}
      onAct={() => {
        setAsking(false)
        onClose()
        leave.proceed?.()
      }}
    />
  )

  if (docked && roomToDock) {
    return (
      <>
        <Sheet open={open} onOpenChange={(next) => !next && requestClose()} modal={false}>
          <SheetContent
            side="right"
            data-presentation="docked"
            className="flex w-[480px] flex-col sm:max-w-[480px]"
            // The list beside the form is there to be used; pressing it is no way out of the form.
            onInteractOutside={(event) => event.preventDefault()}
          >
            <SheetHeader className="pr-8">
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription className="sr-only">{description}</SheetDescription>
            </SheetHeader>
            <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">{body}</div>
            <div className="flex shrink-0 border-t border-border pt-4">{footer}</div>
          </SheetContent>
        </Sheet>
        {discard}
      </>
    )
  }

  return (
    <>
      <ResponsiveSheet
        open={open}
        onOpenChange={(next) => !next && requestClose()}
        title={title}
        description={<span className="sr-only">{description}</span>}
        detents={['full']}
        dismissible={!pending}
        footer={footer}
      >
        {body}
      </ResponsiveSheet>
      {discard}
    </>
  )
}
