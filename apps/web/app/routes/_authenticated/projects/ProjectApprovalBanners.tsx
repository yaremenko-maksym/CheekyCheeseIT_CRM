import { useId, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto } from '@crm/shared'
import { api } from '@/lib/axios'
import {
  assertShownProposal,
  ShareProposalUnreadError,
} from '@/components/pending-share/share-proposal'
import { BlockFailure } from '@/components/projects/BlockFailure'
import { useFocusOnLeave } from '@/hooks/use-focus-on-leave'
import { useMounted } from '@/hooks/use-mounted'
import { useDecisionGuard } from '@/hooks/use-press-guard'
import { seniorShareErrorMessage } from '@/hooks/use-user-profile'
import {
  resolveProjectApprovalCaption,
  type ProjectApprovalCaptionInput,
} from '@/components/projects/project-approval-caption'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { PROJECT_HEADING_ID } from './constants'
import { PendingButton } from './components/PendingButton'
import { ProjectConfirm } from './components/ProjectConfirm'
import { readProject, useProjectWriter } from './use-project-writer'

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
   * number here always agrees with the badge on the same page. `null`: not known. */
  currentPercent: number | null
  pending: NonNullable<ProjectDetailDto['pendingSeniorShare']>
}) {
  const { t } = useLingui()
  const writer = useProjectWriter(projectId)
  const titleId = useId()
  const reasonField = useRef<HTMLTextAreaElement>(null)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState(false)
  const [sending, setSending] = useState<'approve' | 'reject' | null>(null)
  /** Outlives the retry, so its button keeps the place and the focus. */
  const [unread, setUnread] = useState<string | null>(null)

  /** The API takes no id, so the numbers on the screen tell one proposal from another. */
  const isShown = ({ pendingSeniorShare: open }: ProjectDetailDto) =>
    open?.percent === pending.percent &&
    open.effectivePercentAfterApproval === pending.effectivePercentAfterApproval

  /**
   * What became of a decision without an answer. A closed proposal alone proves nothing: it may have
   * been withdrawn or replaced. The approved percent in force proves an approval; a refusal leaves
   * no trace that this page can read.
   */
  const decided = (approved: boolean) => () =>
    readProject(projectId).then((project) => {
      const open = project.pendingSeniorShare
      if (open && open.percent === pending.percent) return false
      return approved && project.seniorSharePercentOverride === pending.percent ? true : 'gone'
    })

  const card = useRef<HTMLElement>(null)
  useFocusOnLeave(card, PROJECT_HEADING_ID)
  const mounted = useMounted()
  const guard = useDecisionGuard()

  const approve = async () => {
    let notRead: string | null = null
    const result = await writer.send(
      async (leaves) => {
        setSending('approve')
        await assertShownProposal(() => readProject(projectId), isShown)
        leaves()
        const { data } = await api.post<ProjectDetailDto>(
          `/projects/${projectId}/senior-share/approve`,
        )
        return data
      },
      decided(true),
      (error) => {
        if (!(error instanceof ShareProposalUnreadError && mounted.current))
          return seniorShareErrorMessage(error, t`Не вдалося підтвердити`)
        // The block under the buttons says it.
        notRead = error.message
        return null
      },
    )
    // The mark belongs to the write that is on its way, not to a press it kept out.
    if (result.kind === 'blocked') return
    setSending(null)
    setUnread(notRead)
    if (result.kind !== 'saved') return
    // `null` = the team overrides failed to load: the approval succeeded, the number is unknown.
    const percent = result.data.effectiveSeniorSharePercent
    writer.saved(
      typeof percent === 'number'
        ? t`Частка в проєкті тепер ${percent}%`
        : t`Пропозицію щодо частки підтверджено`,
    )
  }

  const reject = async () => {
    if (!reason.trim()) {
      setMissing(true)
      reasonField.current!.focus()
      return
    }
    const result = await writer.send(
      () => {
        setSending('reject')
        return api.post(`/projects/${projectId}/senior-share/reject`, { reason })
      },
      decided(false),
      (error) => seniorShareErrorMessage(error, t`Не вдалося відхилити`),
    )
    if (result.kind === 'blocked') return
    setSending(null)
    if (result.kind === 'saved') {
      writer.saved(
        t`Пропозицію відхилено. Лишається попередня частка, адміністратор побачить причину.`,
      )
      setReason('')
    }
    if (result.kind === 'saved' || result.kind === 'unknown') setRejectOpen(false)
  }

  return (
    <section
      ref={card}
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
            <th scope="row" className="py-1 pr-4 font-normal">
              <Trans>Частка сеньйора</Trans>
            </th>
            <td data-testid="pending-share-was" className="py-1">
              {currentPercent === null ? <Trans>Невідомо</Trans> : `${currentPercent}%`}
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
      <div {...guard} className="flex flex-wrap gap-2 pb-1 lg:max-w-90">
        <PendingButton
          className="flex-1"
          onClick={() => void approve()}
          pending={sending === 'approve'}
          blocked={writer.blocked}
          data-testid="pending-share-approve-button"
        >
          <Trans>Підтвердити</Trans>
        </PendingButton>
        <PendingButton
          variant="secondary"
          className="flex-1"
          onClick={() => setRejectOpen(true)}
          blocked={writer.blocked}
          data-testid="pending-share-reject-button"
        >
          <Trans>Відхилити</Trans>
        </PendingButton>
      </div>
      {unread === null ? null : (
        <BlockFailure
          testId="share-approve-unread"
          busy={sending === 'approve'}
          onRetry={() => void approve()}
        >
          <span className="whitespace-pre-line">{unread}</span>
        </BlockFailure>
      )}

      <ProjectConfirm
        open={rejectOpen}
        title={<Trans>Відхилити пропозицію</Trans>}
        description={<Trans>Причина обов’язкова і буде видна адміністратору.</Trans>}
        act={<Trans>Відхилити</Trans>}
        destructive
        pending={sending === 'reject'}
        disabled={writer.blocked}
        focus={reasonField}
        testId="pending-share-reject-dialog"
        actTestId="pending-share-reject-confirm"
        onBack={() => {
          setRejectOpen(false)
          setMissing(false)
        }}
        onAct={() => void reject()}
      >
        <div className="space-y-1.5 px-0.5 pb-0.5">
          <Label htmlFor="pending-share-reject-reason">
            <Trans>Причина відмови, обов’язково</Trans>
          </Label>
          <Textarea
            ref={reasonField}
            id="pending-share-reject-reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value)
              setMissing(false)
            }}
            aria-invalid={missing || undefined}
            aria-describedby={missing ? 'pending-share-reject-error' : undefined}
            // Stryker disable next-line StringLiteral: placeholder text only, no test reads it
            placeholder={t`Наприклад, домовилися про 30%`}
            maxLength={500}
            rows={3}
            className="text-base"
            data-testid="pending-share-reject-reason"
          />
          {missing ? (
            <p
              id="pending-share-reject-error"
              role="alert"
              className="text-[13px] leading-[18px] text-destructive"
            >
              <Trans>Вкажіть причину відмови.</Trans>
            </p>
          ) : null}
          <p className="text-right text-[13px] tabular-nums text-muted-foreground">
            {reason.length}/500
          </p>
        </div>
      </ProjectConfirm>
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
