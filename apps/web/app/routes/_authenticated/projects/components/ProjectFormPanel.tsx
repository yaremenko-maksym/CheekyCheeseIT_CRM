import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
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
import { IS_APPLE } from '@/lib/shortcuts'
import type { ProjectWriter } from '../use-project-writer'
import { DOCK_QUERY, ProjectConfirm } from './ProjectConfirm'
import { UnansweredWrite } from './UnansweredWrite'

/** The fields of the frames: 48 px, in one place for the shared inputs, selects and native ones. */
const FIELDS =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'space-y-5 pb-2 [&_:is(input:not([type=range]),select,[role=combobox])]:h-12 [&_:is(input:not([type=range]),select,textarea,[role=combobox])]:rounded-[10px] [&_:is(input:not([type=range]),select,textarea,[role=combobox])]:text-base max-lg:[&_button]:min-h-11'

/** The docked form takes 480 px at the window's edge, and 24 px stay free before it; a wide window has part of it free already. */
// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
export const DOCK_ROOM = 'min-[90rem]:pr-[max(24px,calc(504px-max(0px,(100vw-1400px)/2)))]'
// Stryker disable next-line StringLiteral: the keys of the other system are never drawn where the tests run
const APPLE_KEYS = '⌘↵'
const SUBMIT_KEYS = IS_APPLE ? APPLE_KEYS : 'Ctrl ↵'

/**
 * The container of the project form: a sheet on a phone, a side panel from 640 and, when `docked`, a
 * panel beside the page from 1440, where the page keeps working. It owns the two questions a form
 * asks: before unsaved text is lost, and nothing when there is none.
 */
export function ProjectFormPanel({
  open,
  title,
  description,
  docked,
  dirty,
  writer,
  busy = false,
  submitLabel,
  submitTrack,
  onSubmit,
  onClose,
  onSettled,
  children,
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  docked?: boolean
  dirty: boolean
  writer: ProjectWriter
  /** Something is looked up before the write goes: the form waits as it does for the write. */
  busy?: boolean
  submitLabel: string
  submitTrack?: string
  onSubmit: () => void
  onClose: () => void
  /** A check found out what became of a write that got no answer. */
  onSettled: (result: 'saved' | 'unchanged') => void
  children: ReactNode
}) {
  const { t } = useLingui()
  const roomToDock = useMediaQuery(DOCK_QUERY)
  const keyboard = useMediaQuery(FINE_POINTER_QUERY)
  const [asking, setAsking] = useState(false)
  const leave = useLeaveGuard(open && dirty)
  const pending = busy || writer.state === 'pending'

  // A panel that is closing is still on the screen for a moment: a press on it means nothing any more.
  const requestClose = () => {
    if (pending || !open) return
    if (dirty) setAsking(true)
    else onClose()
  }
  const submit = () => {
    if (open && !writer.blocked && !busy) onSubmit()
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
      data-testid="project-form"
      onKeyDown={onKeyDown}
      onSubmit={(event) => event.preventDefault()}
    >
      <UnansweredWrite writer={writer} onSettled={onSettled} />
      {children}
    </form>
  )
  const footer = (
    <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
      <Button
        type="button"
        variant="outline"
        className="order-2 h-11 sm:order-1 lg:pointer-fine:h-9"
        aria-disabled={pending || undefined}
        onClick={requestClose}
        data-testid="project-form-cancel"
      >
        {t`Скасувати`}
      </Button>
      <Button
        type="button"
        className="relative order-1 h-11 px-7 aria-disabled:cursor-default aria-disabled:not-aria-busy:opacity-45 sm:order-2 lg:pointer-fine:h-9"
        aria-busy={pending || undefined}
        aria-disabled={writer.blocked || busy || undefined}
        onClick={submit}
        data-testid="project-form-submit"
        data-track={submitTrack}
      >
        {pending ? (
          <Loader2 aria-hidden className="absolute left-2 h-4 w-4 motion-safe:animate-spin" />
        ) : null}
        {submitLabel}
        {keyboard ? (
          <kbd aria-hidden className="ml-2 rounded bg-primary-foreground/10 px-1 text-[11px]">
            {SUBMIT_KEYS}
          </kbd>
        ) : null}
      </Button>
    </div>
  )

  const discard = (
    <ProjectConfirm
      open={asking || leave.status === 'blocked'}
      title={t`Закрити без збереження?`}
      description={t`Введене у формі буде втрачено.`}
      back={t`Повернутися до форми`}
      act={t`Закрити`}
      destructive
      testId="project-form-discard"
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
        // Stryker disable next-line ArrayDeclaration: a sheet without a single height opens at the full one too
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
