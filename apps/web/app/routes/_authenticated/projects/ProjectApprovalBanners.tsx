import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { ProjectDetailDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { seniorShareErrorMessage } from '@/hooks/use-user-profile'
import {
  resolveProjectApprovalCaption,
  type ProjectApprovalCaptionInput,
} from '@/components/projects/project-approval-caption'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

/**
 * task-pending-share (position 5, design spec §4.3/§8.3). Shown ONLY to the
 * person the pending proposal is actually waiting on (the affected SENIOR —
 * `pendingSeniorShare.approverId === viewerId`). Everyone else who can see
 * the share (ADMIN/the senior's own view) already gets the
 * informational badge from `ProjectShareInfo` above; this banner is the
 * ACTIONABLE surface, deliberately separate from that read-only indicator.
 */
/*
 * Exported for `__tests__/PendingShareApprovalBanner.copy.test.tsx` — the same
 * test-only export `InfoRow` and `ProjectEditFields` in this file already
 * carry, and for the same reason: the alternative is mounting a 2000-line
 * route to read a dialog title. No behaviour change.
 */
export function PendingShareApprovalBanner({
  projectId,
  currentPercent,
  pending,
}: {
  projectId: string
  /** task-648-fix-round-1 (COPY-M-6): the share in force, shown alongside the
   * proposed value. From `seniorShareInForce`, like `ProjectShareInfo`, so the
   * number here always agrees with the badge on the same page. */
  currentPercent: number
  pending: NonNullable<ProjectDetailDto['pendingSeniorShare']>
}) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const titleId = useId()
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['projects', projectId] })
    void qc.invalidateQueries({ queryKey: ['projects'] })
  }

  const approveMutation = useMutation({
    mutationFn: () =>
      api.post<ProjectDetailDto>(`/projects/${projectId}/senior-share/approve`).then((r) => r.data),
    onSuccess: (data) => {
      // task-648-fix-round-1 (COPY-M-3): names the ACTUAL confirmed value —
      // see the identical comment on useApproveSeniorShareChange (base-share
      // twin of this mutation) for the full reasoning.
      // `null` = the team overrides failed to load: the approval succeeded, the number is unknown.
      toast.success(
        typeof data.effectiveSeniorSharePercent === 'number'
          ? t`Частка в проєкті тепер ${data.effectiveSeniorSharePercent}%`
          : t`Пропозицію щодо частки підтверджено`,
      )
      invalidate()
    },
    onError: (err: unknown) => {
      // task-648-fix-round-1 (COPY-H-4, QA-MED-5): friendly 404/409 mapping
      // (not the raw backend "Подтверждение не найдено или уже закрыто" —
      // see seniorShareErrorMessage's own doc), AND refetch on failure so a
      // stale banner from a resolved-elsewhere proposal doesn't stay
      // clickable showing a number that no longer means anything.
      // task-648-fix-round-3 (COPY-L-9): a NAMED fallback, like the three
      // call sites on the profile half already had. Without it an error
      // carrying neither `.response` nor a string `.message` fell through to
      // the generic house text, and the reader could not tell which of the
      // two buttons on this banner had failed.
      toast.error(seniorShareErrorMessage(err, t`Не вдалося підтвердити`))
      invalidate()
    },
  })

  const rejectMutation = useMutation({
    mutationFn: () =>
      // Stryker disable next-line ArrowFunction: unwrapping the body here is
      // unobservable by construction — unlike its approve twin above, this
      // mutation's `onSuccess` takes no argument (the refusal has no value to
      // report; the toast names the OLD percent, which the component already
      // holds). `.then((r) => r.data)` is written for symmetry with the
      // approve mutation, not because anything reads the result, so no
      // assertion at this seam can distinguish it from `() => undefined`.
      // The route and the body ARE asserted — see
      // `PendingShareApprovalBanner.copy.test.tsx`, «POSTs the reason to the
      // reject route».
      api.post(`/projects/${projectId}/senior-share/reject`, { reason }).then((r) => r.data),
    onSuccess: () => {
      // task-648-fix-round-4 (COPY-M-18). Round 1 (COPY-M-2) called this
      // «доля» because «подтверждение» was then the canonical name and
      // «предложение» was a third one. Round 3 settled the canon the other
      // way and carried it to five surfaces; this line kept round 1's word,
      // so the same object was «предложение» on the button and «доля» in the
      // answer. It is also the more accurate of the two: the доля did not
      // move — the next clause of this very sentence says so.
      toast.success(
        t`Пропозицію відхилено. Лишається попередня частка, адміністратор побачить причину.`,
      )
      setRejectOpen(false)
      setReason('')
      invalidate()
    },
    onError: (err: unknown) => {
      // task-648-fix-round-3 (COPY-L-9): reject twin of the fallback above.
      toast.error(seniorShareErrorMessage(err, t`Не вдалося відхилити`))
      invalidate()
    },
  })

  return (
    <section
      aria-labelledby={titleId}
      className="rounded-xl border border-primary/40 bg-primary/10 px-4 py-3"
      data-testid="pending-share-approval-banner"
    >
      <h2 id={titleId} className="text-[17px] font-semibold leading-6">
        {pending.percent === null ? (
          <Trans>Адміністратор пропонує зняти частку цього проєкту</Trans>
        ) : (
          <Trans>Адміністратор пропонує нову частку</Trans>
        )}
      </h2>
      <table className="mt-1 w-full table-fixed text-left text-[15px] leading-5 tabular-nums">
        <thead>
          <tr className="text-[13px] text-muted-foreground">
            <td className="w-1/2 py-1" />
            <th scope="col" className="py-1 font-normal">
              <Trans>Було</Trans>
            </th>
            <th scope="col" className="py-1 font-normal">
              <Trans>Стане</Trans>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className="py-1 font-normal wrap-anywhere">
              <Trans>Частка сеньйора</Trans>
            </th>
            <td data-testid="pending-share-was" className="py-1">
              {currentPercent}%
            </td>
            <td data-testid="pending-share-becomes" className="py-1 font-semibold">
              {pending.percent ?? pending.effectivePercentAfterApproval}%
            </td>
          </tr>
        </tbody>
      </table>
      <p className="py-2 text-[13px] leading-[18px] text-muted-foreground">
        <Trans>Діє попередня частка, поки ви не підтвердите нову.</Trans>
      </p>
      <div className="flex gap-2 pb-1 lg:max-w-90">
        <Button
          type="button"
          className="h-11 flex-1 lg:pointer-fine:h-9"
          onClick={() => approveMutation.mutate()}
          disabled={approveMutation.isPending}
          aria-busy={approveMutation.isPending || undefined}
          data-testid="pending-share-approve-button"
        >
          <Trans>Підтвердити</Trans>
        </Button>
        <Button
          type="button"
          variant="secondary"
          className="h-11 flex-1 lg:pointer-fine:h-9"
          onClick={() => setRejectOpen(true)}
          disabled={approveMutation.isPending}
          data-testid="pending-share-reject-button"
        >
          <Trans>Відхилити</Trans>
        </Button>
      </div>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <CrmDialogContent>
          <CrmDialogHeader>
            {/* task-648-fix-round-4 (COPY-M-18): same rename as the profile
                twin in OverviewTab.tsx — one object, one name, on both
                halves. */}
            <DialogTitle>
              <Trans>Відхилити пропозицію</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>Причина обов’язкова і буде видна адміністратору.</Trans>
            </DialogDescription>
          </CrmDialogHeader>
          <CrmDialogBody>
            {/* task-648-fix-round-1 (COPY-M-8): same fix as
                OverviewTab.tsx's identical dialog — mirrors
                ProjectApprovalActions.tsx (#646). */}
            <Label htmlFor="pending-share-reject-reason" className="text-xs">
              <Trans>Причина відмови *</Trans>
            </Label>
            <Textarea
              id="pending-share-reject-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              // Stryker disable next-line StringLiteral: placeholder text only, no test reads the textarea's placeholder attribute — genuinely unobservable by the unit suite.
              placeholder={t`Наприклад: домовилися про 30%`}
              maxLength={500}
              rows={3}
              data-testid="pending-share-reject-reason"
            />
            <p className="text-xs text-muted-foreground text-right tabular-nums">
              {reason.length}/500
            </p>
          </CrmDialogBody>
          <CrmDialogFooter>
            <Button variant="outline" className="h-11 sm:h-9" onClick={() => setRejectOpen(false)}>
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              variant="destructive"
              className="h-11 sm:h-9"
              onClick={() => rejectMutation.mutate()}
              disabled={!reason.trim() || rejectMutation.isPending}
              aria-busy={rejectMutation.isPending || undefined}
              data-testid="pending-share-reject-confirm"
            >
              <Trans>Відхилити</Trans>
            </Button>
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>
    </section>
  )
}

