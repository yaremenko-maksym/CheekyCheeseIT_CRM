/**
 * Public invoice verification route — `/invoice/v/:transactionId`.
 *
 * Flat-route dot notation puts it outside `_authenticated` (no AuthProvider,
 * no login redirect, no CRM shell) but still under the root `I18nProvider`.
 * The page itself lives in `components/public-invoice/PublicInvoicePage.tsx`.
 */
import { createFileRoute } from '@tanstack/react-router'
import { PublicInvoicePage } from '@/components/public-invoice/PublicInvoicePage'

export const Route = createFileRoute('/invoice/v/$transactionId')({
  component: PublicVerifyRoute,
})

function PublicVerifyRoute() {
  const { transactionId } = Route.useParams()
  return <PublicInvoicePage transactionId={transactionId} />
}
