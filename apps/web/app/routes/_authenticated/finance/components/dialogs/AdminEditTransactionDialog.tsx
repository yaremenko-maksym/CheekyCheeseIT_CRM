import { useState, type Ref } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  PAID_ROW_LOCKED_FIELD_ERROR_CODES,
  type AdminUpdateTransactionDto,
  type TransactionDto,
} from '@crm/shared'
import { translateApiError } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { useViewer } from './edit/use-viewer'
import { amountFieldText, parseStrictAmount } from '@/lib/utils'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { Label } from '@/components/ui/label'
import { MonthPickerField } from '@/components/ui/month-picker'
import { financeApi } from '../../api'
import { cascadeStaleMessage, paidRowAmountLockReason } from '../../cascade-preview'
import { cascadeBlockedReasonMessage, typeLabelMessage } from '../../constants'
import {
  adminEditRequest,
  isDateReasonRequired,
  isEmptyRequest,
  isMoneyEdit,
} from '../../edit-request'
import { isStalePlan } from '../../edit-writes'
import { RowChangedError } from '../../row-writes'
import { CASCADE_STATUS_ID, CascadeImpactPanel } from './CascadeImpactPanel'
import type { LeaveSheet } from './CreateTransactionDialog'
import { TransactionFacts } from './detail-facts'
import { TxDateField, dateRefusal, isReasonRequiredError } from './TxDateField'
import { storedTxDate } from './changed-tx-date'
import { ExpenseCategoryField } from './create-transaction/ExpenseCategoryField'
import { FIELD_LABEL } from './create-transaction/shared'
import { EditNotes } from './edit/EditNotes'
import { useFailureText } from './edit/EditOutcomeAlert'
import { EditReceipt } from './edit/EditReceipt'
import { EditSession } from './edit/EditSession'
import { EditSheet } from './edit/EditSheet'
import { MoneyEditConfirm, isRowChanged, type StoredMoney } from './edit/MoneyEditConfirm'
import { rowMoney } from './edit/edit-saved'
import { useCommonErrors, useEditErrors } from './edit/use-edit-errors'
import { useEditForm } from './edit/use-edit-form'
import { useCascadePreviewState } from './use-cascade-preview-state'

const EDITABLE_TYPES = ['ADMIN_INCOME', 'SENIOR_INCOME', 'EXPENSE', 'SALARY', 'ADMIN_TRANSFER']
const RECEIPT_TYPES = ['ADMIN_INCOME', 'SENIOR_INCOME', 'EXPENSE']
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const NOTE = 'text-[13px] leading-[18px] text-muted-foreground'

interface AdminEditTransactionDialogProps {
  tx: TransactionDto | null
  onClose: () => void
  leaveRef?: Ref<LeaveSheet> | undefined
}

export function AdminEditTransactionDialog({ tx, ...rest }: AdminEditTransactionDialogProps) {
  return (
    <EditSession tx={tx}>
      {(row, open) => <AdminEditForm tx={row} open={open} {...rest} />}
    </EditSession>
  )
}

