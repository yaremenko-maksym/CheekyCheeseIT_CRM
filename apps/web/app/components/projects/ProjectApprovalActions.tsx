import { useLingui } from '@lingui/react/macro'
import { DecisionActions, type RejectState } from '@/components/pending/DecisionActions'
import { useOneDecision } from '@/hooks/use-one-decision'
import {
  isAlreadyRespondedError,
  isUnansweredError,
  projectDecisionErrorMessage,
  useApproveProjectDraft,
  useRejectProjectDraft,
} from '@/hooks/use-project-approvals'

export interface ProjectApprovalActionsProps {
  projectId: string
  /** Used only in the title of the reject form and in the toast. */
  companyName: string
  /**
   * Called after a successful answer, and after a 409 «already decided» (SR-M-4: a 404 is a real
   * error). The caller drops the item from its list, or moves the focus off buttons that will go.
   */
  onActed?: () => void
  onRejectStateChange?: (state: RejectState) => void
  /** See `DecisionActions`. */
  labelOnly?: boolean
  className?: string
}

/**
 * The answer to a draft project: in the project list for ADMIN and SENIOR, on `/pending` and on the
 * dashboards for everyone who was invited. A DROP cannot open /projects and answers only there. The
 * server verifies that the caller is an invited approver, so this adds no capability. The toasts live
 * in the mutation hooks.
 */
export function ProjectApprovalActions({
  projectId,
  companyName,
  onActed,
  onRejectStateChange,
  labelOnly,
  className,
}: ProjectApprovalActionsProps) {
  const { t } = useLingui()
  const approve = useApproveProjectDraft(companyName)
  const reject = useRejectProjectDraft()
  const { isHeld, hold, release } = useOneDecision()

  /** An «already decided» 409 is no error, and an answer that never came has its own toast. */
  const errorOf = (m: { isError: boolean; error: unknown }) =>
    m.isError && !isAlreadyRespondedError(m.error) && !isUnansweredError(m.error)
      ? projectDecisionErrorMessage(m.error)
      : null

  /** The answer is in, but the row stays until the list is read again: it takes no other one. */
  const answered = [approve, reject].some((m) => m.isSuccess || isAlreadyRespondedError(m.error))

  return (
    <DecisionActions
      testIds={{
        actions: `project-approval-actions-${projectId}`,
        approve: `project-approval-approve-${projectId}`,
        reject: `project-approval-reject-${projectId}`,
        submit: 'project-approval-reject-submit',
        reason: 'project-approval-reject-reason',
        discard: 'project-approval-reject-discard',
      }}
      busy={approve.isPending || reject.isPending || answered}
      isHeld={isHeld}
      labelOnly={labelOnly}
      className={className}
      onRejectStateChange={onRejectStateChange}
      approve={{
        pending: approve.isPending,
        error: errorOf(approve),
        run: () => {
          hold()
          approve.mutate(projectId, {
            onSettled: release,
            onSuccess: () => onActed?.(),
            onError: (err) => {
              if (isAlreadyRespondedError(err)) onActed?.()
            },
          })
        },
      }}
      reject={{
        pending: reject.isPending,
        error: errorOf(reject),
        unanswered: reject.isError && isUnansweredError(reject.error),
        title: t`Відхилити проєкт «${companyName}»`,
        description: t`Адміністратор побачить причину і зможе запропонувати проєкт знову.`,
        placeholder: t`Наприклад, немає бюджету на Q3`,
        run: (reason, close) => {
          hold()
          reject.mutate(
            { projectId, reason },
            {
              onSettled: release,
              onSuccess: () => {
                close()
                onActed?.()
              },
              onError: (err) => {
                // The typed reason stays with a form that was refused or got no answer.
                if (!isAlreadyRespondedError(err)) return
                close()
                onActed?.()
              },
            },
          )
        },
      }}
    />
  )
}
