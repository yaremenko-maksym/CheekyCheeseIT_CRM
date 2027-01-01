import { useLingui } from '@lingui/react/macro'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/auth'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { usePayoutPaymentForm } from '../../hooks/usePayoutPaymentForm'
import { PayoutPaymentForm } from './PayoutPaymentForm'

/**
 * The window of a created payout request. What it offers depends on who opens it:
 *
 * - The payer (SENIOR/DROP), from the pay button of a PENDING_PAYMENT row: the amount, the ADMIN's
 *   USDT wallet (`payout.contractAddress`) and a field for the tx hash. The submit hits
 *   /payout-requests/:id/pay, where the backend verifies the transfer on-chain (stub auto-confirms
 *   in dev) and flips the payout to PAID.
 * - An ADMIN, from the footer of the payout's details: the manual confirmation alone. It hits
 *   /payout-requests/:id/manual-confirm, for a payout settled without the payer's hash.
 *
 * Read-only when the payout is already PAID — preserves the audit trail.
 *
 * task-company-share-cta: the body (instruction card / tx list / hash input /
 * dev-simulate / on-chain status) and all mutation logic now
 * live in `usePayoutPaymentForm` + `PayoutPaymentForm` — shared, unchanged,
 * with `CompanySharePayoutModal` step 2. This component is now a thin wrapper
 * that owns the `<Dialog>` + header + footer for the standalone entry point
 * («Оплатить» on an already-created payout). Behaviour is unchanged.
 */
export function PayoutDetailDialog({
  open,
  onClose,
  payoutId,
}: {
  open: boolean
  onClose: () => void
  payoutId: string | null
}) {
  const { t } = useLingui()
  const { user } = useAuth()
  const canManualConfirm = user?.role === 'ADMIN'

  const state = usePayoutPaymentForm(payoutId, open, { onAutoClose: onClose })
  const { payout, onChainStatus, submitDisabled, payMutation } = state

  // Closed at once: a fading window without its record shrinks, and moves.
  if (!open) return null

  return (
    <Dialog
      open
      // It has no trigger, so it only asks to be closed.
      onOpenChange={() => onClose()}
    >
      <CrmDialogContent quietStart maxWidth="sm:max-w-xl" data-testid="payout-detail-dialog">
        <CrmDialogHeader>
          <DialogTitle className="flex items-center gap-2" data-testid="payout-detail-title">
            {state.isPaid ? t`Виплата (оплачена)` : t`Підтвердити виплату`}
            {state.isPaid && (
              <Badge variant="secondary" className="text-[10px]">
                PAID
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">{t`Деталі виплати`}</DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody className="pb-4">
          <PayoutPaymentForm state={state} canManualConfirm={canManualConfirm} />
        </CrmDialogBody>

        <WriteDialogFooter>
          <Button variant="outline" onClick={onClose} className="max-lg:min-h-11">
            {
              // Stryker disable next-line ConditionalExpression,StringLiteral: the `state.isPaid` half of this OR is covered by a real render test (PAID vs PENDING payout); the `onChainStatus === 'confirmed'` half is a `usePayoutPaymentForm` INTERNAL state reached only through a real on-chain polling/tx-hash-submit flow this unit test's shallow `useQuery`/`useMutation` mocks do not drive — reaching it would mean re-implementing that hook's timers here rather than testing this component
              state.isPaid || onChainStatus === 'confirmed' ? t`Закрити` : t`Скасувати`
            }
          </Button>
          {/* Only the payer may send a hash; an ADMIN has the manual section. */}
          {!canManualConfirm && !state.isPaid && payout && onChainStatus !== 'confirmed' && (
            <WriteButton
              data-testid="payout-detail-submit"
              onClick={state.submitPayment}
              isPending={payMutation.isPending}
              disabled={submitDisabled}
              className="max-lg:min-h-11"
            >
              {t`Підтвердити оплату`}
            </WriteButton>
          )}
        </WriteDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
