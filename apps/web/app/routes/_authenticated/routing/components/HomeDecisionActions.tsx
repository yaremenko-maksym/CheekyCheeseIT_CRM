import { useEffect, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Check, Loader2 } from 'lucide-react'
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
import {
  isAlreadyRespondedError,
  isUnansweredError,
  projectDecisionErrorMessage,
  useApproveProjectDraft,
  useRejectProjectDraft,
} from '@/hooks/use-project-approvals'

/** What became of the question: the viewer's own answer, or `closed` when it had been answered before. */
export type ProjectDecision = 'approved' | 'rejected' | 'closed'

interface HomeDecisionActionsProps {
  projectId: string
  /** Used only in the title of the reject form and in the toast. */
  companyName: string
  /**
   * Called after a successful answer, and after a 409 «already decided» (SR-M-4: a 404 is a real
   * error), so the card can drop the question.
   */
  onActed?: (decision: ProjectDecision) => void
  /** The reject form opened or closed: the caller may have to tell why it vanished. */
  onRejectOpenChange?: (open: boolean) => void
  className?: string
}

/**
 * The two answers on the decision card of Home: full-size buttons, «Підтвердити» as the primary on the
 * right. While an answer is on its way both keep label, width and focus and only ignore the press. The
 * lists answer with `ProjectApprovalActions`. The server verifies that the caller is an invited
 * approver, so this adds no capability. The toasts live in the mutation hooks.
 */
export function HomeDecisionActions({
  projectId,
  companyName,
  onActed,
  onRejectOpenChange,
  className,
}: HomeDecisionActionsProps) {
  const { t } = useLingui()
  const approve = useApproveProjectDraft(companyName)
  const reject = useRejectProjectDraft()
  const [rejectOpen, setRejectOpenState] = useState(false)
  const setRejectOpen = (open: boolean) => {
    setRejectOpenState(open)
    onRejectOpenChange?.(open)
  }
  const [reason, setReason] = useState('')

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

  function closeForm() {
    setRejectOpen(false)
    setReason('')
  }

  function handleApprove() {
    if (decidingRef.current) return
    decidingRef.current = true
    approve.mutate(projectId, {
      onSettled: release,
      onSuccess: () => onActed?.('approved'),
      onError: (err) => {
        if (isAlreadyRespondedError(err)) onActed?.('closed')
      },
    })
  }

  function handleRejectSubmit() {
    if (decidingRef.current) return
    decidingRef.current = true
    reject.mutate(
      { projectId, reason: reason.trim() },
      {
        onSettled: release,
        onSuccess: () => {
          closeForm()
          onActed?.('rejected')
        },
        onError: (err) => {
          // The typed reason stays with a form that was refused or got no answer.
          if (!isAlreadyRespondedError(err)) return
          closeForm()
          onActed?.('closed')
        },
      },
    )
  }

  /** An «already decided» 409 is no error, and an answer that never came has its own toast. */
  const inlineError = (m: { isError: boolean; error: unknown }) =>
    m.isError && !isAlreadyRespondedError(m.error) && !isUnansweredError(m.error)
      ? projectDecisionErrorMessage(m.error)
      : null
  const approveError = inlineError(approve)
  const rejectError = inlineError(reject)

  return (
    <>
      <div
        data-testid={`project-approval-actions-${projectId}`}
        // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
        className={cn('flex justify-end gap-3 sm:max-lg:*:flex-1', className)}
      >
        <Button
          type="button"
          variant="secondary"
          className="h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
          onClick={() => {
            if (!decidingRef.current) setRejectOpen(true)
          }}
          aria-disabled={busy || undefined}
          data-testid={`project-approval-reject-${projectId}`}
        >
          {t`Відхилити`}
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
          {t`Підтвердити`}
        </Button>
      </div>
      {approveError && (
        <p
          // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
          className="col-span-full text-right text-[13px] leading-[18px] text-red-400"
        >
          {approveError}
        </p>
      )}

      <Dialog
        open={rejectOpen}
        onOpenChange={(open) => {
          if (!open) closeForm()
        }}
      >
        <CrmDialogContent maxWidth="sm:max-w-md">
          <CrmDialogHeader>
            {/* UX-L-1(r3) (PR #646 fix-round 3): an extreme company name must not push the reason
                field below the fold on 320px. */}
            <DialogTitle className="line-clamp-2">{t`Відхилити проєкт «${companyName}»`}</DialogTitle>
            <DialogDescription className="sr-only">{t`Форма відмови: причина`}</DialogDescription>
          </CrmDialogHeader>
          <CrmDialogBody className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t`Адміністратор побачить причину і зможе запропонувати проєкт знову.`}
            </p>
            <div className="space-y-1.5">
              <Label className="text-xs" htmlFor="project-approval-reject-reason-input">
                {t`Причина відмови *`}
              </Label>
              <Textarea
                id="project-approval-reject-reason-input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t`Наприклад: немає бюджету на Q3`}
                rows={3}
                // SR-L-2 (PR #646 fix-round 1): matches the `.max(500)` of the reject schemas.
                maxLength={500}
                aria-describedby="project-approval-reject-reason-counter"
                data-testid="project-approval-reject-reason"
              />
              {/* COPY-M-4 / UX-M-1 (PR #646): `maxLength` alone is silent. */}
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
            <Button variant="outline" onClick={closeForm}>
              {t`Скасувати`}
            </Button>
            {/* `disabled` is the one guard against an empty reason. */}
            <Button
              variant="destructive"
              onClick={handleRejectSubmit}
              disabled={!reason.trim()}
              aria-disabled={reject.isPending || undefined}
              data-testid="project-approval-reject-submit"
            >
              {t`Відхилити`}
            </Button>
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>
    </>
  )
}
