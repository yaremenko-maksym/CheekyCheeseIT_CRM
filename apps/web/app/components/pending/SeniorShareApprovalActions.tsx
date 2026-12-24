import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Check, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { PendingShareScope } from '@/components/pending-share/cancel-pending-share'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import {
  seniorShareErrorMessage,
  useApproveSeniorShareChange,
  useIsAnsweringShare,
  useRejectSeniorShareChange,
} from '@/hooks/use-user-profile'
import { ProjectConfirm } from '@/routes/_authenticated/projects/components/ProjectConfirm'

const REASON_LIMIT = 500

export interface SeniorShareApprovalActionsProps {
  scope: PendingShareScope
  id: string
  /** Called after a successful answer, so the row can leave before the list is read again. */
  onActed?: () => void
  /** The reject form opened or closed: the caller may have to tell why it vanished. */
  onRejectOpenChange?: (open: boolean) => void
  className?: string
}

/**
 * The answer to a proposed senior share, in the look of `ProjectApprovalActions` with `wide`. While
 * either answer is on its way both buttons keep label, width and focus and only ignore the press; the
 * toasts live in the mutation hooks.
 */
export function SeniorShareApprovalActions({
  scope,
  id,
  onActed,
  onRejectOpenChange,
  className,
}: SeniorShareApprovalActionsProps) {
  const { t } = useLingui()
  const approve = useOneAtATime(useApproveSeniorShareChange(scope, id))
  const reject = useOneAtATime(useRejectSeniorShareChange(scope, id))
  /** Also an answer sent from another place, or by this row before it was drawn anew. */
  const busy = useIsAnsweringShare(scope, id)
  const [rejectOpen, setRejectOpenState] = useState(false)
  const [reason, setReason] = useState('')
  const [asking, setAsking] = useState(false)

  const setRejectOpen = (open: boolean) => {
    setRejectOpenState(open)
    if (!open) {
      setReason('')
      setAsking(false)
    }
    onRejectOpenChange?.(open)
  }
  const requestClose = () => {
    if (busy) return
    if (reason.trim()) setAsking(true)
    else setRejectOpen(false)
  }

  const handleApprove = () => {
    if (!busy) approve.mutate(undefined, { onSuccess: () => onActed?.() })
  }
  const handleReject = () => {
    if (busy || !reason.trim()) return
    reject.mutate(reason.trim(), {
      onSuccess: () => {
        setRejectOpen(false)
        onActed?.()
      },
    })
  }

  const fieldId = `senior-share-reject-reason-${scope}-${id}`
  return (
    <>
      <div
        data-testid={`senior-share-approval-actions-${scope}-${id}`}
        className={cn('flex justify-end gap-3', className)}
      >
        <Button
          type="button"
          variant="secondary"
          className="h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
          onClick={() => {
            if (!busy) setRejectOpen(true)
          }}
          aria-disabled={busy || undefined}
          data-testid={`senior-share-reject-${scope}-${id}`}
        >
          {t`Відхилити`}
        </Button>
        <Button
          type="button"
          className="h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
          onClick={handleApprove}
          aria-disabled={busy || undefined}
          data-testid={`senior-share-approve-${scope}-${id}`}
        >
          {approve.isPending ? (
            <Loader2
              className="size-4 motion-safe:animate-spin"
              aria-hidden
              data-testid={`senior-share-approve-${scope}-${id}-spinner`}
            />
          ) : (
            <Check className="size-4" aria-hidden />
          )}
          {t`Підтвердити`}
        </Button>
      </div>
      {approve.isError ? (
        <p className="pt-1 text-[13px] leading-[18px] text-red-400 lg:text-right">
          {seniorShareErrorMessage(approve.error, t`Не вдалося підтвердити. Спробуйте ще раз`)}
        </p>
      ) : null}

      <ResponsiveSheet
        open={rejectOpen}
        onOpenChange={(open) => {
          if (!open) requestClose()
        }}
        title={t`Відхилити пропозицію щодо частки`}
        description={t`Адмін побачить причину й зможе запропонувати інший відсоток.`}
        dismissible={!busy}
        footer={
          <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="outline"
              className="order-2 h-11 sm:order-1 lg:pointer-fine:h-9"
              aria-disabled={busy || undefined}
              onClick={requestClose}
            >
              {t`Скасувати`}
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="relative order-1 h-11 px-7 sm:order-2 lg:pointer-fine:h-9"
              onClick={handleReject}
              disabled={!reason.trim()}
              aria-busy={reject.isPending || undefined}
              data-testid="senior-share-reject-submit"
            >
              {reject.isPending ? (
                <Loader2
                  aria-hidden
                  className="absolute left-2 size-4 motion-safe:animate-spin"
                  data-testid={`senior-share-reject-${scope}-${id}-spinner`}
                />
              ) : null}
              {t`Відхилити`}
            </Button>
          </div>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor={fieldId}>{t`Причина відмови, обов’язково`}</Label>
          <Textarea
            id={fieldId}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t`Наприклад, помилилися з розрахунком`}
            rows={4}
            maxLength={REASON_LIMIT}
            aria-describedby={`${fieldId}-counter`}
            data-testid="senior-share-reject-reason"
          />
          <p
            id={`${fieldId}-counter`}
            className="text-right text-xs tabular-nums text-muted-foreground"
          >
            {reason.length}/{REASON_LIMIT}
          </p>
          {reject.isError ? (
            <p role="alert" className="text-[13px] leading-[18px] text-red-400">
              {seniorShareErrorMessage(reject.error, t`Не вдалося відхилити. Спробуйте ще раз`)}
            </p>
          ) : null}
        </div>
      </ResponsiveSheet>
      <ProjectConfirm
        open={asking}
        title={t`Закрити без збереження?`}
        description={t`Введене у формі буде втрачено.`}
        back={t`Повернутися до форми`}
        act={t`Закрити`}
        destructive
        testId="senior-share-reject-discard"
        onBack={() => setAsking(false)}
        onAct={() => setRejectOpen(false)}
      />
    </>
  )
}
