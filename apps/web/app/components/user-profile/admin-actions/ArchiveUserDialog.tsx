import { useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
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
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { UserProfileDto } from '@crm/shared'
import { useArchiveUser } from '@/hooks/use-user-profile'
import { useArchiveImpact, isUserArchiveImpact } from '@/hooks/use-archive'
import { UserArchiveImpact } from '@/components/archive/UserArchiveImpact'
import { ArchivePendingTransactionsList } from '@/components/archive/ArchivePendingTransactionsList'

/**
 * task-archive-pending-modal (AC2/AC8). Used to render a bare "type the name
 * to confirm" prompt with NO cascade information at all — the profile page
 * was the one archive entry point that never surfaced what archiving this
 * person would actually do. Now fetches the same `GET /users/:id/archive-
 * impact` the other two archive dialogs use and reuses their exact copy
 * (`UserArchiveImpact`, exported from `components/archive/UserArchiveImpact`)
 * plus the shared pending-transactions warning — one rule, three surfaces,
 * not three copies of it.
 *
 * task-archive-pending-modal (round 2, design fidelity BLOCK): originally
 * built on the bare `DialogContent` (no max-height/overflow-y-auto) — on
 * 320/375 with a real PENDING+cascade payload the dialog grew to ~840px
 * against a 568px viewport, cutting off the title, the close button, AND
 * BOTH footer buttons at once (this was the worse of the two broken
 * dialogs — this one never even had scrollable impact text before this
 * fix). `CrmDialogContent`/`CrmDialogBody`/`CrmDialogFooter` (same pattern
 * `components/users/ArchiveUserConfirmDialog.tsx` already used correctly)
 * fixes it: max-h-[90dvh], scrollable body, header/footer pinned.
 */
export function ArchiveUserDialog({
  user,
  onClose,
}: {
  user: UserProfileDto
  onClose: () => void
}) {
  const { t } = useLingui()
  const mutation = useArchiveUser(user.id, user.role)
  const { data: impact, isPending, isError } = useArchiveImpact('user', user.id)
  const [typed, setTyped] = useState('')
  const matches = typed.trim() === user.displayName.trim()
  // SR-M-2 (security-review PR #718 round D) — same fix as the identical
  // gate in components/users/ArchiveUserConfirmDialog.tsx: require the
  // GOOD state (`impactReady`) instead of enumerating bad ones
  // (`isLoading || isError`), which leaves a paused/offline first-mount
  // query (isLoading=false, isError=false, impact=undefined) showing no
  // warning at all with the button still enabled. `isPending` (true
  // whenever there is no data yet, fetching or paused — not `isLoading`)
  // drives the skeleton; `impactReady` additionally requires the resolved
  // data to actually BE a user-shaped impact before the button unlocks.
  // A failed refresh keeps the older impact in the cache, but shows the error instead of it.
  const impactReady = isUserArchiveImpact(impact) && !isError

  // `isPending` reaches the button with the next render; a second click can come before it.
  const inFlight = useRef(false)
  const submit = () => {
    if (inFlight.current) return
    inFlight.current = true
    mutation.mutate(undefined, {
      onSuccess: onClose,
      onSettled: () => {
        inFlight.current = false
      },
    })
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <CrmDialogContent maxWidth="sm:max-w-lg">
        <CrmDialogHeader>
          <DialogTitle className="text-destructive">
            <Trans>Архівувати користувача</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t`${user.displayName} більше не зможе увійти в CRM. Профіль можна відновити з архіву.`}
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="pb-2">
          <div className="space-y-3 text-sm break-words">
            {isPending ? (
              <div data-testid="archive-impact-loading">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-3/4" />
              </div>
            ) : isError ? (
              // security-review SR-M-1 (fix-round A) — see the same fix in
              // components/users/ArchiveUserConfirmDialog.tsx for the full
              // rationale.
              <p
                className="text-sm text-destructive"
                data-testid="archive-impact-error"
                role="alert"
              >
                <Trans>Не вдалося порахувати наслідки архівації</Trans>
              </p>
            ) : (
              <>
                {isUserArchiveImpact(impact) && (
                  <UserArchiveImpact entityName={user.displayName} impact={impact} />
                )}
                {isUserArchiveImpact(impact) && (
                  <ArchivePendingTransactionsList transactions={impact.pendingTransactions} />
                )}
              </>
            )}
            <p>
              <Trans>Для підтвердження введіть ім’я:</Trans>{' '}
              <strong className="text-foreground">{user.displayName}</strong>
            </p>
            <Input
              data-testid="archive-confirm-name-input"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={user.displayName}
            />
          </div>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button variant="ghost" onClick={onClose}>
            <Trans>Скасувати</Trans>
          </Button>
          {/* `aria-disabled` while the request runs: a disabled button drops focus to <body> */}
          <Button
            data-testid="archive-confirm-submit"
            variant="destructive"
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            disabled={!matches || !impactReady}
            aria-disabled={mutation.isPending || undefined}
            onClick={submit}
          >
            {t`Архівувати`}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
