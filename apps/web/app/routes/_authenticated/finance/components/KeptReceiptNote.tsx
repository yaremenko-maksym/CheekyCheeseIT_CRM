import { Trans } from '@lingui/react/macro'

/**
 * Fix round 7 (owner decision 2026-12-08): shown in place of the receipt input when the server marks
 * a MANAGER's row `payKeepsReceipt`: the receipt already on it (one he did not bind) stays, so his
 * pay or settle sends none. It names nothing about that receipt (D-RECEIPT).
 */
export function KeptReceiptNote({ testId }: { testId: string }) {
  return (
    <p className="text-xs text-muted-foreground" data-testid={testId}>
      <Trans>Чек уже додано — він залишиться без змін. Новий додавати не потрібно.</Trans>
    </p>
  )
}
