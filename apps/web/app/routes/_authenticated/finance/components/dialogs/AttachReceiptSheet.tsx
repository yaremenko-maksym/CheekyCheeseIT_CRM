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
import { useQueryClient } from '@tanstack/react-query'
import { useRowMutation } from '@/hooks/use-row-mutation'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { cn } from '@/lib/utils'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { focusFirstInvalidInDialog } from '@/lib/focus-first-invalid'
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
import { fmtAmount, TYPE_COLORS, typeLabelMessage } from '../../constants'
import { lateNote } from '../../utils/late-answer'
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
  // now-https-only write schema would 400 it even though nothing changed: the
  // button waits for a change.
  const receiptChanged =
    nextReceiptDocId !== (tx?.receiptDocumentId ?? null) ||
    nextReceiptExternalUrl !== (tx?.receiptExternalUrl ?? null)
  const waitsForChange = hasExisting && (!hasNewReceipt || !receiptChanged)

  const mutation = useRowMutation(tx?.id, {
    mutationFn: () =>
      financeApi.attachReceipt(tx!.id, {
        receiptDocumentId: nextReceiptDocId,
        receiptExternalUrl: nextReceiptExternalUrl,
      }),
    onSuccess: (_data, row) => {
      toast.success(hasExisting ? t`Чек замінено` : t`Чек прикріплено`, ...lateNote(row, tx))
      void qc.invalidateQueries({ queryKey: ['transactions'] })
      void qc.invalidateQueries({ queryKey: ['transaction', tx?.id] })
      if (row !== 'open') return
      setConfirmOpen(false)
      onClose()
    },
    onError: (err, row) => {
      if (row !== 'open') {
        toast.error(getApiErrorMessage(err), ...lateNote(row, tx))
        return
      }
      // Outside a React event the render could come after the frame that moves the focus.
      flushSync(() => setError(getApiErrorMessage(err)))
      focusFirstInvalidInDialog()
    },
  })

  function handleSubmit() {
    if (!hasNewReceipt) {
      setError(t`Прикріпіть чек або вкажіть посилання на підтвердження`)
      return
    }
    const linkError = txLinkError(nextReceiptExternalUrl, isExplorerOnly)
    if (linkError) {
      setError(linkError)
      focusFirstInvalidInDialog()
      return
    }
    if (hasExisting) {
      setConfirmOpen(true)
      return
    }
    mutation.mutate()
  }

  return (
    <>
      <Sheet
        open={!!tx}
        onOpenChange={(v) => {
          // The second of two fast presses lands on the overlay of the question that just opened.
          if (!v && !confirmOpen) onClose()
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
                storedUrl={tx.receiptExternalUrl}
                storedDocumentId={tx.receiptDocumentId}
                error={error ?? undefined}
                errorTestId="attach-receipt-sheet-error"
              />
              {waitsForChange && (
                <p id="attach-receipt-hint" className="text-xs text-muted-foreground">
                  {t`Щоб замінити чек, виберіть інший файл або вкажіть інше посилання.`}
                </p>
              )}
            </div>
          )}

          <SheetFooter className="mt-4 shrink-0">
            <Button
              variant="outline"
              className="h-11 lg:h-9"
              onClick={onClose}
              data-testid="attach-receipt-sheet-cancel"
            >
              {t`Скасувати`}
            </Button>
            <Button
              className="h-11 lg:h-9"
              onClick={handleSubmit}
              disabled={mutation.isPending || !hasNewReceipt || !receiptChanged}
              aria-describedby={waitsForChange ? 'attach-receipt-hint' : undefined}
              data-testid="attach-receipt-sheet-submit"
            >
              {hasExisting ? t`Замінити` : t`Прикріпити`}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirmOpen && !!tx} onOpenChange={setConfirmOpen}>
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
              onClick={() => mutation.mutate()}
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
