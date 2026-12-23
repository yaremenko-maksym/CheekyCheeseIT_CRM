/**
 * AttachReceiptSheet — task-receipts-frontend.
 *
 * Single, generic attach/replace-receipt surface for ANY transaction, opened
 * from two entry points: the compact row icon (`TransactionRow`, ≥768px) and
 * the explicit button in `TransactionDetailDialog` (primary mobile entry).
 * Both entry points render the SAME component — no per-entry-point Sheet
 * duplication.
 *
 * Mutation: `PATCH /transactions/:id/receipt` (financeApi.attachReceipt).
 * Replacing an EXISTING receipt goes through an `AlertDialog` confirm first
 * (destructive — the old file/link is gone for good server-side).
 */
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { cn } from '@/lib/utils'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { scrollToReceiptError } from '@/lib/focus-first-invalid'
import { txLinkError } from '@/lib/tx-hash'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from '@/components/ui/sheet'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from '@/components/ui/alert-dialog'
import { financeApi } from '../../api'
import { useFormSession } from '../../hooks/useFormSession'
import { ROW_WRITE_NETWORK_MODE, isUnknownOutcome, trackRowWrite } from '../../row-writes'
import { fmtAmount, TYPE_COLORS, typeLabelMessage } from '../../constants'
import {
  ReceiptInput,
  emptyReceiptState,
  receiptStateFromDocument,
  receiptStateFromExternalUrl,
  type ReceiptState,
} from '../ReceiptInput'

interface AttachReceiptSheetProps {
  /** The transaction to attach/replace a receipt on. `null` = closed. */
  tx: TransactionDto | null
  onClose: () => void
}

