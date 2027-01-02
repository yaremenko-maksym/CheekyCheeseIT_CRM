import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLingui, Plural } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { Button } from '@/components/ui/button'
import { NOTES } from '@/components/finance/write-dialog-styles'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { financeApi } from '../../api'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useFormSession } from '../../hooks/useFormSession'
import { useTellWritten } from '../../hooks/useTellWritten'
import {
  ROW_WRITE_NETWORK_MODE,
  afterFailedWrite,
  isUnknownOutcome,
  trackRowWrite,
  useRowWritesSnapshot,
  refreshRows,
} from '../../row-writes'
import { formatTxOrCreated } from '../../utils/tx-date'
import { SharedTransferNote } from '../transaction-row/SharedTransfer'
import { ReceiptPanel } from './receipt-panel'
import {
  fmtAmount,
  fmtRate,
  fmtInUsd,
  TYPE_LABEL_MESSAGES,
  todayRateStaleTime,
  type ExchangeRates,
} from '../../constants'

/**
 * ValidateDialog — модалка-черга валідації (AC2, AC3, AC4).
 *
 * Приймає поточну транзакцію (`tx`) і весь список pending-транзакцій
 * черги (`queue`). Після підтвердження або відхилення однієї tx — модалка
 * НЕ закривається: батьківський компонент перемикає `tx` на наступну (advanceQueue).
 * При порожній черзі батьківський компонент викликає onClose.
 *
 * - Кнопка «Підтвердити» показує лічильник тих, що лишились: «Підтвердити (N)».
 * - При кліку «Підтвердити» → AlertDialog-попап для підтвердження.
 * - «Відхилити» (з причиною) рухає чергу без попапа.
 * - Інвалідує ['transactions'], ['finance-summary'].
 */
