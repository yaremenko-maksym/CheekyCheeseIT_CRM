import { useState, type Ref } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto, UpdateSeniorIncomeDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { useViewer } from './edit/use-viewer'
import { parseStrictAmount } from '@/lib/utils'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { financeApi } from '../../api'
import { typeLabelMessage } from '../../constants'
import { isMoneyEdit, seniorEditRequest } from '../../edit-request'
import type { LeaveSheet } from './CreateTransactionDialog'
import { TransactionFacts } from './detail-facts'
import { FIELD_LABEL } from './create-transaction/shared'
import { EditNotes } from './edit/EditNotes'
import { useFailureText } from './edit/EditOutcomeAlert'
import { EditReceipt } from './edit/EditReceipt'
import { EditSession } from './edit/EditSession'
import { EditSheet } from './edit/EditSheet'
import { MoneyEditConfirm } from './edit/MoneyEditConfirm'
import { rowMoney } from './edit/edit-saved'
import { useCommonErrors, useEditErrors } from './edit/use-edit-errors'
import { useEditForm } from './edit/use-edit-form'

interface EditSeniorIncomeDialogProps {
  tx: TransactionDto | null
  onClose: () => void
  leaveRef?: Ref<LeaveSheet> | undefined
}

export function EditSeniorIncomeDialog({ tx, ...rest }: EditSeniorIncomeDialogProps) {
  return (
    <EditSession tx={tx}>
      {(row, open) => <SeniorEditForm tx={row} open={open} {...rest} />}
    </EditSession>
  )
}

function SeniorEditForm({
  tx,
  open,
  onClose,
  leaveRef,
}: EditSeniorIncomeDialogProps & { tx: TransactionDto; open: boolean }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const viewer = useViewer()
  const failureText = useFailureText()
  const state = useEditForm({ kind: 'senior', tx, open, onClose })
  const { base, form, write, patch } = state
  const errors = useEditErrors(form, useCommonErrors(base, form))
  const [confirming, setConfirming] = useState<UpdateSeniorIncomeDto | null>(null)
  const isEditable = base.status === 'REJECTED'

  const save = (request: UpdateSeniorIncomeDto) =>
    void state.send(request, () => financeApi.updateSeniorIncome(base.id, request))

  return (
    <>
      <EditSheet
        open={open}
        onClose={onClose}
        leaveRef={leaveRef}
        state={state}
        testId="edit-senior-income"
        title={<Trans>Виправити дохід</Trans>}
        description={
          <span className="flex flex-wrap gap-x-3">
            <span>{i18n._(typeLabelMessage(base.type))}</span>
            <span>
              <Trans>було {rowMoney(base, viewer, locale)}</Trans>
            </span>
          </span>
        }
        submit={
          isEditable
            ? { label: <Trans>Зберегти й надіслати</Trans>, testId: 'edit-senior-income-resubmit' }
            : null
        }
        failure={write?.phase === 'failed' ? failureText(write.error) : null}
        errors={errors}
        onSubmit={() => {
          const request = seniorEditRequest(base, form)
          if (isMoneyEdit(request)) setConfirming(request)
          else save(request)
        }}
      >
        {!isEditable ? (
          <>
            <p className="text-sm" data-testid="edit-senior-income-not-editable">
              <Trans>Редагувати можна лише відхилені транзакції</Trans>
            </p>
            <TransactionFacts
              tx={base}
              rates={undefined}
              isRatePending={false}
              // Stryker disable next-line BooleanLiteral: only a payout waits for its request, and this row is an income.
              isPending={false}
              privileged={false}
            />
          </>
        ) : (
          <>
            <div
              className="space-y-1 rounded-2xl border border-destructive/50 bg-destructive/15 p-3.5 text-sm"
              data-testid="edit-senior-income-rejection-panel"
            >
              <p>
                <Trans>Дохід відхилено. Після збереження він знову піде на валідацію.</Trans>
              </p>
              {base.rejectionReason && (
                <p className="[overflow-wrap:anywhere]">
                  <Trans>Причина відмови:</Trans>{' '}
                  <span data-testid="edit-senior-income-rejection-reason">
                    {base.rejectionReason}
                  </span>
                </p>
              )}
            </div>
            <AmountCurrencyInput
              variant="hero"
              amount={form.amount}
              currency={form.currency}
              onAmountChange={(amount) => patch({ amount })}
              onCurrencyChange={(currency) => patch({ currency })}
              error={errors.of('amount')}
            />
            {base.projectName && (
              <div className="space-y-1">
                <p className={FIELD_LABEL}>
                  <Trans>Проєкт</Trans>
                </p>
                <p className="text-base [overflow-wrap:anywhere]">{base.projectName}</p>
              </div>
            )}
            <EditReceipt
              tx={base}
              receipt={form.receipt}
              onChange={(receipt) => patch({ receipt })}
              isExplorerOnly={false}
              isRemovable
              error={errors.of('receipt')}
            />
            <EditNotes value={form.notes} onChange={(notes) => patch({ notes })} />
          </>
        )}
      </EditSheet>
      <MoneyEditConfirm
        open={open && confirming !== null}
        tx={base}
        name={base.notes || i18n._(typeLabelMessage(base.type))}
        amount={parseStrictAmount(form.amount)}
        currency={form.currency}
        onBack={() => setConfirming(null)}
        onSave={() => {
          setConfirming(null)
          save(confirming!)
        }}
      />
    </>
  )
}