export function AttachReceiptSheet({ tx, onClose }: AttachReceiptSheetProps) {
  const { t, i18n } = useLingui()
  const [receipt, setReceipt] = useState<ReceiptState>(emptyReceiptState())
  const [error, setError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const qc = useQueryClient()

  // Seed the form from the tx's existing receipt (replace flow) whenever the
  // target transaction changes. Keyed on tx?.id only — re-seeding on every
  // parent re-render would clobber in-progress edits. Adjusted during render
  // (React's "reset state when a prop changes"), not in an effect.
  const [seededTxId, setSeededTxId] = useState<string | undefined>(undefined)
  if (tx?.id !== seededTxId) {
    setSeededTxId(tx?.id)
    if (tx) {
      setReceipt(
        tx.receiptDocumentId
          ? receiptStateFromDocument(tx.receiptDocumentId)
          : receiptStateFromExternalUrl(tx.receiptExternalUrl),
      )
      setError(null)
      setConfirmOpen(false)
    }
  }

  const hasExisting = !!(tx?.receiptDocumentId || tx?.receiptExternalUrl)
  const isExplorerOnly = tx?.currency === 'USDT'
  // task-receipts-frontend (interaction AC): submit stays disabled until a
  // valid receipt is present — not just gated post-click by an error banner.
  const hasNewReceipt =
    (receipt.mode === 'file' && !!receipt.documentId) ||
    (receipt.mode === 'url' && !!receipt.externalUrl)

  const nextReceiptDocId = receipt.mode === 'file' ? receipt.documentId : null
  const nextReceiptExternalUrl = receipt.mode === 'url' ? receipt.externalUrl || null : null
  // fix/external-receipt-rendering round 2 (security-review PR #470 MED-2):
  // the replace flow pre-fills the form from the tx's CURRENT receipt (effect
  // above) — confirming without editing it would resubmit the byte-identical
  // value. That has nothing to save, and for a legacy `http://` receipt the
  // now-https-only write schema would 400 it even though nothing changed.
  const receiptChanged =
    nextReceiptDocId !== (tx?.receiptDocumentId ?? null) ||
    nextReceiptExternalUrl !== (tx?.receiptExternalUrl ?? null)

  const mutation = useMutation({
    // SOL3-H-1: run even offline so `trackRowWrite` refuses; the default would queue it.
    networkMode: ROW_WRITE_NETWORK_MODE,
    mutationFn: (sent: Attempt) =>
      trackRowWrite(sent.tx, () => financeApi.attachReceipt(sent.tx.id, sent.payload)),
    onSuccess: (_data, sent) => {
      toast.success(sent.replaced ? t`Чек замінено` : t`Чек прикріплено`)
      void qc.invalidateQueries({ queryKey: ['transactions'] })
      void qc.invalidateQueries({ queryKey: ['transaction', sent.tx.id] })
      if (!sent.isCurrent()) return
      setConfirmOpen(false)
      onClose()
    },
    onError: (err, sent) => {
      if (!sent.isCurrent()) return
      // §9.2 unknown outcome: close without a toast; the row carries the marker.
      if (isUnknownOutcome(err)) {
        setConfirmOpen(false)
        onClose()
        return
      }
      // Outside a React event the render could come after the frame that scrolls.
      flushSync(() => setError(getApiErrorMessage(err)))
      scrollToReceiptError()
    },
  })
  const startWrite = useFormSession(tx?.id, mutation.reset)
  /** One submit, frozen: what is sent and whose it is, whatever the sheet shows when it ends. */
  type Attempt = {
    tx: TransactionDto
    payload: { receiptDocumentId: string | null; receiptExternalUrl: string | null }
    replaced: boolean
    isCurrent: () => boolean
  }
  const send = () => {
    // Stryker disable next-line ConditionalExpression: without a tx the sheet is closed, so nothing can press its submit
    if (!tx) return
    mutation.mutate({
      tx,
      payload: { receiptDocumentId: nextReceiptDocId, receiptExternalUrl: nextReceiptExternalUrl },
      replaced: hasExisting,
      isCurrent: startWrite(),
    })
  }

  function handleSubmit() {
    if (!hasNewReceipt) {
      setError(t`Прикріпіть чек або вкажіть посилання на підтвердження`)
      return
    }
    const linkError = receiptChanged ? txLinkError(nextReceiptExternalUrl) : null
    if (linkError) {
      setError(linkError)
      scrollToReceiptError()
      return
    }
    if (hasExisting) {
      setConfirmOpen(true)
      return
    }
    send()
  }

  // Confirm-step action (destructive "Заменить" in the AlertDialog below).
  // If the admin confirmed WITHOUT actually changing the pre-filled value —
  // nothing to replace — close quietly instead of round-tripping an
  // unchanged value through the network (see receiptChanged above).
  function handleConfirmedReplace() {
    if (!receiptChanged) {
      setConfirmOpen(false)
      onClose()
      return
    }
    send()
  }

  return (
    <>
      <Sheet
        open={!!tx}
        onOpenChange={(v) => {
          if (!v) onClose()
        }}
      >
        <SheetContent
          side="right"
          className="w-full sm:max-w-md flex flex-col overflow-hidden"
          data-testid="attach-receipt-sheet"
        >
          <SheetHeader className="mb-2 shrink-0">
            <SheetTitle>{hasExisting ? t`Замінити чек` : t`Прикріпити чек`}</SheetTitle>
            <SheetDescription className="sr-only">
              {t`Прикріплення підтверджувального документа до транзакції`}
            </SheetDescription>
          </SheetHeader>

          {tx && (
            <div className="flex-1 overflow-y-auto space-y-4">
              <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-center justify-between text-sm">
                <span
                  className={cn(
                    'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
                    TYPE_COLORS[tx.type],
                  )}
                >
                  {i18n._(typeLabelMessage(tx.type))}
                </span>
                <span className="font-medium tabular-nums">
                  {fmtAmount(tx.amount, tx.currency)}
                </span>
              </div>

              <ReceiptInput
                state={receipt}
                onChange={(s) => {
                  setReceipt(s)
                  setError(null)
                }}
                explorerOnly={isExplorerOnly}
                transactionId={tx.id}
                error={error ?? undefined}
                errorTestId="attach-receipt-sheet-error"
              />
            </div>
          )}

          <SheetFooter className="mt-4 shrink-0">
            <Button
              variant="outline"
              className="h-11 sm:h-9"
              onClick={onClose}
              data-testid="attach-receipt-sheet-cancel"
            >
              {t`Скасувати`}
            </Button>
            <Button
              className="h-11 sm:h-9"
              onClick={handleSubmit}
              disabled={mutation.isPending || !hasNewReceipt}
              data-testid="attach-receipt-sheet-submit"
            >
              {hasExisting ? t`Замінити` : t`Прикріпити`}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent data-testid="attach-receipt-confirm-replace">
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Замінити наявний чек?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {t`Старий файл/посилання буде видалено без можливості відновлення.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="attach-receipt-confirm-cancel">
              {t`Скасувати`}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmedReplace}
              disabled={mutation.isPending}
              data-testid="attach-receipt-confirm-submit"
            >
              {t`Замінити`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
