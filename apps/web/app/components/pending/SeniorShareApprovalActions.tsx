import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { PendingShareScope } from '@/components/pending-share/cancel-pending-share'
import { ShareProposalUnreadError } from '@/components/pending-share/share-proposal'
import { useMounted } from '@/hooks/use-mounted'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import {
  seniorShareErrorMessage,
  useApproveSeniorShareChange,
  useIsAnsweringShare,
  useRejectSeniorShareChange,
} from '@/hooks/use-user-profile'
import { hasNoAnswer } from '@/lib/axios-utils'
import { OfflineWriteError } from '@/lib/write-errors'
import { DecisionActions, type RejectState } from './DecisionActions'

export interface SeniorShareApprovalActionsProps {
  scope: PendingShareScope
  id: string
  /** The proposal on the screen: only this one is approved. */
  approvalId: string
  percent: number
  /** Called after a successful answer, so the row can leave before the list is read again. */
  onActed?: (() => void) | undefined
  onRejectStateChange?: (state: RejectState) => void
  className?: string
}

/** The answer to a proposed senior share. The toasts live in the mutation hooks. */
export function SeniorShareApprovalActions({
  scope,
  id,
  approvalId,
  percent,
  onActed,
  onRejectStateChange,
  className,
}: SeniorShareApprovalActionsProps) {
  const { t } = useLingui()
  const approve = useOneAtATime(
    useApproveSeniorShareChange(scope, id, { approvalId, percent }, useMounted()),
  )
  /** Outlives the retry, so its button keeps the place and the focus. */
  const [unread, setUnread] = useState<string | null>(null)
  const reject = useOneAtATime(useRejectSeniorShareChange(scope, id))
  /** Also an answer sent from another place, or by this row before it was drawn anew. */
  const busy = useIsAnsweringShare(scope, id)
  return (
    <DecisionActions
      testIds={{
        actions: `senior-share-approval-actions-${scope}-${id}`,
        approve: `senior-share-approve-${scope}-${id}`,
        reject: `senior-share-reject-${scope}-${id}`,
        submit: 'senior-share-reject-submit',
        reason: 'senior-share-reject-reason',
        discard: 'senior-share-reject-discard',
      }}
      busy={busy}
      className={className}
      onRejectStateChange={onRejectStateChange}
      approve={{
        pending: approve.isPending,
        unread,
        error:
          approve.isError && !(approve.error instanceof ShareProposalUnreadError)
            ? seniorShareErrorMessage(
                approve.error,
                t`Не вдалося підтвердити. Спробуйте ще раз трохи пізніше.`,
              )
            : null,
        run: () =>
          approve.mutate(undefined, {
            onSuccess: () => onActed?.(),
            onSettled: (_data, error) =>
              setUnread(error instanceof ShareProposalUnreadError ? error.message : null),
          }),
      }}
      reject={{
        pending: reject.isPending,
        error: reject.isError
          ? seniorShareErrorMessage(
              reject.error,
              t`Не вдалося відхилити. Спробуйте ще раз трохи пізніше.`,
            )
          : null,
        unanswered:
          reject.isError &&
          hasNoAnswer(reject.error) &&
          !(reject.error instanceof OfflineWriteError),
        title: t`Відхилити пропозицію щодо частки`,
        description: t`Адміністратор побачить причину й зможе запропонувати інший відсоток.`,
        placeholder: t`Наприклад, помилилися з розрахунком`,
        run: (reason, close) =>
          reject.mutate(reason, {
            onSuccess: () => {
              close()
              onActed?.()
            },
          }),
      }}
    />
  )
}
