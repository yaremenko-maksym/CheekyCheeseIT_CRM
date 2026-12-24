import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Loader2 } from 'lucide-react'
import type { UserProfileDto } from '@crm/shared'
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
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  useApproveSeniorShareChange,
  useIsAnsweringShare,
  useRejectSeniorShareChange,
} from '@/hooks/use-user-profile'
import { cn } from '@/lib/utils'

/** In the button's own padding, so neither the label nor the width moves. */
const Spinner = () => (
  <Loader2
    aria-hidden
    className="absolute inset-y-0 right-full my-auto mr-1 size-3 animate-spin motion-reduce:animate-none"
  />
)

/**
 * A new default share waits for the senior it is about: both numbers side by side and the two
 * answers. Only that senior sees it (`pendingShareAudience`), on whichever route he reads himself.
 */
export function PendingBaseShareBanner({
  userId,
  currentPercent,
  pending,
}: {
  userId: string
  currentPercent: number
  pending: NonNullable<UserProfileDto['pendingSeniorShare']>
}) {
  const { t } = useLingui()
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')
  const approve = useApproveSeniorShareChange('user', userId)
  const reject = useRejectSeniorShareChange('user', userId)
  const answering = useIsAnsweringShare('user', userId)
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  const row = 'grid grid-cols-[112px_minmax(0,1fr)] items-baseline'

  return (
    <div
      className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4"
      data-testid="pending-base-share-approval-banner"
    >
      <p className="text-[15px] leading-5 font-semibold">
        <Trans>Вашу частку за замовчуванням пропонують змінити</Trans>
      </p>
      <dl className="mt-2 space-y-1.5 tabular-nums">
        <div className={row}>
          <dt className="text-[13px] leading-5 text-muted-foreground">
            <Trans>Зараз</Trans>
          </dt>
          <dd className="text-base leading-[22px]">{currentPercent}%</dd>
        </div>
        <div className={row}>
          <dt className="text-[13px] leading-5 text-muted-foreground">
            <Trans>Пропонують</Trans>
          </dt>
          <dd className="text-base leading-[22px] font-semibold">{pending.percent}%</dd>
        </div>
      </dl>
      <p className="mt-2 text-[13px] leading-5 text-muted-foreground">
        <Trans>Поки ви не підтвердите, діє {currentPercent}%</Trans>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          // Dimmed only when it is the other answer that runs: its own press shows the spinner.
          className={cn(
            'h-11 px-5 aria-disabled:cursor-default',
            !approve.isPending && 'aria-disabled:opacity-45',
          )}
          onClick={() => !answering && approve.mutate()}
          aria-disabled={answering || undefined}
          aria-busy={approve.isPending || undefined}
          data-testid="pending-base-share-approve-button"
        >
          <span className="relative">
            {approve.isPending && <Spinner />}
            <Trans>Підтвердити</Trans>
          </span>
        </Button>
        <Button
          className="h-11 px-5 aria-disabled:cursor-default aria-disabled:opacity-45"
          variant="secondary"
          onClick={() => !answering && setRejectOpen(true)}
          aria-disabled={answering || undefined}
          data-testid="pending-base-share-reject-button"
        >
          <Trans>Відхилити</Trans>
        </Button>
      </div>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <CrmDialogContent>
          <CrmDialogHeader>
            <DialogTitle>
              <Trans>Відхилити пропозицію</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>Адміністратор побачить причину і зможе запропонувати іншу частку</Trans>
            </DialogDescription>
          </CrmDialogHeader>
          <CrmDialogBody>
            <Label htmlFor="pending-base-share-reject-reason" className="text-xs">
              <Trans>Причина відмови *</Trans>
            </Label>
            <Textarea
              id="pending-base-share-reject-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t`Наприклад: домовилися про 30%`}
              maxLength={500}
              rows={3}
              data-testid="pending-base-share-reject-reason"
            />
            <p className="text-right text-xs text-muted-foreground tabular-nums">
              {reason.length}/500
            </p>
          </CrmDialogBody>
          <CrmDialogFooter>
            <Button
              variant="outline"
              className="h-11 lg:pointer-fine:h-9"
              onClick={() => setRejectOpen(false)}
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              variant="destructive"
              className="h-11 aria-disabled:cursor-default lg:pointer-fine:h-9"
              onClick={() =>
                !answering &&
                reject.mutate(reason, {
                  onSuccess: () => {
                    setRejectOpen(false)
                    setReason('')
                  },
                })
              }
              disabled={!reason.trim()}
              aria-disabled={answering || undefined}
              aria-busy={reject.isPending || undefined}
              data-testid="pending-base-share-reject-confirm"
            >
              <span className="relative">
                {reject.isPending && <Spinner />}
                <Trans>Відхилити</Trans>
              </span>
            </Button>
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>
    </div>
  )
}
