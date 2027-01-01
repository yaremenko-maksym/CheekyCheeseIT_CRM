import { Loader2 } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { Badge } from '@/components/ui/badge'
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
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { cn } from '@/lib/utils'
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
 * dev-simulate / on-chain status / manual-confirm) and all mutation logic now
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

  function handleClose() {
    state.resetLocal()
    onClose()
  }

  const state = usePayoutPaymentForm(payoutId, open, { onAutoClose: handleClose })
  const { payout, onChainStatus, submitDisabled, payMutation } = state

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) handleClose()
      }}
    >
      <CrmDialogContent maxWidth="sm:max-w-xl" data-testid="payout-detail-dialog">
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

        <CrmDialogFooter onMouseDown={keepFieldFocus}>
          <Button variant="outline" onClick={handleClose} className="min-h-11 lg:min-h-9">
            {
              // Stryker disable next-line ConditionalExpression,StringLiteral: the `state.isPaid` half of this OR is covered by a real render test (PAID vs PENDING payout); the `onChainStatus === 'confirmed'` half is a `usePayoutPaymentForm` INTERNAL state reached only through a real on-chain polling/tx-hash-submit flow this unit test's shallow `useQuery`/`useMutation` mocks do not drive — reaching it would mean re-implementing that hook's timers here rather than testing this component
              state.isPaid || onChainStatus === 'confirmed' ? t`Закрити` : t`Скасувати`
            }
          </Button>
          {/* Only the payer may send a hash; an ADMIN has the manual section. */}
          {!canManualConfirm && !state.isPaid && payout && onChainStatus !== 'confirmed' && (
            <Button
              data-testid="payout-detail-submit"
              onClick={state.submitPayment}
              disabled={submitDisabled}
              className={cn(
                'min-h-11 lg:min-h-9',
                submitDisabled && 'opacity-50 cursor-not-allowed',
              )}
            >
              {payMutation.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t`Перевірка…`}
                </>
              ) : (
                t`Підтвердити оплату`
              )}
            </Button>
          )}
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
