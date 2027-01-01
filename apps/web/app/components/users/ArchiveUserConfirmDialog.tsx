import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Loader2, RefreshCw } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ArchiveImpact, UserProfileDto } from '@crm/shared'
import { PendingLabel } from '@/components/users/PendingLabel'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import {
  CrmDialogBody,
  CrmDialogContent,
  CrmDialogFooter,
  CrmDialogHeader,
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/axios'
import { toast } from 'sonner'
import {
  getApiErrorCode,
  getApiErrorMessage,
  hasNoAnswer,
  isUserSavedViewUnavailable,
} from '@/lib/axios-utils'
import { feedbackSession, snackbar, undoToast } from '@/lib/undo-toast'
import {
  checkWrite,
  dropWrite,
  patchWrite,
  putWrite,
  readAllUsers,
  useContainerWrite,
} from '@/lib/user-writes'
import { cn, isImeKey } from '@/lib/utils'
import { ArchivePendingTransactionsList } from '@/components/archive/ArchivePendingTransactionsList'
import { UserArchiveImpact, UserArchiveImpactSummary } from '@/components/archive/UserArchiveImpact'
import {
  isPlainUserArchive,
  isUserArchiveImpact,
  refreshAfterUserArchive,
} from '@/hooks/use-archive'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useQuestion } from '@/hooks/use-double-press'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { useGuardedUnarchive } from '@/hooks/use-user-profile'
import { NEVER_PARKED } from '@/lib/never-parked'
import { NotListed } from './UserWriteBanners'
import { FormAlert } from './user-dialog/FormAlert'
import { LeaveConfirm } from './user-dialog/UserFormConfirms'

/** The name is typed at once only when that scrolls away none of the consequences above it. */
const focusInView = (field: HTMLInputElement | null) => {
  const body = field?.closest('[data-testid="archive-body"]')
  // Stryker disable next-line ObjectLiteral,BooleanLiteral: happy-dom scrolls nothing
  if (body && body.scrollHeight <= body.clientHeight) field!.focus({ preventScroll: true })
}

const archiveWriteId = (userId: string) => `archive-${userId}`

type UserImpact = Extract<ArchiveImpact, { type: 'user' }>

type ArchiveDialogProps = {
  /** Whether the viewer may restore this user once archived: the gate of the undo. */
  canRestore: (user: UserProfileDto) => boolean
  onClose: () => void
  /** A banner asks for the closed dialog of this user again. */
  onReopen: (user: UserProfileDto) => void
}

/**
 * The archive confirmation of the Users list and of a profile (spec `users.md` §2.9, N5). Open while
 * `user` is set.
 *
 * Everyone it was opened for stays mounted under his own key, closed. So an undo in the snackbar
 * keeps restoring the person it names when the dialog is closed or already shows someone else, and
 * an archive that is not settled keeps the state its answer and its retry need.
 */
export function ArchiveUserConfirmDialog({
  user,
  ...props
}: ArchiveDialogProps & { user: UserProfileDto | null }) {
  // Stryker disable next-line ArrayDeclaration: equivalent, a stand-in is nobody's closed dialog and draws nothing
  const [people, setPeople] = useState<UserProfileDto[]>([])
  if (user && !people.includes(user)) {
    setPeople([...people.filter(({ id }) => id !== user.id), user])
  }
  return people.map((one) => (
    <ArchiveDialog key={one.id} user={one} open={one === user} {...props} />
  ))
}

/**
 *  - Every open fetches GET /users/:id/archive-impact; nothing can be confirmed before this
 *    open's own answer, a cached impact included (§2.9.3).
 *  - Impact text is `UserArchiveImpact`, shared with the generic dialog. Open
 *    payments are listed apart: they survive the archive and stay payable.
 *  - With an impact the confirm asks for the typed name and the snackbar has no undo. With
 *    nothing attached it is a plain confirm and the snackbar offers «Відновити».
 *  - A confirm archives only what was on screen: the impact is asked once more before the DELETE,
 *    and a changed one sends nothing and has to be confirmed again (SOL-U3B-H-1).
 *  - Under 640 px the same confirm is a bottom sheet, and the impact folds into one line while the
 *    name is typed (`archive-*-375` frames).
 *  - It can close while the DELETE runs, which cancels nothing: the outcome comes to the banners
 *    above the list (§2.9.1), and an unknown one is asked for, never resent (§2.9.2).
 */
