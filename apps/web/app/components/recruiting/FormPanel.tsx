import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useLingui } from '@lingui/react/macro'
import { FINE_POINTER_QUERY, useMediaQuery } from '@/hooks/use-device-class'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import type { ObjectWriter } from '@/hooks/use-object-writer'
import { IS_APPLE } from '@/lib/shortcuts'
import { ConfirmCard } from './ConfirmCard'
import { PendingButton } from './PendingButton'
import { SidePanel } from './SidePanel'
import { UnansweredWrite } from './UnansweredWrite'

/** The fields of the frames: 48 px, in one place for the shared inputs and selects. */
const FIELDS =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'space-y-5 pb-2 [&_:is(input,[role=combobox])]:h-12 [&_:is(input,textarea,[role=combobox])]:rounded-[10px] [&_:is(input,textarea,[role=combobox])]:text-base max-lg:[&_button]:min-h-11 pointer-coarse:[&_button]:min-h-11'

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
 * A form in a `SidePanel` with its two buttons in the footer. It asks before unsaved text is lost, on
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
  submitRef,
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
  /** Takes the focus back from a part of the form that went away. */
  submitRef?: RefObject<HTMLButtonElement | null>
  onSubmit: () => void
  onClose: () => void
  /** A check found out what became of a write that got no answer. */
  onSettled: (result: 'saved' | 'unchanged') => void
  /** Of the form; its buttons are `<testId>-cancel` and `<testId>-submit`. */
  testId: string
  children: ReactNode
}) {
  const { t } = useLingui()
  const keyboard = useMediaQuery(FINE_POINTER_QUERY)
  const [asking, setAsking] = useState(false)
  const leave = useLeaveGuard(open && dirty)
  const ownRef = useRef<HTMLButtonElement>(null)
  const submitButton = submitRef ?? ownRef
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
      <UnansweredWrite
        writer={writer}
        takesFocus
        onSettled={(result) => {
          // The notice goes with its button; the way on is to send again.
          if (result === 'unchanged') submitButton.current?.focus()
          onSettled(result)
        }}
      />
      {children}
    </form>
  )
  const footer = (
    <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(max-content,1fr)]">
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
        ref={submitButton}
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

  return (
    <>
      <SidePanel
        open={open}
        title={title}
        description={description}
        docked={docked}
        dismissible={!pending}
        detents={['full']}
        onClose={requestClose}
        footer={footer}
      >
        {body}
      </SidePanel>
      {discard}
    </>
  )
}
