import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { transactionAmountTextError } from '@/lib/amount-text-error'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { focusFirstInvalid, scrollToReceiptError } from '@/lib/focus-first-invalid'
import { txLinkError, useCheckedError } from '@/lib/tx-hash'
import { parseStrictAmount } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { AmountCurrencyInput, type Currency } from '@/components/ui/amount-currency-input'
import { financeApi } from '../../api'
import { useFormSession } from '../../hooks/useFormSession'
import { ROW_WRITE_NETWORK_MODE, isUnknownOutcome, trackRowWrite } from '../../row-writes'
import {
  ReceiptInput,
  receiptStateFromDocument,
  receiptStateFromExternalUrl,
  type ReceiptState,
} from '../ReceiptInput'

type ProjectOption = { id: string; name: string; seniorId: string }

export function EditSeniorIncomeDialog({
  tx,
  onClose,
}: {
  tx: TransactionDto | null
  onClose: () => void
}) {
  const { t } = useLingui()
  const { user } = useAuth()
  const qc = useQueryClient()

  const [amount, setAmount] = useState('')
  const amountCheck = useCheckedError(amount, transactionAmountTextError)
  const [currency, setCurrency] = useState<Currency>('USDT')
  const [receipt, setReceipt] = useState<ReceiptState>(receiptStateFromExternalUrl(null))
  // A changed link only: the API keeps a stored one that is sent back as it was.
  const link = useCheckedError(receipt.externalUrl, (value) =>
    value === tx?.receiptExternalUrl ? null : txLinkError(value),
  )
  const [notes, setNotes] = useState('')

  useEffect(() => {
    if (tx) {
      setAmount(tx.amount)
      setCurrency((tx.currency as Currency) || 'USDT')
      // Prefer documentId over externalUrl when both somehow exist
      // (DB enforces XOR so at most one is non-null here).
      if (tx.receiptDocumentId) {
        setReceipt(receiptStateFromDocument(tx.receiptDocumentId))
      } else {
        setReceipt(receiptStateFromExternalUrl(tx.receiptExternalUrl))
      }
      setNotes(tx.notes ?? '')
    }
  }, [tx])

  const { data: projects = [] } = useQuery<ProjectOption[]>({
    queryKey: ['projects'],
    queryFn: () => api.get<ProjectOption[]>('/projects').then((r) => r.data),
    enabled: !!tx,
  })

  const _myProjects = projects.filter((p) => p.seniorId === user?.id)

  const mutation = useMutation({
    // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
    networkMode: ROW_WRITE_NETWORK_MODE,
    mutationFn: async (sent: { tx: TransactionDto; isCurrent: () => boolean }) => {
      const nextReceiptDocId = receipt.mode === 'file' ? receipt.documentId : null
      const nextReceiptExternalUrl = receipt.mode === 'url' ? receipt.externalUrl || null : null
      // fix/external-receipt-rendering round 2 (security-review PR #470 MED-2):
      // same reasoning as AdminEditTransactionDialog — the form pre-fills the
      // tx's existing receipt even when only amount is being resubmitted.
      // Omit the receipt fields when unchanged so an untouched legacy
      // `http://` receipt never trips the now-https-only write schema on a
      // field the user didn't edit; `undefined` = "leave unchanged" server-side.
      const receiptUnchanged =
        nextReceiptDocId === (sent.tx.receiptDocumentId ?? null) &&
        nextReceiptExternalUrl === (sent.tx.receiptExternalUrl ?? null)
      return trackRowWrite(sent.tx, () =>
        financeApi.updateSeniorIncome(sent.tx.id, {
          amount: parseStrictAmount(amount),
          currency,
          ...(!receiptUnchanged && {
            receiptDocumentId: nextReceiptDocId,
            receiptExternalUrl: nextReceiptExternalUrl,
          }),
          notes: notes || null,
        }),
      )
    },
    // §9.2 unknown outcome: close without a toast; the row carries the marker.
    onError: (err, sent) => {
      if (isUnknownOutcome(err) && sent.isCurrent()) onClose()
    },
    onSuccess: (_data, sent) => {
      void qc.invalidateQueries({ queryKey: ['transactions'] })
      void qc.invalidateQueries({ queryKey: ['finance-summary'] })
      if (sent.isCurrent()) onClose()
    },
  })
  const startWrite = useFormSession(tx?.id, mutation.reset)

  // COPY-H-fin-3: `getApiErrorMessage` resolves an axios failure by its status — no raw
  // `.message` of an UNKNOWN shape ever reaches the screen.
  const error =
    mutation.error && !isUnknownOutcome(mutation.error) ? getApiErrorMessage(mutation.error) : null

  if (!tx) return null

  return (
    <Dialog
      open={!!tx}
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
    >
      <CrmDialogContent maxWidth="sm:max-w-md">
        <CrmDialogHeader>
          <DialogTitle>{t`Виправити транзакцію`}</DialogTitle>
          <DialogDescription className="sr-only">{t`Виправлення транзакції`}</DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody className="space-y-4 pb-4">
          {tx.rejectionReason && (
            <div
              className="rounded-lg border border-destructive/40 bg-destructive/5 p-3"
              data-testid="edit-senior-income-rejection-panel"
            >
              <p className="text-xs font-medium text-destructive mb-1">{t`Причина відмови:`}</p>
              <p className="text-sm" data-testid="edit-senior-income-rejection-reason">
                {tx.rejectionReason}
              </p>
            </div>
          )}

          {tx.projectName && (
            <div className="space-y-1">
              <Label className="text-xs">{t`Проєкт`}</Label>
              <p className="text-sm font-medium px-1">{tx.projectName}</p>
            </div>
          )}

          <AmountCurrencyInput
            amount={amount}
            currency={currency}
            onAmountChange={setAmount}
            onCurrencyChange={setCurrency}
            error={amountCheck.error ?? undefined}
          />

          <ReceiptInput state={receipt} onChange={setReceipt} error={link.error ?? undefined} />

          <div className="space-y-1">
            <Label className="text-xs">{t`Примітки`}</Label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t`Додаткова інформація…`}
              rows={2}
              className="text-sm resize-none"
            />
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}
        </CrmDialogBody>

        <CrmDialogFooter>
          <Button variant="outline" onClick={onClose} data-testid="edit-senior-income-cancel">
            {t`Скасувати`}
          </Button>
          <Button
            onClick={() => {
              // A wrong amount comes first: its field is the first invalid one of the dialog.
              if (amountCheck.check()) {
                requestAnimationFrame(() =>
                  focusFirstInvalid(document.querySelector('[role="dialog"]')),
                )
              } else if (link.check()) scrollToReceiptError()
              else mutation.mutate({ tx, isCurrent: startWrite() })
            }}
            disabled={mutation.isPending}
            data-testid="edit-senior-income-resubmit"
          >
            {mutation.isPending ? t`Збереження…` : t`Надіслати повторно`}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
