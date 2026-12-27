import { useState, type Ref } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  formatDate,
  type AttachReceiptDto,
  type ApiErrorCode,
  type TransactionDto,
} from '@crm/shared'
import { translateApiError } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { useViewer } from './edit/use-viewer'
import { financeApi } from '../../api'
import { typeLabelMessage } from '../../constants'
import { hasStoredReceipt, receiptPatch } from '../../edit-request'
import type { LeaveSheet } from './CreateTransactionDialog'
import { storedTxDate } from './changed-tx-date'
import { ConfirmCard } from './create-transaction/ConfirmCard'
import { useFailureText } from './edit/EditOutcomeAlert'
import type { ReceiptState } from '../ReceiptInput'
import { EditReceipt } from './edit/EditReceipt'
import { EditSession } from './edit/EditSession'
import { EditSheet } from './edit/EditSheet'
import { rowMoney } from './edit/edit-saved'
import { useCommonErrors, useEditErrors } from './edit/use-edit-errors'
import { useEditForm } from './edit/use-edit-form'

interface AttachReceiptSheetProps {
  /** The transaction to attach/replace a receipt on. `null` = closed. */
  tx: TransactionDto | null
  onClose: () => void
  leaveRef?: Ref<LeaveSheet> | undefined
}

/** Attaches a receipt to a row, or replaces the one it has; the row's other values stay. */
export function AttachReceiptSheet({ tx, ...rest }: AttachReceiptSheetProps) {
  return (
    <EditSession tx={tx}>
      {(row, open) => <AttachReceiptForm tx={row} open={open} {...rest} />}
    </EditSession>
  )
}

function AttachReceiptForm({
  tx,
  open,
  onClose,
  leaveRef,
}: AttachReceiptSheetProps & { tx: TransactionDto; open: boolean }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const viewer = useViewer()
  const failureText = useFailureText()
  const state = useEditForm({ kind: 'receipt', tx, open, onClose })
  const { base, form, write, patch } = state
  const [confirming, setConfirming] = useState<AttachReceiptDto | null>(null)

  // This form never removes a receipt (`isRemovable`).
  const receipt = form.receipt as ReceiptState | null
  const isPicked = !!(receipt?.uploadId || receipt?.documentId || receipt?.externalUrl)
  const common = useCommonErrors(base, form)
  const isReplace = hasStoredReceipt(base)
  // The row was deleted, or paid with a receipt, while this form was open. A MANAGER does not see the
  // receipt of somebody else: the row then only says that he can attach none.
  const closedBy: ApiErrorCode | null = base.deletedAt
    ? 'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST'
    : isReplace && base.status === 'PAID' && viewer.role !== 'ADMIN'
      ? 'FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN'
      : viewer.role === 'MANAGER' && !base.canAttachReceipt
        ? 'FINANCE_RECEIPT_ATTACH_FORBIDDEN'
        : null
  const request = receiptPatch(base, receipt)
  // Nothing was chosen, or the link that is stored already: there is nothing to replace.
  const waitsForChange = isReplace && !request && !receipt?.uploadId
  const errors = useEditErrors(form, {
    receipt: waitsForChange
      ? null
      : isPicked
        ? common.receipt
        : t`Прикріпіть чек або вкажіть посилання на підтвердження`,
  })

  const save = (sent: AttachReceiptDto) =>
    void state.send(sent, () => financeApi.attachReceipt(base.id, sent))

  return (
    <>
      <EditSheet
        open={open}
        onClose={onClose}
        leaveRef={leaveRef}
        state={state}
        testId="attach-receipt-sheet"
        isReceiptFirst
        title={isReplace ? <Trans>Замінити чек</Trans> : <Trans>Прикріпити чек</Trans>}
        description={
          <span className="flex flex-wrap gap-x-3">
            <span>{i18n._(typeLabelMessage(base.type))}</span>
            <span>{rowMoney(base, viewer, locale)}</span>
          </span>
        }
        submit={
          closedBy
            ? null
            : {
                label: isReplace ? <Trans>Замінити</Trans> : <Trans>Прикріпити</Trans>,
                testId: 'attach-receipt-sheet-submit',
              }
        }
        held={waitsForChange ? { id: 'attach-receipt-hint' } : null}
        failure={write ? failureText(write.error) : null}
        errors={errors}
        onSubmit={() => {
          // The rules above let no form pass that has nothing to save.
          if (isReplace) setConfirming(request)
          else save(request!)
        }}
      >
        <div className="space-y-0.5 rounded-2xl border border-border p-3.5 text-sm">
          <p className="[overflow-wrap:anywhere]">
            {base.projectName || base.notes || i18n._(typeLabelMessage(base.type))}
          </p>
          <p className="text-[13px] text-muted-foreground">
            {formatDate(storedTxDate(base), locale, 'dayMonthYear')}
          </p>
        </div>
        {closedBy ? (
          <p className="text-sm" data-testid="attach-receipt-not-editable">
            {translateApiError(closedBy, undefined)}
          </p>
        ) : (
          <EditReceipt
            tx={base}
            receipt={receipt}
            onChange={(next) => patch({ receipt: next })}
            // For a USDT row the receipt endpoint takes a link and no file.
            isExplorerOnly={base.currency === 'USDT'}
            isRemovable={false}
            error={errors.of('receipt')}
          />
        )}
        {!closedBy && waitsForChange && (
          <p id="attach-receipt-hint" className="text-[13px] text-muted-foreground">
            <Trans>Щоб замінити чек, виберіть інший файл або вкажіть інше посилання.</Trans>
          </p>
        )}
      </EditSheet>
      <ConfirmCard
        open={open && confirming !== null}
        title={<Trans>Замінити наявний чек?</Trans>}
        safe={<Trans>Скасувати</Trans>}
        act={<Trans>Замінити</Trans>}
        destructive
        onSafe={() => setConfirming(null)}
        onAct={() => {
          setConfirming(null)
          save(confirming!)
        }}
        testId="attach-receipt-confirm"
      >
        <Trans>Старий файл або посилання буде видалено без можливості відновлення.</Trans>
      </ConfirmCard>
    </>
  )
}