function ArchiveDialog({
  user,
  open,
  canRestore,
  onClose,
  onReopen,
}: ArchiveDialogProps & { user: UserProfileDto; open: boolean }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const phone = useDeviceClass() === 'mobile'
  const nameId = useId()
  const [typed, setTyped] = useState('')
  const question = useQuestion(open)
  // Whoever typed the name has read the question.
  const unread = typed === ''
  // The name is being typed: on a phone the impact folds into one line above the keyboard.
  const [typing, setTyping] = useState(false)
  const folded = phone && typing
  // Reset on open, not on close: a closing sheet keeps its height while it slides out.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setTyping(false)
  }
  /** When the last archive of this dialog was made: the undo takes back that one and no later one. */
  const archivedAt = useRef<string>(undefined)
  // No `role`: the undo exists only when no team went along, so its text names the person alone.
  const restore = useGuardedUnarchive(user.id, {
    name: user.displayName,
    archivedAt: () => archivedAt.current,
  })

  const writeId = archiveWriteId(user.id)
  const { write, isOpen } = useContainerWrite(writeId, open)
  const unknown = write?.state === 'unknown'

  const impactQuery = {
    queryKey: ['users-archive-impact', user.id],
    queryFn: () => api.get<ArchiveImpact>(`/users/${user.id}/archive-impact`).then((r) => r.data),
    staleTime: 0,
    // Offline the question fails at once and loads after the reconnect.
    ...NEVER_PARKED,
    refetchOnReconnect: true,
  } as const
  const {
    data: impact,
    isPending,
    isError,
    fetchStatus,
    refetch,
  } = useQuery({ ...impactQuery, enabled: open })
  const userImpact = isUserArchiveImpact(impact) ? impact : null
  const plain = userImpact !== null && isPlainUserArchive(userImpact)

  // Stryker disable next-line StringLiteral: the first element is only a namespace; any constant keeps the per-user key
  const mutationKey = ['user-archive', user.id]
  const mutation = useMutation({
    mutationKey,
    ...NEVER_PARKED,
    mutationFn: async ({ shown, session }: { shown: UserImpact; session: symbol }) => {
      // Its own request, outside the cache: a joined refetch is retried, would answer after a
      // reconnect and send an archive pressed while offline.
      const answer = await impactQuery.queryFn().catch(() => undefined)
      // An older answer still on its way must not replace this one. The wait lets the cancelled
      // refetch put the old data back before the new data is written.
      if (answer) await queryClient.cancelQueries({ queryKey: impactQuery.queryKey })
      if (session !== feedbackSession()) return undefined
      if (!answer) return 'unchecked'
      // The cache keeps the identity of an equal answer, so only a different one is «changed».
      const checked = queryClient.setQueryData(impactQuery.queryKey, answer)
      // shortcut: the milliseconds between this check and the DELETE stay open, close them with an API precondition.
      if (checked !== shown) return 'changed'
      const { data } = await api.delete<Pick<UserProfileDto, 'archivedAt'>>(`/users/${user.id}`)
      archivedAt.current = data.archivedAt?.toString()
      return undefined
    },
    onMutate: () =>
      putWrite({
        id: writeId,
        kind: 'archive',
        state: 'pending',
        userId: user.id,
        name: user.displayName,
        open: isOpen.current,
        holdsValues: false,
        onOpen: () => onReopen(user),
      }),
    onSuccess: (outcome, sent) => {
      if (!outcome) {
        archived(sent)
        return
      }
      // A failed check shows the impact error, a changed one its notice; both stay in the dialog.
      if (isOpen.current) dropWrite(writeId)
      else fail(outcome === 'unchecked' ? sent.shown : undefined)
    },
    // Whatever stopped the archive, the impact is read in full again.
    onSettled: (outcome, error) => {
      if (outcome || error) setTyping(false)
    },
    onError: (error: unknown, sent) => {
      if (sent.session !== feedbackSession()) {
        dismiss()
        return
      }
      if (isUserSavedViewUnavailable(error)) {
        dropWrite(writeId)
        void refreshAfterUserArchive(queryClient)
        toast.error(getApiErrorMessage(error))
        return
      }
      if (hasNoAnswer(error)) {
        patchWrite(writeId, {
          state: 'unknown',
          onCheck: async () => {
            const now = (await readAllUsers(queryClient)).find(({ id }) => id === user.id)
            return () => {
              if (!now) patchWrite(writeId, { notListed: true })
              else if (now.archivedAt) {
                archivedAt.current = now.archivedAt.toString()
                archived(sent)
              } else fail(sent.shown)
            }
          },
        })
        return
      }
      // Someone else was faster: nothing is left to confirm or to repeat.
      if (getApiErrorCode(error) === 'USER_ALREADY_ARCHIVED') {
        dismiss()
        toast.error(getApiErrorMessage(error))
      } else fail(sent.shown)
      // A refusal may mean that the page shows an older state of the person.
      void refreshAfterUserArchive(queryClient)
    },
  })

  // With the dialog closed too: only this page tells how the archive ended (§2.9.5).
  const leaving = useLeaveGuard(mutation.isPending)
  const leaveConfirm = (
    <LeaveConfirm
      open={leaving.status === 'blocked'}
      reason="archiving"
      email={user.email}
      // Stryker disable next-line OptionalChaining: the question is open only while blocked, when `reset` exists
      onStay={() => leaving.reset?.()}
      // Stryker disable next-line OptionalChaining: the question is open only while blocked, when `proceed` exists
      onLeave={() => leaving.proceed?.()}
    />
  )

  /** Without an impact the banner may send it again; the write asks for the impact first anyway. */
  const fail = (shown: UserImpact | undefined) => {
    patchWrite(writeId, {
      state: 'failed',
      onRetry:
        shown && isPlainUserArchive(shown)
          ? () =>
              mutation.mutate(
                { shown, session: feedbackSession() },
                // Something is attached to the user by now: that needs the typed confirm.
                { onSuccess: (outcome) => outcome === 'changed' && onReopen(user) },
              )
          : undefined,
    })
    // A retry is never blind: the next press waits for a fresh impact (§2.9.3).
    if (isOpen.current) void refetch()
  }

  const archived = ({ shown, session }: { shown: UserImpact; session: symbol }) => {
    dismiss()
    void refreshAfterUserArchive(queryClient)
    // The lists above are refreshed for whoever is signed in; the name and the undo are not theirs.
    if (session !== feedbackSession()) return
    const name = user.displayName
    const message = msg`Архівовано: ${name}`
    if (isPlainUserArchive(shown) && canRestore(user)) {
      undoToast({
        message,
        label: msg`Відновити`,
        subject: user.id,
        // The guard owns the outcome: one request per user, its own success and failure text.
        undo: async () => restore.mutate(),
      })
    } else {
      const withTeam = (shown.role === 'SENIOR' || shown.role === 'DROP') && shown.teamName
      snackbar({ message: withTeam ? msg`${name}: архівовано разом із командою` : message })
    }
  }

  /** The last consequences that were told, also before a failure or a close that keeps the typed name. */
  const [seen, setSeen] = useState<UserImpact | null>(null)
  const [moved, setMoved] = useState(false)
  const forget = () => {
    setTyped('')
    setSeen(null)
    setMoved(false)
    mutation.reset()
  }
  /** Nothing is left to wait for: the dialog starts afresh next time. */
  const dismiss = () => {
    forget()
    dropWrite(writeId)
    if (isOpen.current) onClose()
  }
  // Its banner was hidden: the next open knows nothing of that archive.
  useEffect(() => {
    if (open || write) return
    forget()
  }, [open, write])
  const handleClose = () => {
    if (mutation.isPending || unknown) onClose()
    else dismiss()
  }

  // From the first press on, the shown text stays in place while the impact is asked again.
  const loading = isPending || (fetchStatus !== 'idle' && mutation.isIdle)
  const failed = isError || mutation.data === 'unchecked'
  const ready = userImpact !== null && fetchStatus === 'idle' && !failed
  // Consequences that come late, or in the place of others, are a new question under the same finger.
  const told = open && !loading && !failed ? userImpact : null
  if (told && told !== seen) {
    setSeen(told)
    // The name was typed for others, whatever read these: a check, a failure or a reload.
    if (seen) {
      setTyped('')
      setMoved(true)
    }
  }
  useLayoutEffect(() => {
    if (told) question.shown()
  }, [told, question])
  const confirmed = plain || typed.trim() === user.displayName.trim()
  const blocked = !ready || !confirmed
  const submit = () => {
    // `open`: the closing dialog still takes a press. The cache check: two presses in one tick.
    if (!open || blocked || unknown || queryClient.isMutating({ mutationKey }) > 0) return
    // A press from the keyboard has left the field: the impact stays folded until the answer.
    setTyping(true)
    setMoved(false)
    mutation.mutate({ shown: userImpact, session: feedbackSession() })
  }

  const name = user.displayName
  // How to bring the profile back is said with the consequences below.
  const description = <Trans>{name} більше не зможе увійти в CRM.</Trans>

  const failure = unknown ? (
    <FormAlert
      tone="unknown"
      testId="archive-unknown"
      title={<Trans>Невідомо, чи користувача архівовано</Trans>}
    >
      {write.notListed ? (
        <NotListed />
      ) : write.checkFailed ? (
        <Trans>Перевірка не вдалася. Спробуйте ще раз.</Trans>
      ) : (
        <Trans>
          Відповідь не надійшла. «Перевірити» оновить список і покаже, чи користувача архівовано.
        </Trans>
      )}
    </FormAlert>
  ) : write?.state === 'failed' ? (
    <FormAlert
      key={mutation.submittedAt}
      testId="archive-failed"
      title={<Trans>Не вдалося архівувати користувача. Спробуйте ще раз трохи пізніше.</Trans>}
    >
      {getApiErrorMessage(
        hasNoAnswer(mutation.error) ? null : mutation.error,
        typed ? t`Нічого не змінено. Введене ім’я залишилось.` : t`Нічого не змінено.`,
      )}
    </FormAlert>
  ) : null

  const who = (
    <p>
      <Trans>
        Користувач: <strong>{name}</strong>
      </Trans>
    </p>
  )
  const body = (
    <div
      className={cn(
        'space-y-3 text-sm break-words',
        // One height from the counting to a failure of the plain archive, whose reason has its room
        // here; only the keyboard for the name takes it.
        // Stryker disable next-line all: layout only, the E2E measures the sheet
        phone && (plain || !folded) && 'min-h-60 max-[374px]:min-h-68',
      )}
    >
      {failure}
      {loading ? (
        <>
          {who}
          <div data-testid="archive-impact-loading" className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        </>
      ) : failed ? (
        <div className="flex flex-col items-start gap-3">
          {who}
          <p className="text-sm text-destructive" data-testid="archive-impact-error" role="alert">
            <Trans>Не вдалося порахувати наслідки архівації</Trans>
          </p>
          <Button
            variant="secondary"
            className="pointer-coarse:h-11"
            onClick={() => {
              mutation.reset()
              void refetch()
            }}
          >
            {phone ? <RefreshCw aria-hidden className="h-4 w-4" /> : null}
            <Trans>Повторити</Trans>
          </Button>
        </div>
      ) : plain ? (
        <div className="space-y-2" data-testid="archive-plain-confirm">
          <p>
            <Trans>
              <strong data-testid="archive-confirm-user-name">{name}</strong>: профіль піде в архів.
              Вхід у CRM для цього облікового запису буде закрито.
            </Trans>
          </p>
          <p className="text-muted-foreground">
            <Trans>Профіль можна відновити з архіву.</Trans>
          </p>
        </div>
      ) : userImpact ? (
        <>
          {folded ? (
            <UserArchiveImpactSummary entityName={name} impact={userImpact} />
          ) : (
            <>
              <UserArchiveImpact entityName={name} impact={userImpact} />
              <ArchivePendingTransactionsList transactions={userImpact.pendingTransactions} />
            </>
          )}
          <label htmlFor={nameId} className="block text-sm text-muted-foreground pt-1">
            <Trans>Для підтвердження введіть ім’я:</Trans>{' '}
            <strong className="text-foreground">{name}</strong>
          </label>
          <Input
            id={nameId}
            // On a phone the keyboard would cover the impact: it is read first, then tapped.
            ref={phone ? undefined : focusInView}
            // Stryker disable next-line all: layout only; happy-dom computes no layout
            className={cn('h-11 lg:pointer-fine:h-9', phone && 'scroll-mb-14')}
            data-testid="archive-confirm-name-input"
            value={typed}
            readOnly={mutation.isPending || unknown}
            onFocus={() => setTyping(true)}
            onBlur={() => open && !mutation.isPending && setTyping(false)}
            onChange={(e) => {
              setTyped(e.target.value)
              setTyping(true)
            }}
            placeholder={name}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeKey(e.nativeEvent)) submit()
            }}
          />
        </>
      ) : null}
    </div>
  )
  const status = (
    <>
      {mutation.isPending ? <span className="sr-only">{t`Архівуємо`}</span> : null}
      {moved ? <Trans>Дані змінилися. Перевірте їх і підтвердьте ще раз.</Trans> : null}
    </>
  )
  const submitButton = unknown ? (
    <Button
      data-testid="archive-check"
      className={phone ? 'h-11 w-full' : 'pointer-coarse:h-11'}
      aria-disabled={write.checking || undefined}
      aria-busy={write.checking || undefined}
      onClick={() => void checkWrite(writeId)}
    >
      <PendingLabel pending={write.checking}>
        <Trans>Перевірити</Trans>
      </PendingLabel>
    </Button>
  ) : (
    <Button
      data-testid="archive-confirm-submit"
      variant="destructive"
      aria-disabled={blocked || mutation.isPending || undefined}
      aria-busy={mutation.isPending || undefined}
      className={cn(
        // The red of the theme leaves white text at 3.6:1.
        // Stryker disable next-line StringLiteral: colour only, the label says what the button does
        'bg-red-700 hover:bg-red-700/90',
        phone ? 'h-11 w-full' : 'pointer-coarse:h-11',
        blocked && !mutation.isPending && 'cursor-default opacity-45',
      )}
      // The keyboard and the folded impact stay as they are under the press.
      onMouseDown={(e) => folded && e.preventDefault()}
      onClick={submit}
    >
      {/* The spinner takes the icon's place, so the button keeps its width. */}
      {mutation.isPending ? (
        <Loader2
          aria-hidden
          data-testid="archive-confirm-spinner"
          className="h-4 w-4 animate-spin"
        />
      ) : (
        <Archive aria-hidden className="h-4 w-4" />
      )}
      <Trans>Архівувати</Trans>
    </Button>
  )

  // After a request has been sent there is nothing left to cancel.
  const closeLabel =
    mutation.isPending || mutation.isError ? <Trans>Закрити</Trans> : <Trans>Скасувати</Trans>

  if (phone) {
    return (
      <>
        {/* React hands the presses inside of the sheet to what it was rendered in. */}
        <div className="contents" {...(unread ? question.sheet : undefined)}>
          <BottomSheet
            role="alertdialog"
            open={open}
            onOpenChange={() => question.refused() || handleClose()}
            closeLabel={closeLabel}
            title={<Trans>Архівувати</Trans>}
            description={description}
            footer={submitButton}
          >
            {body}
            {/* Always there, two lines high, and in view over a scrolled impact. */}
            <div
              role="status"
              className={cn(
                // Stryker disable next-line StringLiteral: layout only, the E2E measures the sheet
                'sticky -bottom-4 mt-1 -mb-4 min-h-12 pb-2 text-sm text-amber-300',
                moved ? 'bg-card' : 'pointer-events-none',
              )}
            >
              {status}
            </div>
          </BottomSheet>
        </div>
        {leaveConfirm}
      </>
    )
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
        <CrmDialogContent
          role="alertdialog"
          maxWidth="sm:max-w-[520px]"
          data-testid="archive-confirm-dialog"
          // Its lower edge stays where the loading box has it, 31rem high and centred: longer
          // consequences make the box grow upwards, so no button moves under the pointer.
          className="[--half:min(15.5rem,45dvh,calc(var(--modal-height)/2_-_0.5rem))] max-h-[calc(var(--modal-center-y)_+_var(--half)_-_1rem)] translate-y-[calc(var(--half)_-_100%)]"
          {...(unread ? question.guard : undefined)}
        >
          <CrmDialogHeader>
            <DialogTitle>
              <Trans>Архівувати користувача</Trans>
            </DialogTitle>
            <DialogDescription className="sr-only">{description}</DialogDescription>
          </CrmDialogHeader>
          {/* Room for most consequences, kept through a failure too: the retry fills it again. A
            short window takes it from the body, never from the buttons. */}
          <CrmDialogBody
            data-testid="archive-body"
            className="min-h-[min(18rem,calc(90dvh-13rem))] flex-initial pb-2"
          >
            {body}
          </CrmDialogBody>
          {/* Always there, two lines on a phone and one above it, so the notice moves nothing. */}
          <div role="status" className="min-h-10 shrink-0 px-6 text-sm text-amber-300 sm:min-h-5">
            {status}
          </div>
          {/* Two equal halves from a tablet up (owner 2026-12-06); stacked on a phone. */}
          <CrmDialogFooter className="border-t-0 pb-6 sm:grid sm:grid-cols-2">
            <Button variant="secondary" className="pointer-coarse:h-11" onClick={handleClose}>
              {closeLabel}
            </Button>
            {submitButton}
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>
      {leaveConfirm}
    </>
  )
}
