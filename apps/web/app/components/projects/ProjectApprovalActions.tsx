import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { DecisionActions, type RejectState } from '@/components/pending/DecisionActions'
import { getAxiosStatus, getUserFacingErrorMessage } from '@/lib/axios-utils'
import {
  isAlreadyRespondedError,
  isUnansweredError,
  OfflineDecisionError,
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
const UNANSWERED: MessageDescriptor = msg`Відповіді від сервера немає. Перевіряємо, чи збережено ваше рішення.`

const NOTHING_SENT: MessageDescriptor = msg`Немає з’єднання. Нічого не надіслано.`

const CONFIRMATION_UNAVAILABLE: MessageDescriptor = msg`Підтвердження недоступне: воно застаріло або адресоване не вам. Оновіть сторінку.`

function friendlyErrorMessage(err: unknown): string {
  if (err instanceof OfflineDecisionError) return i18n._(NOTHING_SENT)
  if (getAxiosStatus(err) === 404) {
    return i18n._(CONFIRMATION_UNAVAILABLE)
  }
  return getUserFacingErrorMessage(err)
}

/**
 * The answer to a draft project: in the project list for ADMIN and SENIOR, on `/pending` and on the
 * dashboards for everyone who was invited. A DROP cannot open /projects and answers only there. The
 * server verifies that the caller is an invited approver, so this adds no capability.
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
  const approve = useApproveProjectDraft()
  const reject = useRejectProjectDraft()

  /** Neither saved nor refused as far as we know: the list fetched again shows which. */
  const reportError = (err: unknown) => {
    if (isUnansweredError(err)) toast.warning(i18n._(UNANSWERED))
    else toast.error(friendlyErrorMessage(err))
  }
  /** An «already decided» 409 is no error, and an answer that never came has its own toast. */
  const errorOf = (m: { isError: boolean; error: unknown }) =>
    m.isError && !isAlreadyRespondedError(m.error) && !isUnansweredError(m.error)
      ? friendlyErrorMessage(m.error)
      : null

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
      busy={approve.isPending || reject.isPending}
      labelOnly={labelOnly}
      className={className}
      onRejectStateChange={onRejectStateChange}
      approve={{
        pending: approve.isPending,
        error: errorOf(approve),
        run: () =>
          approve.mutate(projectId, {
            // COPY-M-8: names the side that is still to answer, in the words of the caption.
            onSuccess: (project) => {
              toast.success(
                project.status === 'ACTIVE'
                  ? t`Проєкт «${companyName}» підтверджено`
                  : project.dropApprovalPending
                    ? t`Ви підтвердили. Чекаємо дропа`
                    : t`Ви підтвердили. Чекаємо сеньйора`,
              )
              onActed?.()
            },
            onError: (err) => {
              if (isAlreadyRespondedError(err)) onActed?.()
              else reportError(err)
            },
          }),
      }}
      reject={{
        pending: reject.isPending,
        error: errorOf(reject),
        unanswered: reject.isError && isUnansweredError(reject.error),
        title: t`Відхилити проєкт «${companyName}»`,
        description: t`Адміністратор побачить причину і зможе запропонувати проєкт знову.`,
        placeholder: t`Наприклад, немає бюджету на Q3`,
        run: (reason, close) =>
          reject.mutate(
            { projectId, reason },
            {
              onSuccess: () => {
                close()
                toast.success(t`Проєкт відхилено, адміністратор побачить причину`)
                onActed?.()
              },
              onError: (err) => {
                // The typed reason stays with a form that was refused or got no answer.
                if (!isAlreadyRespondedError(err)) return reportError(err)
                close()
                onActed?.()
              },
            },
          ),
      }}
    />
  )
}