export function ValidateDialog({
  tx,
  queue,
  onClose,
  onAdvance,
}: {
  /** Поточна транзакція для відображення. null = модалка закрита. */
  tx: TransactionDto | null
  /** Всі validatable pending-транзакції (SENIOR_INCOME/DROP_INCOME PENDING). */
  queue: TransactionDto[]
  /** Закрити модалку (черга вичерпана або користувач натиснув «Скасувати»). */
  onClose: () => void
  /**
   * Перейти до наступної транзакції в черзі.
   * Викликається після успішної валідації/відхилення, якщо є наступна.
   */
  onAdvance: (nextTx: TransactionDto) => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const tellWritten = useTellWritten()
  const qc = useQueryClient()
  const [reason, setReason] = useState('')
  const [showConfirm, setShowConfirm] = useState(false)

  // AC3 (finance money strategy): for a non-USD/USDT income the admin
  // needs to see the conversion they're validating — original amount, the NBU
  // rate, and the resulting USD figure. USD/USDT transactions skip the query
  // entirely (no conversion to show).
  const needsRate = tx?.currency === 'EUR' || tx?.currency === 'UAH'
  const { data: rates } = useQuery<ExchangeRates>({
    queryKey: ['exchange-rate', 'today'],
    queryFn: () => api.get<ExchangeRates>('/finance/exchange-rate').then((r) => r.data),
    enabled: !!tx && needsRate,
    staleTime: todayRateStaleTime,
  })

  /** Індекс поточної tx у черзі (або -1, якщо немає). */
  const currentIndex = tx ? queue.findIndex((q) => q.id === tx.id) : -1
  /** Скільки ще лишилось підтвердити (включно з поточною). */
  // SOL5-L-1: held rows are skipped when advancing (SOL4-M-2), so they are not counted either.
  const writes = useRowWritesSnapshot()
  const remainingCount =
    currentIndex >= 0
      ? 1 + queue.slice(currentIndex + 1).filter((q) => !writes.get(q.id)).length
      : queue.length

  /** Після успішної дії — перейти до наступної або закрити. */
  const handleActionSuccess = () => {
    setReason('')
    setShowConfirm(false)
    // Guard: if tx is not found in queue (desync) or it's the last element → close.
    if (currentIndex === -1 || currentIndex >= queue.length - 1) {
      onClose()
      return
    }
    // SOL4-M-2: skip a row whose write is pending or unknown (§9.2: it is held).
    const nextTx = queue.slice(currentIndex + 1).find((q) => !writes.get(q.id))
    if (nextTx) {
      onAdvance(nextTx)
    } else {
      onClose()
    }
  }

  const mutation = useOneAtATime(
    useMutation({
      // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
      networkMode: ROW_WRITE_NETWORK_MODE,
      mutationFn: (sent: Attempt) =>
        trackRowWrite(sent.tx, () => financeApi.validateTransaction(sent.tx.id, sent.payload), {
          form: {
            action: sent.payload.action === 'reject' ? 'reject' : 'validate',
            rows: [sent.tx],
            isCurrent: sent.isCurrent,
          },
        }),
      // §9.2 unknown outcome: close without a toast; the row carries the marker.
      onError: (err, sent) => afterFailedWrite(err, qc, sent.isCurrent, handleDialogClose),
      onSuccess: (_data, sent) => {
        tellWritten(sent.payload.action === 'reject' ? 'rejected' : 'validated', sent.tx)
        refreshRows(qc)
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
        if (sent.isCurrent()) handleActionSuccess()
      },
    }),
  )
  const startWrite = useFormSession(tx?.id, mutation.reset)
  type Attempt = {
    tx: TransactionDto
    payload: Parameters<typeof financeApi.validateTransaction>[1]
    isCurrent: () => boolean
  }

  // COPY-H-fin-3: never the raw `.message` of an unknown error — status-based
  // resolution through the SAME resolver every other finance screen uses
  // (`getApiErrorMessage`; see `axios-utils.spec.ts` for its contract).
  const error =
    mutation.error && !isUnknownOutcome(mutation.error) ? getApiErrorMessage(mutation.error) : null

  if (!tx) return null

  const handleDialogClose = () => {
    onClose()
    setReason('')
    setShowConfirm(false)
  }
  const send = (action: 'validate' | 'reject') => {
    if (mutation.isPending) return
    mutation.mutate({
      tx,
      payload: { action, rejectionReason: reason || null },
      isCurrent: startWrite(),
    })
  }

  const isRejecting = mutation.variables?.payload.action === 'reject'

  return (
    <>
      <Dialog
        open={!!tx}
        onOpenChange={(v) => {
          if (!v) handleDialogClose()
        }}
      >
        <CrmDialogContent
          quietStart
          maxWidth="sm:max-w-xl"
          data-testid="validate-transaction-dialog"
        >
          <CrmDialogHeader>
            <DialogTitle>{t`Валідація транзакції`}</DialogTitle>
            <DialogDescription className="sr-only">{t`Валідація транзакції`}</DialogDescription>
          </CrmDialogHeader>

          <CrmDialogBody className="space-y-4 pb-4">
            {/* Queue progress indicator — shown when more than 1 tx in queue */}
            {remainingCount > 1 && (
              <div
                className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                data-testid="validate-queue-indicator"
              >
                <span
                  className="font-medium text-foreground"
                  data-testid="validate-queue-remaining"
                >
                  {remainingCount}
                </span>
                {/* J-fin (урок #700): ICU `<Plural>`, not a hand-rolled
                    mod-based ternary — uk needs three forms (one/few/many),
                    not the two this used to hardcode. */}
                <Plural
                  value={remainingCount}
                  one="транзакція залишилась в черзі"
                  few="транзакції залишилось в черзі"
                  many="транзакцій залишилось в черзі"
                  other="транзакції залишилось в черзі"
                />
              </div>
            )}

            <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t`Тип`}</span>
                <span className="font-medium">{i18n._(TYPE_LABEL_MESSAGES[tx.type])}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t`Сума`}</span>
                <span className="font-medium tabular-nums">
                  {fmtAmount(tx.amount, tx.currency)}
                </span>
              </div>
              {needsRate && rates && (
                <>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{t`Курс (USD)`}</span>
                    <span className="text-xs text-muted-foreground">
                      {fmtRate(tx.currency, rates, locale)}
                      <span className="ml-1.5">{t`НБУ`}</span>
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{t`В USD`}</span>
                    <span className="font-medium tabular-nums">
                      {fmtInUsd(tx.amount, tx.currency, rates)}
                    </span>
                  </div>
                </>
              )}
              {tx.senderName && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t`Відправник`}</span>
                  <span className="font-medium">{tx.senderName}</span>
                </div>
              )}
              {tx.projectName && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t`Проєкт`}</span>
                  <span className="font-medium">{tx.projectName}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t`Дата`}</span>
                <span className="font-medium">
                  {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}
                </span>
              </div>
              {tx.notes && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t`Примітки`}</span>
                  <span className="text-right max-w-48">{tx.notes}</span>
                </div>
              )}
            </div>

            {tx.isTransferShared && <SharedTransferNote />}

            {/* AC6: inline receipt preview — shown when a receipt is attached */}
            {(tx.receiptDocumentId || tx.receiptExternalUrl) && <ReceiptPanel tx={tx} compact />}

            <div className="space-y-1">
              <Label
                htmlFor="validate-rejection-reason"
                className="text-xs"
              >{t`Причина відмови (у разі відмови)`}</Label>
              <Textarea
                id="validate-rejection-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t`Вкажіть причину у разі відмови`}
                rows={2}
                className={NOTES}
              />
            </div>
          </CrmDialogBody>

          {/* Outside the scrolling body, beside the buttons: the answer is in view on any screen. */}
          {error && (
            <p role="alert" className="shrink-0 px-6 py-3 text-xs text-destructive">
              {error}
            </p>
          )}

          <WriteDialogFooter>
            <Button
              variant="outline"
              onClick={handleDialogClose}
              data-testid="validate-transaction-cancel"
            >
              {t`Скасувати`}
            </Button>
            <WriteButton
              variant="destructive"
              onClick={() => send('reject')}
              isPending={mutation.isPending && isRejecting}
              disabled={(mutation.isPending && !isRejecting) || !reason.trim()}
              data-testid="validate-transaction-reject"
            >
              {t`Відхилити`}
            </WriteButton>
            {/* AC2: счётчик на кнопке; при клике — AlertDialog confirm-попап */}
            <WriteButton
              onClick={() => setShowConfirm(true)}
              isPending={mutation.isPending && !isRejecting}
              disabled={mutation.isPending && isRejecting}
              data-testid="validate-transaction-confirm"
            >
              {remainingCount > 1 ? t`Підтвердити (${remainingCount})` : t`Підтвердити`}
            </WriteButton>
          </WriteDialogFooter>
        </CrmDialogContent>
      </Dialog>

      {/* AC2: confirm-попап перед действием валидации */}
      <AlertDialog open={showConfirm} onOpenChange={setShowConfirm}>
        <AlertDialogContent quietStart data-testid="validate-confirm-alert">
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Підтвердити валідацію?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {t`Транзакцію буде валідовано і переведено у статус «Валідовано».`}
              {remainingCount > 1 && (
                <> {t`Після підтвердження черга перейде до наступної транзакції.`}</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="validate-confirm-cancel">
              {t`Скасувати`}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setShowConfirm(false)
                send('validate')
              }}
              data-testid="validate-confirm-ok"
            >
              {t`Підтвердити`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
