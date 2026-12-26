import { useEffect, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Check, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { cn } from '@/lib/utils'
import { getAxiosStatus, getUserFacingErrorMessage } from '@/lib/axios-utils'
import {
  isAlreadyRespondedError,
  isUnansweredError,
  OfflineDecisionError,
  useApproveProjectDraft,
  useRejectProjectDraft,
} from '@/hooks/use-project-approvals'

/** What became of the question: the viewer's own answer, or `closed` when it had been answered before. */
export type ProjectDecision = 'approved' | 'rejected' | 'closed'

export interface ProjectApprovalActionsProps {
  projectId: string
  /** Used only in the reject dialog's title/copy. */
  companyName: string
  /**
   * Called after a successful approve/reject, AND after a 409 (already
   * responded — see `isAlreadyRespondedError`'s doc; SR-M-4 narrowed this
   * from 409/404 to 409 only — a 404 is now a real, toasted error). Callers
   * use this to drop the item from a local list
   * (`PendingProjectApprovalsPanel`) or to rely on the shared query
   * invalidation alone (`ProjectRow`, which re-renders from the invalidated
   * list anyway).
   */
  onActed?: (decision: ProjectDecision) => void
  /** The reject form opened or closed: the caller may have to tell why it vanished. */
  onRejectOpenChange?: (open: boolean) => void
  className?: string
  /**
   * COPY-M-14 (PR #646 fix-round 6, MED — copy review). The visible label
   * span used to hide unconditionally at `lg:` (1024-1279px) — correct for
   * `ProjectRow`'s status column (a genuinely narrow ~86px track), but this
   * component ALSO mounts on `PendingProjectApprovalsPanel` (DROP's ONLY
   * reachable surface — see that component's own doc), a dashboard widget
   * with plenty of room at every width. Sharing the unconditional class made
   * the widget lose its labels at `lg:` too, for no layout reason at all.
   * `compact` opts a mount point IN to the icon-only fallback — `ProjectRow`
   * is the only caller that passes it; the widget never does, so its labels
   * stay visible at every width, `lg:` included.
   */
  compact?: boolean
  /**
   * The decision card of Home: full-size buttons, «Підтвердити» as the primary on the right. While an
   * answer is on its way both keep label, width and focus and only ignore the press.
   */
  wide?: boolean
}

/**
 * task-project-status-filter-ui, §Что сделать item 3: "действие
 * подтверждения — в самой записи согласования, а не только на карточке
 * проекта". One component, two mount points:
 *   - `ProjectRow`'s status column (§7 design spec) — for ADMIN/SENIOR, who
 *     can reach /projects at all.
 *   - `PendingProjectApprovalsPanel` on DropDashboard/SeniorDashboard — the
 *     ONLY reachable surface for DROP, who has no route access to
 *     /projects (`useRoleGuard` on that route excludes DROP; see the
 *     task's «Допущения» for why a personal dashboard widget, not a new
 *     route/section).
 *
 * Both mutations already exist server-side (PR #630) with no `@Roles`
 * restriction — the server verifies the caller is actually an invited
 * approver and 404s otherwise, so this component adds no new capability,
 * only a second place to reach an already-safe action.
 */
/**
 * COPY-H-1 (PR #646 fix-round 2). The backend's own 404 message
 * ("Согласование не найдено или уже погашено" — `ApprovalsService.
 * loadLiveRowForUpdate`) reaches the user verbatim via
 * `getUserFacingErrorMessage`'s priority-1 backend-message passthrough —
 * three defects at once: "Согласование" is a name for the same concept the
 * rest of this UI calls "подтверждение" (tab, badge, button all agree; the
 * backend disagrees); "погашено" is the Расчёт/settle term this project's
 * glossary (`CONTEXT.md`) lists under `_Избегать_` for anything that is not
 * an actual payout — this is neither; and it names no next step. Mapped to
 * an own, actionable string here instead — the backend message stays
 * accurate for logs/support, this is what the USER sees.
 *
 * task-i18n-stage3c-pr3: resolved through the shared `@lingui/core` `i18n`
 * singleton (not a hook) — same non-component pattern as
 * `project-approval-caption.ts` — since this function is called from
 * mutation `onError` callbacks, not from render.
 */
const UNANSWERED: MessageDescriptor = msg`Не знаємо, чи збережено ваше рішення. Перевіряємо.`

const NOTHING_SENT: MessageDescriptor = msg`Немає з’єднання. Нічого не надіслано.`

const CONFIRMATION_UNAVAILABLE: MessageDescriptor = msg`Підтвердження недоступне: воно застаріло або адресоване не вам. Оновіть сторінку.`

function friendlyErrorMessage(err: unknown): string {
  if (err instanceof OfflineDecisionError) return i18n._(NOTHING_SENT)
  if (getAxiosStatus(err) === 404) {
    return i18n._(CONFIRMATION_UNAVAILABLE)
  }
  return getUserFacingErrorMessage(err)
}

export function ProjectApprovalActions({
  projectId,
  companyName,
  onActed,
  onRejectOpenChange,
  className,
  compact,
  wide,
}: ProjectApprovalActionsProps) {
  const { t } = useLingui()
  const approve = useApproveProjectDraft()
  const reject = useRejectProjectDraft()
  const [rejectOpen, setRejectOpenState] = useState(false)
  const setRejectOpen = (open: boolean) => {
    setRejectOpenState(open)
    onRejectOpenChange?.(open)
  }
  const [reason, setReason] = useState('')
  // COPY-M-14: single source for BOTH the accessible name (aria-label) and
  // the native hover/inspection tooltip (title) — the whole point of the
  // finding was these two silently disagreeing once the visible text hides
  // at `lg:` (compact) with no other way to reach the word.
  const approveLabel = approve.isPending && !wide ? t`Підтвердження…` : t`Підтвердити`
  const rejectLabel = t`Відхилити`
  // COPY-M-14: only the `compact` mount point (ProjectRow) hides the visible
  // label at `lg:` — the default (PendingProjectApprovalsPanel) never does.
  const labelClassName = compact ? 'lg:hidden xl:inline' : undefined

  function stop(e: React.MouseEvent) {
    // ProjectRow is a stretched-link row (Link's `::before` covers the
    // whole row, z-[1]) — these buttons sit at z-[2] so the click already
    // resolves to THEM, not the row navigation; stopPropagation/
    // preventDefault is the same "страховка" the senior/junior name links
    // in ProjectRow already carry for the same reason.
    e.stopPropagation()
    e.preventDefault()
  }

  /** Neither saved nor refused as far as we know: the list fetched again shows which. */
  function reportError(err: unknown) {
    if (isUnansweredError(err)) toast.warning(i18n._(UNANSWERED))
    else toast.error(friendlyErrorMessage(err))
  }

  const busy = approve.isPending || reject.isPending
  // One decision at a time, held from the press to the render that shows its answer: a press before
  // either render still meets the old button.
  const decidingRef = useRef<boolean>(undefined)
  const [answer, setAnswer] = useState<object>()
  useEffect(() => {
    decidingRef.current = false
  }, [answer])
  // A new object each time: every answer is followed by a render.
  const release = () => setAnswer({})

  function handleApprove(e: React.MouseEvent) {
    stop(e)
    if (decidingRef.current) return
    decidingRef.current = true
    approve.mutate(projectId, {
      onSettled: release,
      // COPY-H-2 (PR #646 fix-round 2). Silence used to be the ENTIRE
      // feedback for a successful confirm — a viewer who just clicked had
      // no way to tell "it worked" from "nothing happened yet" without
      // watching the row/item disappear, which is not always immediate
      // (query invalidation) and easy to miss on a widget on a dashboard
      // full of other cards. `project.status` on the mutation response
      // tells us which of the two real outcomes happened: everyone has now
      // confirmed (ACTIVE), or the project is still waiting on the OTHER
      // invited approver (still DRAFT) — two different facts, two
      // different sentences, not one generic "done".
      onSuccess: (project) => {
        // COPY-M-8 (PR #646 fix-round 3): this used to say "Ждём решения
        // второй стороны" while ProjectRow's own caption for the exact same
        // fact says "Ждём дропа"/"Ждём синьора" — two names, one second
        // apart, for one thing. "Сторона" is also already the CRM's word
        // for an invoice's two signing parties (CONTEXT.md, «Инвойс»),
        // giving it a third, unrelated meaning here would have been a new
        // synonym the glossary explicitly warns against. The mutation
        // response already carries which one is still pending — same
        // fields ProjectRow reads for its own caption — so this can name
        // the actual missing side instead of a generic placeholder.
        toast.success(
          project.status === 'ACTIVE'
            ? t`Проєкт «${companyName}» підтверджено`
            : project.dropApprovalPending
              ? t`Ви підтвердили. Чекаємо дропа`
              : t`Ви підтвердили. Чекаємо сеньйора`,
        )
        onActed?.('approved')
      },
      onError: (err) => {
        // SR-M-4: "already responded" stays a silent self-correction;
        // anything else — including a 404, which can mean the caller was
        // never actually an invited approver — is a REAL error and must be
        // visible, not just a vanished element with no explanation.
        if (isAlreadyRespondedError(err)) {
          onActed?.('closed')
        } else {
          reportError(err)
        }
      },
    })
  }

  function handleRejectSubmit() {
    if (decidingRef.current) return
    decidingRef.current = true
    // No internal empty-reason guard here — the submit button's own
    // `disabled={reject.isPending || !reason.trim()}` (below) is the ONE
    // enforcement point, same precedent as ValidateDialog's reject button.
    // A disabled `<button>` never dispatches a click in a real browser (or
    // in `@testing-library/user-event`, which models that), so a second
    // guard here would be dead code no interaction could ever reach.
    reject.mutate(
      { projectId, reason: reason.trim() },
      {
        onSettled: release,
        onSuccess: () => {
          setRejectOpen(false)
          setReason('')
          // COPY-H-2: same "success used to be silent" fix as approve — a
          // reject is a real, final, financially-relevant decision and
          // deserves the same one-line confirmation.
          toast.success(t`Проєкт відхилено, адмін побачить причину`)
          onActed?.('rejected')
        },
        onError: (err) => {
          // SR-M-4: same self-correction as handleApprove above —
          // a 404 here stays open with the inline error text (rejectError,
          // below) AND a toast, since the dialog is already visible and the
          // reason the user typed should not just disappear silently.
          if (isAlreadyRespondedError(err)) {
            setRejectOpen(false)
            setReason('')
            onActed?.('closed')
          } else {
            reportError(err)
          }
        },
      },
    )
  }

  // COPY-H-1: `friendlyErrorMessage` here too, not raw `.message` — the
  // axios interceptor's own rewrite (`getUserFacingErrorMessage`) already
  // ran by the time `.error` reaches this component, but that rewrite has
  // no 404-specific case, so it still passes the backend's "Согласование
  // ... погашено" string straight through for THIS one status. An
  // "already responded" 409 is handled above and never shown as an error
  // at all. A 404 (SR-M-4) is a real error: shown BOTH here (inline, next
  // to the control the click was on) and as a toast above.
  const inlineError = (m: { isError: boolean; error: unknown }) =>
    m.isError && !isAlreadyRespondedError(m.error) && !isUnansweredError(m.error)
      ? friendlyErrorMessage(m.error)
      : null
  const approveError = inlineError(approve)
  const rejectError = inlineError(reject)

  function openReject(e: React.MouseEvent) {
    stop(e)
    if (!decidingRef.current) setRejectOpen(true)
  }

  return (
    <>
      {wide ? (
        <div
          data-testid={`project-approval-actions-${projectId}`}
          // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
          className={cn('flex justify-end gap-3 sm:max-lg:*:flex-1', className)}
        >
          <Button
            type="button"
            variant="secondary"
            className="h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
            onClick={openReject}
            aria-disabled={busy || undefined}
            data-testid={`project-approval-reject-${projectId}`}
          >
            {rejectLabel}
          </Button>
          <Button
            type="button"
            className="h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
            onClick={handleApprove}
            aria-disabled={busy || undefined}
            data-testid={`project-approval-approve-${projectId}`}
          >
            {approve.isPending ? (
              <Loader2
                className="size-4 motion-safe:animate-spin"
                aria-hidden
                data-testid={`project-approval-approve-${projectId}-spinner`}
              />
            ) : (
              <Check className="size-4" aria-hidden />
            )}
            {approveLabel}
          </Button>
        </div>
      ) : (
        <div
          data-testid={`project-approval-actions-${projectId}`}
          // COPY-H-5 follow-up (PR #646 fix-round 4, found live testing the
          // finding's own fix). ProjectRow's status column (`lg:items-end`,
          // ~86px content width at 1024px) sizes each flex child to its OWN
          // intrinsic content, not to the column — same reason the badge
          // needed `max-w-full` in ProjectRow.tsx. This container never had
          // that cap: two `Button`s (`gap-1.5` between them) measure ~110px
          // side by side, ~24px WIDER than the column, and — with no width
          // constraint — `flex-wrap` above never triggers (there is nothing
          // to wrap AGAINST), so the pair renders past the column's left
          // edge, over the rate/amount column's text (measured live: actions
          // box at x=864-974px vs the rate column ending at x=878px, a real
          // ~14px overlap, on the SAME row COPY-H-5 fixed the badge for).
          // `max-w-full` gives `flex-wrap` an actual boundary to wrap
          // against: the two buttons now stack (Подтвердить above Отклонить)
          // whenever they do not both fit, which is every width this file's
          // own E2E test measures (1024-1280) — see its rect-intersection
          // check on `project-approval-actions-${projectId}` for the proof.
          className={cn(
            'relative z-[2] flex max-w-full flex-wrap items-center justify-end gap-1.5',
            className,
          )}
        >
          <Button
            type="button"
            size="sm"
            variant="outline"
            // UX-H-2 (PR #646 fix-round 1): h-11 (44px, responsive-design.md
            // hard-gate) on mobile, back to the tighter h-7 (28px) from sm:
            // (640px+) up — same responsive-height pattern index.tsx's
            // SegmentedToggle mobile instance already uses
            // ([&>button]:min-h-11) for the same 44px requirement.
            //
            // COPY-L-8 = UX-M-2(r5) (PR #646 fix-round 5, MED). `Button` is
            // `inline-flex` + `whitespace-nowrap` (button.tsx base variant) —
            // `text-overflow: ellipsis` has no effect there (the CSS
            // algorithm needs a block container), so the fixed `sm:h-7` box
            // against this exact text ("Подтвердить") at the `lg:` (1024px+)
            // ~86px track cut the last glyph in half against the border, with
            // no ellipsis at all (E2E's own scrollWidth check). Tried
            // wrap+break-word first (matching the badge's own fix a few lines
            // up in ProjectRow.tsx) — measured live, it left a stubborn ~5px
            // residual: "Подтвердить"/"Отклонить" are each ONE unbreakable
            // word, and the CSS flex sizing spec's own "automatic minimum
            // size" step explicitly excludes break points `overflow-wrap`
            // adds from the calculation, so the flex item never actually
            // shrank far enough for the wrap to matter. Icon-only (this fix)
            // sidesteps the mechanism entirely: `aria-label` carries the SAME
            // string the visible label would (no accessible-name change),
            // the label span hides only in the exact band that broke
            // (`lg:hidden xl:inline` — back to icon+label from 1280px, where
            // this was never observed to clip).
            //
            // COPY-M-14 (PR #646 fix-round 6): `compact` (ProjectRow only) is
            // what actually gates the icon-only fallback now — see
            // `labelClassName`'s own doc above.
            className="h-11 min-w-11 gap-1 border-emerald-500/30 px-2 text-[11px] text-emerald-400 hover:bg-emerald-500/10 hover:text-emerald-300 aria-disabled:opacity-50 sm:h-7"
            onClick={handleApprove}
            disabled={approve.isPending}
            aria-disabled={busy || undefined}
            aria-label={approveLabel}
            // COPY-M-14: `title` mirrors `aria-label` exactly — a mouse user
            // hovering the icon-only (compact, `lg:`) button gets the native
            // tooltip; a screen-reader user already had the accessible name.
            title={approveLabel}
            data-testid={`project-approval-approve-${projectId}`}
          >
            {/* COPY-L-10 (PR #646 fix-round 6, optional). At `lg:` (compact,
              icon-only) the ONLY previous in-flight cue was the button's own
              `disabled:opacity-50` — easy to miss. Swaps the static icon for
              a spinner while pending, same pattern as the reveal-password
              icon button (ProjectCredentialsSection.tsx: `reveal.isPending ?
              <Loader2 className="h-4 w-4 animate-spin" /> : <Eye .../>`).
              `data-testid` on the spinner itself (not just class-matching)
              keeps the test a plain `getByTestId` — `testing-library/no-node-
              access` (apps/web/eslint.config.mjs) rejects `.querySelector('svg')`,
              and unlike the visual-state cases that file's own exemption list
              covers (e.g. segmented-toggle's active-pill color), "is this
              icon swapped for the spinner" has a cheap accessible-ish query
              form here — no need to add this file to that list. */}
            {approve.isPending ? (
              <Loader2
                className="h-3 w-3 animate-spin"
                aria-hidden
                data-testid={`project-approval-approve-${projectId}-spinner`}
              />
            ) : (
              <Check className="h-3 w-3" aria-hidden />
            )}
            {/* COPY-L-1 (PR #646 fix-round 2, optional): repo convention is the
              deverbal noun ("Сохранение…", "Создание…", "Публикация…" — 15
              instances) over first-person plural ("Сохраняем…" — 4) —
              matches the majority. */}
            <span className={labelClassName}>{approveLabel}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            // UX-H-2: same responsive-height fix as the Confirm button above.
            // COPY-L-8 = UX-M-2(r5): same icon-only-at-lg fix as the Confirm
            // button above, same reasoning ("Отклонить" is equally one
            // unbreakable word the wrap approach could not close).
            // COPY-M-14 (PR #646 fix-round 6): `compact` gates the icon-only
            // fallback — see `labelClassName`'s own doc above.
            className="h-11 min-w-11 gap-1 border-destructive/30 px-2 text-[11px] text-destructive hover:bg-destructive/10 aria-disabled:opacity-50 sm:h-7"
            onClick={openReject}
            disabled={reject.isPending}
            // One decision at a time: it ignores the press while the approval is on its way.
            aria-disabled={busy || undefined}
            aria-label={rejectLabel}
            // COPY-M-14: title mirrors aria-label, same reasoning as Confirm.
            title={rejectLabel}
            data-testid={`project-approval-reject-${projectId}`}
          >
            {/* COPY-L-10 (PR #646 fix-round 6, optional): same spinner swap as
              Confirm above — this trigger disables while a reject submitted
              from THIS component's own dialog is still in flight. */}
            {reject.isPending ? (
              <Loader2
                className="h-3 w-3 animate-spin"
                aria-hidden
                data-testid={`project-approval-reject-${projectId}-spinner`}
              />
            ) : (
              <X className="h-3 w-3" aria-hidden />
            )}
            <span className={labelClassName}>{rejectLabel}</span>
          </Button>
        </div>
      )}
      {approveError && (
        <p
          className={
            wide
              ? // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                'col-span-full text-right text-[13px] leading-[18px] text-red-400'
              : 'relative z-[2] mt-1 text-right text-[10px] text-destructive'
          }
        >
          {approveError}
        </p>
      )}

      <Dialog
        open={rejectOpen}
        onOpenChange={(open) => {
          if (!open) {
            setRejectOpen(false)
            setReason('')
          }
        }}
      >
        <CrmDialogContent maxWidth="sm:max-w-md">
          <CrmDialogHeader>
            {/* UX-L-1(r3) (PR #646 fix-round 3): an extreme companyName
                (own test fixture ran ~70 chars) wrapped the title 4-5 lines
                deep, pushing the reason field below the fold on 320px.
                `line-clamp-2` caps it — real company names are nowhere near
                this length, this is a defensive cap, not a truncation most
                users will ever see. */}
            <DialogTitle className="line-clamp-2">{t`Відхилити проєкт «${companyName}»`}</DialogTitle>
            {/* COPY-L-5 (PR #646 fix-round 3): "причины отказа от
                подтверждения проекта" was four genitive nouns in a row — a
                screen-reader-only string, so it is read aloud, never seen,
                and this is exactly the register where a genitive chain
                reads worst. Shortened to the same two words the visible
                title already uses. */}
            <DialogDescription className="sr-only">{t`Форма відмови: причина`}</DialogDescription>
          </CrmDialogHeader>
          <CrmDialogBody className="space-y-3">
            {/* COPY-L-3 (PR #646 fix-round 2, optional): this paragraph's
                "админ увидит её" claim used to be broader than the truth
                (every invited approver received the text) — SR-M-5 (same
                fix-round) narrowed rejectionReason to ADMIN-only, which
                makes this sentence accurate as written; no wording change
                needed here, only the `*` on the label below (obligatory
                field marked visually, matching the finance screens'
                convention — "Чек / подтверждение *").
                COPY-L-5 (fix-round 3): the `*` on the label below already
                says "obligatory" — this paragraph used to say it a second
                time ("Причина обязательна —"), then repeat the same fact.
                Trimmed to what the `*` doesn't already cover. */}
            <p className="text-sm text-muted-foreground">
              {t`Адмін побачить причину і зможе запропонувати проєкт знову.`}
            </p>
            <div className="space-y-1.5">
              {/* CR-bm-1 (PR #646 fix-round 4). This `id` sat unused since
                  fix-round 1 — no `htmlFor`/`aria-labelledby` ever pointed at
                  it, so it was a Label in name only (a sighted user reads it
                  by proximity; a screen-reader user tabbing straight into
                  the Textarea below got no programmatic name at all).
                  `htmlFor` on the actual caption for this field closes that:
                  clicking the label now also focuses the Textarea (a second,
                  free correctness signal that "the pairing is real" this
                  attribute wasn't previously providing either). */}
              <Label className="text-xs" htmlFor="project-approval-reject-reason-input">
                {t`Причина відмови *`}
              </Label>
              <Textarea
                id="project-approval-reject-reason-input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t`Наприклад: немає бюджету на Q3`}
                rows={3}
                // SR-L-2 (PR #646 fix-round 1): matches rejectProjectSchema's
                // / rejectApprovalInputSchema's own `.max(500, ...)` — without
                // this, 500+ characters would type fine here and only fail
                // as a 400 after Отклонить, with no hint at the field itself.
                maxLength={500}
                // UX-M-1 (PR #646 fix-round 3): links the counter below to
                // this field so a screen-reader user tabbed INTO the
                // Textarea also gets announced how much room is left,
                // without having to navigate to the counter paragraph
                // separately.
                aria-describedby="project-approval-reject-reason-counter"
                data-testid="project-approval-reject-reason"
              />
              {/* COPY-M-4 / QA-L-2 (PR #646 fix-round 2): maxLength alone is
                  silent — the field simply stops accepting input with no
                  sound or hint, and the schema's own "слишком длинная"
                  message becomes unreachable once this attribute is in
                  place. A visible counter is the only remaining signal.
                  UX-M-1 (fix-round 3): `aria-live="polite"` announces the
                  updated count on ITS OWN, for a screen-reader user who is
                  not focused on this paragraph (e.g. still typing in the
                  Textarea) — `aria-describedby` above covers the
                  focused-on-the-field case, this covers the ambient one;
                  "polite" (not "assertive") queues the announcement after
                  the current one instead of interrupting mid-keystroke. */}
              <p
                id="project-approval-reject-reason-counter"
                aria-live="polite"
                className="text-right text-[10px] text-muted-foreground"
              >
                {reason.length}/500
              </p>
            </div>
            {rejectError && <p className="text-xs text-destructive">{rejectError}</p>}
          </CrmDialogBody>
          <CrmDialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setRejectOpen(false)
                setReason('')
              }}
            >
              {t`Скасувати`}
            </Button>
            <Button
              variant="destructive"
              onClick={handleRejectSubmit}
              disabled={(reject.isPending && !wide) || !reason.trim()}
              aria-disabled={reject.isPending || undefined}
              data-testid="project-approval-reject-submit"
            >
              {reject.isPending && !wide ? t`Відхилення…` : t`Відхилити`}
            </Button>
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>
    </>
  )
}
