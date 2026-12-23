import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Loader2, RefreshCw } from 'lucide-react'
import { useId, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ArchiveImpact, UserProfileDto } from '@crm/shared'
import { toast } from 'sonner'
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
import { getApiErrorMessage } from '@/lib/axios-utils'
import { feedbackSession, snackbar, undoToast } from '@/lib/undo-toast'
import { cn, isImeKey } from '@/lib/utils'
import { ArchivePendingTransactionsList } from '@/components/archive/ArchivePendingTransactionsList'
import { UserArchiveImpact, UserArchiveImpactSummary } from '@/components/archive/UserArchiveImpact'
import { isPlainUserArchive, isUserArchiveImpact } from '@/hooks/use-archive'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useGuardedUnarchive } from '@/hooks/use-user-profile'

type UserImpact = Extract<ArchiveImpact, { type: 'user' }>

type ArchiveDialogProps = {
  /** Whether the viewer may restore this user once archived: the gate of the undo. */
  canRestore: (user: UserProfileDto) => boolean
  onClose: () => void
}

/**
 * The Users list's archive confirmation (spec `users.md` §2.9, N5). Open while `user` is set.
 *
 * The last user stays mounted under his own key after a close. So an undo in the snackbar keeps
 * restoring the person it names when the dialog is closed or already shows someone else.
 */
export function ArchiveUserConfirmDialog({
  user,
  ...props
}: ArchiveDialogProps & { user: UserProfileDto | null }) {
  const [shown, setShown] = useState(user)
  if (user && user !== shown) setShown(user)
  return shown ? (
    <ArchiveDialog key={shown.id} user={shown} open={user !== null} {...props} />
  ) : null
}

/**
 *  - Every open fetches GET /users/:id/archive-impact; nothing can be confirmed before this
 *    open's own answer, a cached impact included (§2.9.3).
 *  - Impact text is `UserArchiveImpact`, shared with the generic and the profile dialogs. Open
 *    payments are listed apart: they survive the archive and stay payable.
 *  - With an impact the confirm asks for the typed name and the snackbar has no undo. With
 *    nothing attached it is a plain confirm and the snackbar offers «Відновити».
 *  - A confirm archives only what was on screen: the impact is asked once more before the DELETE,
 *    and a changed one sends nothing and has to be confirmed again (SOL-U3B-H-1).
 *  - Under 640 px the same confirm is a bottom sheet, and the impact folds into one line while the
 *    name is typed (`archive-*-375` frames).
 *  - The dialog does not close while the DELETE runs (security-review PR #584 round 3).
 */
