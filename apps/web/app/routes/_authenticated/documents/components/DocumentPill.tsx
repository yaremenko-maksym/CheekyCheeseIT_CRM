import { useLingui } from '@lingui/react/macro'
import type { Document } from '@crm/shared'
import { DocumentStatusBadge } from '@/components/documents/document-status-badge'
import { Badge } from '@/components/ui/badge'

// Stryker disable next-line StringLiteral: size only; happy-dom computes no layout
const SIZE = 'h-[18px] shrink-0 whitespace-nowrap rounded px-1.5 py-0 text-[11px] font-medium'

/** The state of a document, 18 px high: deleted first, then its own status, or nothing. */
export function DocumentPill({ doc }: { doc: Document }) {
  const { t } = useLingui()
  if (doc.deletedAt !== null) {
    return (
      <Badge
        data-testid="document-deleted-badge"
        // Stryker disable next-line StringLiteral: colour only; the word carries the state
        className={`${SIZE} border-destructive/40 bg-destructive/15 text-red-300`}
      >
        {t`Видалено`}
      </Badge>
    )
  }
  // Rows older than `statusBadge` still carry the invoice flag alone.
  const badge =
    doc.statusBadge ??
    (doc.invoicePendingSignature ? ({ kind: 'invoice', state: 'ready' } as const) : null)
  return badge ? <DocumentStatusBadge badge={badge} className={SIZE} /> : null
}
