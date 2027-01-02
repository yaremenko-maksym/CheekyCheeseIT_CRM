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
import { useTellWritten } from '../../hooks/useTellWritten'
import {
  ROW_WRITE_NETWORK_MODE,
  afterFailedWrite,
  trackRowWrite,
  refreshRows,
} from '../../row-writes'
import { RowWriteAlert } from '../RowWriteAlert'
import { fmtAmount, TYPE_LABEL_MESSAGES } from '../../constants'

/**
 * Delete confirmation — task-soft-delete-and-money-audit: now a SOFT delete
 * (row is marked, never physically removed) and the reason is MANDATORY (it
 * lands in the audit journal). Reason is kept in local state so the dialog can
 * disable the submit button until it is long enough.
 */
export function DeleteTransactionDialog({
  tx,
  onClose,
}: {
  tx: TransactionDto | null
  onClose: () => void
}) {
  const { t, i18n } = useLingui()
  const tellWritten = useTellWritten()
  const [reason, setReason] = useState('')
  const qc = useQueryClient()
  const handleClose = () => {
    onClose()
    setReason('')
  }
  const deleteMutation = useOneAtATime(
    useMutation({
      // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
      networkMode: ROW_WRITE_NETWORK_MODE,
      mutationFn: (sent: { tx: TransactionDto; reason: string; isCurrent: () => boolean }) =>
        trackRowWrite(sent.tx, () => financeApi.deleteTransaction(sent.tx.id, sent.reason), {
          form: { action: 'delete', rows: [sent.tx], isCurrent: sent.isCurrent },
        }),
      // Unknown outcome: close without a toast; the row carries «Результат невідомий».
      onError: (err, sent) => afterFailedWrite(err, qc, sent.isCurrent, handleClose),
      onSuccess: (_data, sent) => {
        tellWritten('deleted', sent.tx)
        refreshRows(qc)
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
        if (sent.isCurrent()) handleClose()
      },
    }),
  )
  const startWrite = useFormSession(tx?.id, deleteMutation.reset)

  // Closed at once: a fading window without its record shrinks, and moves.
  if (!tx) return null

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) {
          handleClose()
        }
      }}
    >
      <CrmDialogContent quietStart maxWidth="sm:max-w-sm">
        <CrmDialogHeader>
          <DialogTitle className="text-base text-destructive">
            <Trans>Видалити транзакцію?</Trans>
          </DialogTitle>
          {/* COPY-M-fin-14: this sr-only description used to phrase the
                    same fact differently from the visible paragraph below
                    ("не удалена физически" here, absent there) — one sentence
                    for screen readers and sighted users alike now, not two
                    near-identical ones a translator would have to keep in
                    sync by hand. */}
          <DialogDescription className="sr-only">
            <Trans>
              Транзакцію буде прибрано із загального списку. Відновити її може лише адміністратор.
            </Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="pb-2 space-y-3">
          <div className="text-sm text-muted-foreground space-y-1">
            <p>
              <Trans>
                Транзакцію буде прибрано із загального списку. Відновити її може лише адміністратор.
              </Trans>
            </p>
            <p className="font-medium text-foreground">
              {i18n._(TYPE_LABEL_MESSAGES[tx.type])}, {fmtAmount(tx.amount, tx.currency)}
            </p>
          </div>
          <div className="space-y-1">
            <label htmlFor="delete-tx-reason" className="text-xs font-medium text-foreground">
              {t`Причина видалення (обов’язково)`}
            </label>
            <Textarea
              id="delete-tx-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t`Наприклад: помилково створена транзакція`}
              className="min-h-16 text-sm"
              data-testid="delete-tx-reason-input"
            />
            {/* FIX-SPEC-M-1 (fix-round, PR #730 / COPY-M-fin-5): the
                      confirm button below was silently `disabled` below 3
                      characters with no visible reason why — a mandatory
                      field that refuses without saying so. */}
            {reason.length > 0 && reason.trim().length < 3 && (
              <p className="text-xs text-destructive" data-testid="delete-tx-reason-hint">
                {t`Вкажіть щонайменше 3 символи причини`}
              </p>
            )}
          </div>
          <RowWriteAlert
            error={deleteMutation.error}
            fallback={t`Не вдалося видалити транзакцію`}
          />
        </CrmDialogBody>
        <WriteDialogFooter>
          <Button
            variant="outline"
            size="sm"
            onClick={() => handleClose()}
            data-testid="delete-tx-cancel"
          >
            {t`Скасувати`}
          </Button>
          <WriteButton
            variant="destructive"
            size="sm"
            onClick={() =>
              deleteMutation.mutate({ tx, reason: reason.trim(), isCurrent: startWrite() })
            }
            isPending={deleteMutation.isPending}
            disabled={reason.trim().length < 3}
            data-testid="delete-tx-confirm-button"
          >
            {t`Видалити`}
          </WriteButton>
        </WriteDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