function ArchiveDialog({
  user,
  open,
  canRestore,
  onClose,
}: ArchiveDialogProps & { user: UserProfileDto; open: boolean }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const phone = useDeviceClass() === 'mobile'
  const nameId = useId()
  const [typed, setTyped] = useState('')
  // The name is being typed: on a phone the impact folds into one line above the keyboard.
  const [typing, setTyping] = useState(false)
  const folded = phone && typing
  // Reset on open, not on close: a closing sheet keeps its height while it slides out.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setTyping(false)
  }
  // No `isSenior`: the undo exists only when no team went along, so its text names the person alone.
  const restore = useGuardedUnarchive(user.id)

  const impactQuery = {
    queryKey: ['users-archive-impact', user.id],
    queryFn: () => api.get<ArchiveImpact>(`/users/${user.id}/archive-impact`).then((r) => r.data),
    staleTime: 0,
    // Offline the question fails at once; it is not parked until the network is back.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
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
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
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
      await api.delete(`/users/${user.id}`)
      return undefined
    },
    onSuccess: (outcome, { shown, session }) => {
      // A failed check shows the impact error, a changed one its notice; both stay in the dialog.
      if (outcome === 'unchecked') return
      if (outcome === 'changed') {
        setTyped('')
        return
      }
      handleClose()
      void queryClient.invalidateQueries({ queryKey: ['users-admin'] })
      // DROP cascades team and projects like SENIOR.
      if (user.role === 'SENIOR' || user.role === 'DROP') {
        void queryClient.invalidateQueries({ queryKey: ['teams'] })
        void queryClient.invalidateQueries({ queryKey: ['projects'] })
      }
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
        snackbar({ message })
      }
    },
    // Whatever stopped the archive, the impact is read in full again.
    onSettled: (outcome, error) => {
      if (outcome || error) setTyping(false)
    },
    onError: (err: unknown, { session }) => {
      if (session !== feedbackSession()) {
        handleClose()
        return
      }
      toast.error(getApiErrorMessage(err, t`Не вдалося архівувати користувача — спробуйте ще раз`))
      // A retry is never blind: the next press waits for a fresh impact (§2.9.3).
      void refetch()
    },
  })

  const handleClose = () => {
    setTyped('')
    mutation.reset()
    onClose()
  }

  // From the first press on, the shown text stays in place while the impact is asked again.
  const loading = isPending || (fetchStatus !== 'idle' && mutation.isIdle)
  const failed = isError || mutation.data === 'unchecked'
  const ready = userImpact !== null && fetchStatus === 'idle' && !failed
  const confirmed = plain || typed.trim() === user.displayName.trim()
  const blocked = !ready || !confirmed
  const submit = () => {
    // `open`: the closing dialog still takes a press. The cache check: two presses in one tick.
    if (!open || blocked || queryClient.isMutating({ mutationKey }) > 0) return
    // A press from the keyboard has left the field: the impact stays folded until the answer.
    setTyping(true)
    mutation.mutate({ shown: userImpact, session: feedbackSession() })
  }

  const name = user.displayName
  const description = (
    <Trans>{name} більше не зможе увійти в CRM. Профіль можна відновити з архіву.</Trans>
  )

  const body = (
    <div className="space-y-3 text-sm">
      {loading ? (
        <div data-testid="archive-impact-loading">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : failed ? (
        <div className="flex flex-col items-start gap-3">
          {phone ? (
            <p>
              <Trans>
                Користувач: <strong>{name}</strong>
              </Trans>
            </p>
          ) : null}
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
              Вхід у CRM для цього акаунта буде закрито.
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
            autoFocus={!phone}
            className={cn(phone && 'h-11 scroll-mb-14')}
            data-testid="archive-confirm-name-input"
            value={typed}
            readOnly={mutation.isPending}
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
      {mutation.data === 'changed' ? (
        <Trans>Дані змінилися. Перевірте їх і підтвердьте ще раз.</Trans>
      ) : null}
    </>
  )
  const submitButton = (
    <Button
      data-testid="archive-confirm-submit"
      variant="destructive"
      aria-disabled={blocked || mutation.isPending || undefined}
      aria-busy={mutation.isPending || undefined}
      className={cn(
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

  if (phone) {
    return (
      <BottomSheet
        open={open}
        onOpenChange={handleClose}
        dismissible={!mutation.isPending}
        closeLabel={<Trans>Скасувати</Trans>}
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
            mutation.data === 'changed' ? 'bg-card' : 'pointer-events-none',
          )}
        >
          {status}
        </div>
      </BottomSheet>
    )
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !mutation.isPending && handleClose()}>
      <CrmDialogContent maxWidth="sm:max-w-[520px]" data-testid="archive-confirm-dialog">
        <CrmDialogHeader>
          <DialogTitle>
            <Trans>Архівувати користувача</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </CrmDialogHeader>
        {/* One height for every state: the impact arrives (or fails) without moving the buttons. A
            short window takes it from the body, never from the buttons. */}
        <CrmDialogBody data-testid="archive-body" className="h-60 min-h-0 flex-initial pb-2">
          {body}
        </CrmDialogBody>
        {/* Always there, two lines on a phone and one above it, so the notice moves nothing. */}
        <div role="status" className="min-h-10 shrink-0 px-6 text-sm text-amber-300 sm:min-h-5">
          {status}
        </div>
        {/* Two equal halves from a tablet up (owner 2026-12-06); stacked on a phone. */}
        <CrmDialogFooter className="border-t-0 pb-6 sm:grid sm:grid-cols-2">
          <Button
            variant="secondary"
            className="pointer-coarse:h-11"
            onClick={handleClose}
            disabled={mutation.isPending}
          >
            <Trans>Скасувати</Trans>
          </Button>
          {submitButton}
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
