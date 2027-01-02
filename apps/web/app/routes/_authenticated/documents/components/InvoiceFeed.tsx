import { useRef } from 'react'
import { Trans } from '@lingui/react/macro'
import type { InvoiceListItem } from '@crm/shared'
import { InvoiceCard } from '@/components/invoices/invoice-card'
import { Button } from '@/components/ui/button'
import { PAGE_SIZE } from '../documents-list'

/** The MANAGER's invoice tab: invoice cards from `GET /invoices`, the same on every width. */
export function InvoiceFeed({
  invoices,
  shown,
  onShowMore,
  onOpen,
}: {
  invoices: InvoiceListItem[]
  shown: number
  onShowMore: () => void
  onOpen: (transactionId: string) => void
}) {
  const feed = useRef<HTMLDivElement>(null)
  const next = Math.min(PAGE_SIZE, invoices.length - shown)
  return (
    <div className="flex flex-col gap-3 p-4">
      <div ref={feed} data-testid="documents-invoice-feed" className="flex flex-col gap-2">
        {invoices.slice(0, shown).map((invoice) => (
          <InvoiceCard key={invoice.transactionId} invoice={invoice} onOpen={onOpen} />
        ))}
      </div>
      {next > 0 ? (
        <Button
          type="button"
          variant="secondary"
          className="h-11 self-center px-5 tabular-nums"
          onClick={() => {
            // The last card on the screen keeps the reader's place when this button moves or goes.
            const cards = feed.current!.querySelectorAll<HTMLElement>('[role="button"]')
            cards[shown - 1]!.focus({ preventScroll: true })
            onShowMore()
          }}
        >
          <Trans>Показати ще {next}</Trans>
        </Button>
      ) : null}
    </div>
  )
}
