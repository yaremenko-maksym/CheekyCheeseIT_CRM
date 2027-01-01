import { useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { FormIssuesContext, type FormIssues } from '@/components/users/form-issues'
import { FormAlert } from '@/components/users/user-dialog/FormAlert'
import type { MoneyChange } from '@/components/users/user-dialog/money-changes'
import { useDoublePress } from '@/hooks/use-double-press'
import { PayoutNotCheckedAlert } from '@/components/users/user-dialog/FormFailures'
import {
  MovedError,
  PayoutMovedError,
  PayoutNotCheckedError,
} from '@/components/users/user-dialog/payout-check'
import { LeaveConfirm, MoneyConfirm } from '@/components/users/user-dialog/UserFormConfirms'
import { TOUCH_CONTROLS } from '@/components/users/section'
import { HeldFieldset } from '@/components/users/HeldFieldset'
import { UserFormDialog } from '@/components/users/user-dialog/UserFormDialog'
import { UserFormPanel } from '@/components/users/user-dialog/UserFormPanel'
import {
  isUnknownOutcome,
  NotSentError,
} from '@/components/users/user-dialog/useUserDialogMutations'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import {
  assertOnline,
  getApiErrorMessage,
  hasNoAnswer,
  isUserSavedViewUnavailable,
} from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { dismissUndoOf, feedbackSession, snackbar, UNDO_MOVED, undoToast } from '@/lib/undo-toast'
import { mayStillRun, sendRequest } from '@/lib/user-writes'
import { NEVER_PARKED } from '@/lib/never-parked'

interface SectionUndo {
  /**
   * Is what this save stored still there? Asked right before the undo; `false` or a failure means
   * nothing is sent. `null`: the undo writes over no value.
   */
  still: (() => Promise<boolean>) | null
  send: () => Promise<unknown>
}

/** One save of a section. */
export interface SectionSave {
  /** Two requests to one target never run at once; an older «Скасувати» of it is spent. */
  target: string
  /** Asked before the send and before the undo; `false` or a failure means nothing is sent. */
  mayGo?: (() => Promise<boolean>) | undefined
  /** Asked right before the send; a failure of it means nothing is sent. */
  check?: (() => Promise<void>) | undefined
  send: () => Promise<unknown>
  /** The write that brings the previous value back; none where the API cannot. */
  undo?: SectionUndo | undefined
  /** «Телефон збережено». */
  saved: MessageDescriptor
  /** After «Скасувати»; without it: «Попереднє значення повернуто». */
  undone?: MessageDescriptor
  /** Asked again after the save and after the undo. */
  refresh: QueryKey[]
  /** Money that this save writes over: it asks first. */
  money?: MoneyChange[]
}

type UnknownText = Record<'title' | 'description', MessageDescriptor>
const SAVE_UNKNOWN: UnknownText = {
  title: msg`Невідомо, чи зміни збережено`,
  description: msg`Запит ще може виконуватися. Зачекайте хвилину і збережіть ще раз.`,
}
const UNDO_UNKNOWN: UnknownText = {
  title: msg`Невідомо, чи зміни скасовано`,
  description: msg`Запит ще може виконуватися. Зачекайте хвилину і спробуйте ще раз.`,
}

/** Sends a save and names it, with «Скасувати» where the previous value can come back. */
export function useSectionSave() {
  const qc = useQueryClient()
  const { t, i18n } = useLingui()
  /** The last request may have been carried out, and may still be: a new one must wait. */
  const sayUnknown = ({ title, description }: UnknownText = SAVE_UNKNOWN) =>
    void toast.error(i18n._(title), { description: i18n._(description) })
  const onError = (error: unknown) =>
    void toast.error(getApiErrorMessage(error, t`Не вдалося зберегти зміни`))

  /** `false`: another account is signed in by now, and none of this is theirs. */
  const run = async (
    { target, mayGo, refresh }: SectionSave,
    send: () => Promise<unknown>,
    check?: SectionSave['check'],
  ) => {
    const session = feedbackSession()
    const isMine = () => session === feedbackSession()
    try {
      assertOnline()
      // Stryker disable next-line ArrowFunction: equivalent, `undefined` refuses like `false`
      if (mayGo && !(await mayGo().catch(() => false))) throw new NotSentError(false)
      await check?.()
      if (!isMine()) return false
      dismissUndoOf(target)
      try {
        await sendRequest(target, send)
      } finally {
        // After a lost answer too: it may have been saved.
        if (isMine()) for (const queryKey of refresh) void qc.invalidateQueries({ queryKey })
      }
    } catch (error) {
      if (isMine()) throw error
    }
    return isMine()
  }

  const save = async (one: SectionSave): Promise<void> => {
    try {
      if (!(await run(one, one.send, one.check))) return
    } catch (error) {
      if (!isUserSavedViewUnavailable(error)) throw error
      // Saved, only not shown: the form closes, and nothing says that it failed.
      onError(error)
      return
    }
    const { undo, undone, saved: message, target: subject } = one
    if (!undo) {
      snackbar({ message })
      return
    }
    let sent: boolean
    const undoFailed = async (error: unknown) => {
      if (isUserSavedViewUnavailable(error)) return onError(error)
      if (error instanceof MovedError) {
        for (const queryKey of one.refresh) void qc.invalidateQueries({ queryKey })
        toast.error(i18n._(UNDO_MOVED))
        return
      }
      const session = feedbackSession()
      // Without an answer the value itself tells whether the undo was carried out.
      const stays = !sent || !hasNoAnswer(error) || (await undo.still?.().catch(() => undefined))
      if (session !== feedbackSession()) return
      if (stays) {
        toast.error(i18n._(msg`Не вдалося скасувати, зміни залишилися`), {
          description: getApiErrorMessage(error),
        })
      } else sayUnknown(UNDO_UNKNOWN)
      offerUndo()
    }
    const offerUndo = () =>
      undoToast({
        message,
        subject,
        undo: async () => {
          sent = false
          const send = () => {
            sent = true
            return undo.send()
          }
          const compare = async () => {
            if (undo.still && !(await undo.still())) throw new MovedError()
          }
          if (await run(one, send, compare))
            snackbar({ message: undone ?? msg`Попереднє значення повернуто` })
        },
        onError: undoFailed,
      })
    offerUndo()
  }
  return { save, onError, sayUnknown }
}

/**
 * The panel that edits one section of a profile: leaving asks when something was typed, «Зберегти»
 * sends one request, a failure stays in the form. Mounted while it is open. With `dialog` it is a
 * short form over its record (a team), not a side panel.
 */
export function SectionEditPanel({
  title,
  name = title,
  // Stryker disable next-line StringLiteral: equivalent, read only by a money question, and its caller names him
  person = '',
  dirty,
  issues,
  prepare,
  onClose,
  onPayoutMoved,
  dialog,
  children,
}: {
  title: string
  /** The accessible name of a side panel, if its title says too little. */
  name?: string
  /** Whose money the question is about. */
  person?: string
  dirty: boolean
  /** What blocks the save, by field; shown from the first press on. */
  issues: FormIssues
  /** `null`: nothing changed, the form just closes. */
  prepare: () => SectionSave | null
  onClose: () => void
  /** The payout details are not the ones the form was opened with; nothing was sent. */
  onPayoutMoved?: (now: UserProfileDto) => void
  /** The words of the dialog; its button is `{testId}-submit`. */
  dialog?: {
    description?: ReactNode
    testId: string
    /** In place of «Зберегти»; the texts of a failure then do not speak of a save. */
    save?: ReactNode
    /** In place of «Не вдалося зберегти зміни». */
    failed?: ReactNode
  }
  children: ReactNode
}) {
  const { t } = useLingui()
  const { save, onError } = useSectionSave()
  const [pressed, setPressed] = useState(false)
  const [asked, setAsked] = useState<SectionSave | null>(null)
  const [asksToLeave, setAsksToLeave] = useState(false)
  const questions = useDoublePress()
  /** Presses while the last request may still run: a second one must not race it. */
  const [held, setHeld] = useState(0)
  /** Empty once the form is closed: an answer after that has nothing to close. */
  const body = useRef<HTMLDivElement>(null)

  const mutation = useOneAtATime(
    useMutation({
      ...NEVER_PARKED,
      mutationFn: save,
      onSuccess: () => {
        if (body.current) onClose()
      },
      onError: (error) => {
        if (!body.current) onError(error)
        else if (error instanceof MovedError) {
          mutation.reset()
          setPressed(false)
          // Stryker disable next-line OptionalChaining,ConditionalExpression: equivalent, `onPayoutMoved` is given only by the form whose check throws this one
          if (error instanceof PayoutMovedError) onPayoutMoved?.(error.now)
        }
      },
    }),
  )
  const leaving = useLeaveGuard(dirty && !mutation.isSuccess, true)

  const send = (one: SectionSave) => {
    setAsked(null)
    setHeld(0)
    mutation.mutate(one)
  }
  const press = () => {
    // The rest of a double tap on the way back of a question is not a save.
    if (questions.tooSoon()) return
    setPressed(true)
    if (Object.values(issues).some(Boolean)) {
      requestAnimationFrame(() => focusFirstInvalid(body.current))
      return
    }
    const one = prepare()
    if (!one) onClose()
    else if (mayStillRun(one.target)) setHeld((times) => times + 1)
    else if (one.money && one.money.length > 0) {
      questions.changed()
      setAsked(one)
    } else send(one)
  }
  const requestClose = () => {
    // The rest of a double press is no way out, and one question stands over the form at a time.
    if (asked || questions.tooSoon()) return
    if (dirty) setAsksToLeave(true)
    else onClose()
  }

  const frame = {
    open: true,
    onRequestClose: requestClose,
    title,
    closeLabel: mutation.isIdle ? t`Скасувати` : t`Закрити`,
    status: mutation.isPending ? t`Зберігаємо` : null,
    primary: {
      label: dialog?.save ?? <Trans>Зберегти</Trans>,
      onClick: press,
      testId: dialog ? `${dialog.testId}-submit` : 'section-edit-save',
      pending: mutation.isPending,
    },
  }
  const form = (
    <div ref={body}>
      {held > 0 || (mutation.isError && isUnknownOutcome(mutation.error)) ? (
        <FormAlert
          // Every press says why again.
          key={held}
          tone="unknown"
          testId="section-edit-unknown"
          title={<Trans>Невідомо, чи зміни збережено</Trans>}
        >
          {dialog?.save ? (
            <Trans>Запит ще може виконуватися. Зачекайте хвилину і спробуйте ще раз.</Trans>
          ) : (
            <Trans>Запит ще може виконуватися. Зачекайте хвилину і збережіть ще раз.</Trans>
          )}
        </FormAlert>
      ) : mutation.error instanceof PayoutNotCheckedError ? (
        <PayoutNotCheckedAlert onRetry={press} />
      ) : mutation.isError ? (
        <FormAlert
          testId="section-edit-error"
          title={dialog?.failed ?? <Trans>Не вдалося зберегти зміни</Trans>}
        >
          {getApiErrorMessage(mutation.error, t`Дані залишилися у формі, спробуйте ще раз.`)}
        </FormAlert>
      ) : null}
      <FormIssuesContext value={pressed ? issues : {}}>
        <HeldFieldset
          held={mutation.isPending}
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          className={`space-y-6 ${TOUCH_CONTROLS}`}
        >
          {children}
        </HeldFieldset>
      </FormIssuesContext>
    </div>
  )

  return (
    <>
      {dialog ? (
        <UserFormDialog {...frame} description={dialog.description} testId={dialog.testId}>
          {form}
        </UserFormDialog>
      ) : (
        <UserFormPanel {...frame} docked={false} dirty={dirty} name={name}>
          {form}
        </UserFormPanel>
      )}
      <LeaveConfirm
        open={asksToLeave || leaving.status === 'blocked'}
        // Stryker disable next-line StringLiteral: equivalent, 'edit' is the card's default text; a test reads the text of 'saving'
        reason={mutation.isPending ? (dialog ? 'team' : 'saving') : 'edit'}
        email=""
        onStay={() => {
          leaving.reset?.()
          questions.changed()
          setAsksToLeave(false)
        }}
        onLeave={() => {
          leaving.proceed?.()
          onClose()
        }}
      />
      <MoneyConfirm
        open={asked !== null}
        name={person}
        // Stryker disable next-line ArrayDeclaration: equivalent, not drawn while closed
        changes={asked?.money ?? []}
        onCancel={() => {
          questions.changed()
          setAsked(null)
        }}
        onConfirm={() => asked && send(asked)}
      />
    </>
  )
}