function AdminEditForm({
  tx,
  open,
  onClose,
  leaveRef,
}: AdminEditTransactionDialogProps & { tx: TransactionDto; open: boolean }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const viewer = useViewer()
  const failureText = useFailureText()
  const state = useEditForm({ kind: 'admin', tx, open, onClose })
  const { base, form, write, patch } = state
  const cascade = useCascadePreviewState(base, form.amount)
  const { preview } = cascade
  // The request the confirm asks about: a plan loaded meanwhile is not the one that was seen.
  const [confirming, setConfirming] = useState<{
    request: AdminUpdateTransactionDto
    was: StoredMoney | undefined
  } | null>(null)
  const asked = confirming?.request
  const was = confirming?.was

  const isEditable = EDITABLE_TYPES.includes(base.type) && !base.payoutRequestId && !base.deletedAt
  // The ledger has recorded the payment: the currency and the month are locked with it.
  const isPaidRow = base.status === 'PAID'
  // Saving a paid salary again repairs its invoice; after a reload no row says that it waits for it.
  const mayRepairInvoice = isPaidRow && base.type === 'SALARY'
  const amountLockReason = paidRowAmountLockReason(base)

  const failure = write?.phase === 'failed' ? write.error : null
  // The plan on screen was overtaken; it stays readable until a fresh one is asked for.
  const [refreshed, setRefreshed] = useState<unknown>(null)
  const isStale = !!write && isStalePlan(write)
  // Without a new amount there is no plan to wait for.
  const isPlanNeeded = cascade.liveAmountNeedsPreview
  const staleMessage =
    isPlanNeeded && isStale && refreshed !== failure ? cascadeStaleMessage(failure) : null
  const isReasonRefused = isReasonRequiredError(failure)

  const isReasonRequired = isDateReasonRequired(base, form.txDate)
  const errors = useEditErrors(form, {
    ...useCommonErrors(base, form),
    category:
      form.category !== (base.receiverLabel ?? '') && !form.category.trim()
        ? t`Вкажіть категорію витрати`
        : null,
    dateReason: isReasonRequired && !form.dateReason.trim() ? t`Вкажіть причину зміни дати` : null,
  })
  // The server's clock decides: it may ask for a reason this device did not.
  const reasonError =
    errors.of('dateReason') ??
    (isReasonRefused && write!.form.dateReason === form.dateReason
      ? t`Вкажіть причину зміни дати`
      : undefined)

  const save = (request: AdminUpdateTransactionDto) =>
    void state.send(request, () => financeApi.adminUpdateTransaction(base.id, request))

  return (
    <>
      <EditSheet
        open={open}
        onClose={onClose}
        leaveRef={leaveRef}
        state={state}
        testId="admin-edit"
        title={<Trans>Редагування</Trans>}
        description={
          <span className="flex flex-wrap gap-x-3">
            <span>{i18n._(typeLabelMessage(base.type))}</span>
            <span>
              <Trans>було {rowMoney(base, viewer, locale)}</Trans>
            </span>
          </span>
        }
        submit={
          isEditable ? { label: <Trans>Зберегти зміни</Trans>, testId: 'admin-edit-save' } : null
        }
        held={
          isPlanNeeded && (cascade.cascadeSaveBlocked || staleMessage)
            ? { id: CASCADE_STATUS_ID }
            : null
        }
        failure={failure && !isStale && !isReasonRefused ? failureText(failure) : null}
        errors={errors}
        onSubmit={() => {
          // The token of the plan on screen, and only when that plan is for the amount being sent.
          // Stryker disable next-line OptionalChaining: an amount without its plan is held above.
          const version = (cascade.previewAmountIsCurrent && preview?.version) || undefined
          const request = adminEditRequest(base, form, version)
          if (isMoneyEdit(request)) {
            // A plan has read the row after this form was filled.
            const plan = version && preview?.plan
            setConfirming({
              request,
              was: plan
                ? { amount: plan.oldSourceAmount, currency: plan.sourceCurrency }
                : undefined,
            })
          } else if (isEmptyRequest(request) && !mayRepairInvoice) {
            state.discard()
            onClose()
          } else save(request)
        }}
      >
        {!isEditable ? (
          <>
            <p className="text-sm" data-testid="admin-edit-not-editable">
              {base.deletedAt ? (
                translateApiError('FINANCE_TRANSACTION_DELETED_RESTORE_FIRST', undefined)
              ) : base.payoutRequestId ? (
                <Trans>Транзакцію не можна редагувати: вона прив’язана до заявки на виплату.</Trans>
              ) : (
                <Trans>
                  Суму виплати підтверджено виконаним переказом. Для виправлення створіть
                  сторнувальну транзакцію.
                </Trans>
              )}
            </p>
            <TransactionFacts
              tx={base}
              rates={undefined}
              isRatePending={false}
              isPending={false}
              privileged
            />
          </>
        ) : (
          <>
            <div className="space-y-2">
              <AmountCurrencyInput
                variant="hero"
                amount={form.amount}
                currency={form.currency}
                onAmountChange={(amount) => patch({ amount })}
                onCurrencyChange={(currency) => patch({ currency })}
                disableCurrency={isPaidRow}
                disableAmount={amountLockReason !== null}
                error={errors.of('amount')}
              />
              {amountLockReason !== null && (
                <p className={NOTE} data-testid="admin-edit-locked-amount-note">
                  {cascadeBlockedReasonMessage(amountLockReason)}
                </p>
              )}
              {isPaidRow && (
                <p className={NOTE} data-testid="admin-edit-locked-currency-note">
                  {translateApiError(PAID_ROW_LOCKED_FIELD_ERROR_CODES.CURRENCY, undefined)}
                </p>
              )}
            </div>

            {cascade.cascadePanelEngaged && (
              <CascadeImpactPanel
                tx={base}
                preview={preview}
                isLoading={
                  cascade.previewIsRecomputing ||
                  (cascade.liveAmountNeedsPreview && !cascade.shouldPreview)
                }
                errorMessage={cascade.previewErrorMessage}
                onRetry={() => {
                  setRefreshed(failure)
                  cascade.refetchPreview()
                }}
                staleMessage={staleMessage}
                isSaveBlocked={cascade.cascadeSaveBlockedByData}
                onRestore={() => patch({ amount: amountFieldText(base.amount) })}
              />
            )}

            <TxDateField
              value={form.txDate}
              stored={storedTxDate(base)}
              reason={form.dateReason}
              onChange={(txDate) => patch({ txDate })}
              onReasonChange={(dateReason) => patch({ dateReason })}
              required={isReasonRequired}
              invalid={reasonError !== undefined}
              errorMessage={reasonError}
              dateError={write?.form.txDate === form.txDate ? dateRefusal(failure) : undefined}
              locked={base.isDateLocked === true}
            />

            {base.type === 'EXPENSE' && (
              <ExpenseCategoryField
                category={form.category}
                setCategory={(category) => patch({ category })}
                error={errors.of('category')}
                idPrefix="admin-edit"
              />
            )}

            {base.type === 'SALARY' && (
              <div className="space-y-1.5">
                <Label htmlFor="admin-edit-salary-month" className={FIELD_LABEL}>
                  <Trans>Місяць</Trans>
                </Label>
                <MonthPickerField
                  id="admin-edit-salary-month"
                  value={form.salaryMonth}
                  onChange={(salaryMonth) => patch({ salaryMonth })}
                  disabled={isPaidRow}
                  triggerClassName="h-12 bg-secondary/40 text-base"
                  aria-describedby={isPaidRow ? 'admin-edit-salary-month-note' : undefined}
                  data-testid="admin-edit-salary-month"
                />
                {isPaidRow && (
                  <p
                    id="admin-edit-salary-month-note"
                    className={NOTE}
                    data-testid="admin-edit-locked-salary-month-note"
                  >
                    {translateApiError(PAID_ROW_LOCKED_FIELD_ERROR_CODES.SALARY_MONTH, undefined)}
                  </p>
                )}
              </div>
            )}

            {RECEIPT_TYPES.includes(base.type) && (
              <EditReceipt
                tx={base}
                receipt={form.receipt}
                onChange={(receipt) => patch({ receipt })}
                isExplorerOnly={false}
                isRemovable
                error={errors.of('receipt')}
              />
            )}

            <EditNotes value={form.notes} onChange={(notes) => patch({ notes })} />
          </>
        )}
      </EditSheet>
      <MoneyEditConfirm
        open={open && !!asked}
        tx={base}
        was={was}
        name={base.notes || i18n._(typeLabelMessage(base.type))}
        amount={parseStrictAmount(form.amount)}
        currency={form.currency}
        onBack={() => {
          setConfirming(null)
          // The form was filled from a row that is no more: the same way out as every other conflict.
          if (asked && was && isRowChanged(base, was))
            void state.send(asked, () => Promise.reject(new RowChangedError()))
        }}
        onSave={() => {
          setConfirming(null)
          save(asked!)
        }}
      />
    </>
  )
}
