import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import { financeApi } from '../../api'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useFormSession } from '../../hooks/useFormSession'
import { useOpening } from '../../hooks/useOpening'
import { ROW_WRITE_NETWORK_MODE, isUnknownOutcome, trackRowWrite } from '../../row-writes'
import { RowWriteAlert } from '../RowWriteAlert'
import { fmtAmount, TYPE_LABEL_MESSAGES } from '../../constants'

/**
 * Restore — task-soft-delete-and-money-audit (AC6). ADMIN-only (the caller
 * only ever sets `tx` for ADMIN); reason mandatory for the same audit-trail
 * reason as delete.
 */
export function RestoreTransactionDialog(props: RestoreTransactionDialogProps) {
  return <RestoreTransactionForm key={useOpening(props.tx?.id)} {...props} />
}

interface RestoreTransactionDialogProps {
  tx: TransactionDto | null
  onClose: () => void
}

function RestoreTransactionForm({ tx, onClose }: RestoreTransactionDialogProps) {
  const { t, i18n } = useLingui()
  const [reason, setReason] = useState('')
  const qc = useQueryClient()
  const handleClose = () => {
    onClose()
    setReason('')
  }
  const restoreMutation = useOneAtATime(
    useMutation({
      // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
      networkMode: ROW_WRITE_NETWORK_MODE,
      mutationFn: (sent: { tx: TransactionDto; reason: string; isCurrent: () => boolean }) =>
        trackRowWrite(sent.tx, () => financeApi.restoreTransaction(sent.tx.id, sent.reason)),
      // Unknown outcome: close without a toast; the row carries «Результат невідомий».
      onError: (err, sent) => {
        if (isUnknownOutcome(err) && sent.isCurrent()) handleClose()
      },
      onSuccess: (_data, sent) => {
        void qc.invalidateQueries({ queryKey: ['transactions'] })
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
        if (sent.isCurrent()) handleClose()
      },
    }),
  )
  const startWrite = useFormSession(tx?.id, restoreMutation.reset)

  return (
    <Dialog
      open={!!tx}
      onOpenChange={(o) => {
        if (!o) {
          handleClose()
        }
      }}
    >
      <CrmDialogContent maxWidth="sm:max-w-sm">
        <CrmDialogHeader>
          <DialogTitle className="text-base">
            <Trans>Відновити транзакцію?</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Підтвердження відновлення раніше видаленої фінансової транзакції.</Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="pb-2 space-y-3">
          <div className="text-sm text-muted-foreground space-y-1">
            <p>
              <Trans>Транзакція знову з’явиться в загальному списку та в усіх розрахунках.</Trans>
            </p>
            {tx && (
              <p className="font-medium text-foreground">
                {i18n._(TYPE_LABEL_MESSAGES[tx.type])}, {fmtAmount(tx.amount, tx.currency)}
              </p>
            )}
            {tx?.deletionReason && (
              <p className="text-xs">
                <Trans>
                  Причина видалення: <span className="italic">{tx.deletionReason}</span>
                </Trans>
              </p>
            )}
          </div>
          <div className="space-y-1">
            <label htmlFor="restore-tx-reason" className="text-xs font-medium text-foreground">
              {t`Причина відновлення (обов’язково)`}
            </label>
            <Textarea
              id="restore-tx-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t`Наприклад: видалено помилково`}
              className="min-h-16 text-sm"
              data-testid="restore-tx-reason-input"
            />
            {/* FIX-SPEC-M-1 (fix-round, PR #730 / COPY-M-fin-5) — same
                      visible hint as the delete dialog. */}
            {reason.length > 0 && reason.trim().length < 3 && (
              <p className="text-xs text-destructive" data-testid="restore-tx-reason-hint">
                {t`Вкажіть щонайменше 3 символи причини`}
              </p>
            )}
          </div>
          <RowWriteAlert
            error={restoreMutation.error}
            fallback={t`Не вдалося відновити транзакцію`}
          />
        </CrmDialogBody>
        <WriteDialogFooter>
          <Button variant="outline" size="sm" onClick={() => handleClose()}>
            {t`Скасувати`}
          </Button>
          <WriteButton
            size="sm"
            onClick={() =>
              tx && restoreMutation.mutate({ tx, reason: reason.trim(), isCurrent: startWrite() })
            }
            isPending={restoreMutation.isPending}
            disabled={reason.trim().length < 3}
            data-testid="restore-tx-confirm-button"
          >
            {t`Відновити`}
          </WriteButton>
        </WriteDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