/**
 * task-projects-followups-web (backlog 201). The header badge
 * (`ProjectStatusBadge`) alone said only the bare status word — "Отклонён"
 * with no reason, "Ждёт решения" with no hint who it is still waiting on —
 * while the row list (`ProjectRow.tsx`) has always shown both right next to
 * the badge. This renders the same fact, in the same words: the caption
 * TEXT comes from `resolveProjectApprovalCaption` (shared with
 * `ProjectRow.tsx` — see that helper's own doc), only the layout differs
 * (no column-width budget to defend here, unlike the row's ~86px track).
 *
 * `null` (renders nothing) on `ACTIVE`, and on a `REJECTED` project whose
 * `rejectionReason` this viewer's DTO does not carry — masked to `null`
 * server-side for every non-ADMIN viewer (SR-M-5), same as the row.
 *
 * Exported for a standalone render test — same reason `InfoRow` /
 * `ProjectEditFields` / `PendingShareApprovalBanner` already are (see that
 * banner's own doc): mounting the whole 2000+-line route to read one <p>
 * would be the alternative.
 */
export function ProjectHeaderApprovalNote({
  project,
  viewerId,
}: {
  project: ProjectApprovalCaptionInput & { archivedAt?: string | null }
  viewerId?: string | null | undefined
}) {
  // SR-L-1 (fix-round 2): archival is a separate axis from `status` (see
  // `resolveProjectApprovalCaption`'s own doc) — `ProjectRow.tsx` branches on
  // `archivedAt` BEFORE ever reaching the caption helper (its `isArchived`
  // priority), so a REJECTED-then-archived project shows only the "В архиве"
  // badge there, never the rejection reason. This caller reads the exact
  // same DTO shape and must not show a caption the row never would.
  if (project.archivedAt) return null

  const caption = resolveProjectApprovalCaption(project, viewerId)
  if (!caption) return null

  if (project.status === 'REJECTED') {
    return (
      <p
        className="text-[13px] leading-[18px] text-muted-foreground wrap-anywhere"
        data-testid="project-header-rejection-reason"
      >
        {caption}
      </p>
    )
  }

  return (
    <p
      className="text-[13px] leading-[18px] text-muted-foreground wrap-anywhere"
      data-testid="project-header-approval-caption"
    >
      {caption}
    </p>
  )
}
