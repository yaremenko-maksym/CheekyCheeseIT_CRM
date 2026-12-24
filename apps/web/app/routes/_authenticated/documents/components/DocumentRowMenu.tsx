import { Download, Ellipsis, Eye, RotateCcw, Trash2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Document } from '@crm/shared'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useDocumentDownload } from '@/hooks/use-document-download'
import { cn } from '@/lib/utils'
import type { DocumentRowActions } from '../row-actions'

/** What a row, its menu and the preview can start on the page. */
export interface DocumentHandlers {
  onOpen: (doc: Document) => void
  onDelete: (doc: Document) => void
  onRestore: (doc: Document) => void
  onHardDelete: (doc: Document) => void
  /** Its delete, restore or hard delete has no answer yet: no other one may start. */
  isBusy: (doc: Document) => boolean
}

// Stryker disable next-line StringLiteral: item height only; happy-dom computes no layout
const ITEM = 'min-h-9 px-3 pointer-coarse:min-h-11 pointer-coarse:text-base'
// Stryker disable next-line StringLiteral: a colour class, which no unit test can see
const DANGER_ITEM = cn(ITEM, 'text-destructive focus:text-destructive')

export function DocumentRowMenu({
  doc,
  actions,
  handlers,
  className,
}: {
  doc: Document
  actions: DocumentRowActions
  handlers: DocumentHandlers
  className?: string
}) {
  const { t, i18n } = useLingui()
  const name = getDocumentDisplayName(i18n, doc)
  const busy = handlers.isBusy(doc)
  // Here and not in the item: the menu closes on the press, and the download goes on.
  const { download, isDownloading } = useDocumentDownload(doc, name)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="document-row-menu"
          aria-label={t`Дії: ${name}`}
          className={cn(
            // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
            'relative z-[1] flex items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent',
            className,
          )}
        >
          <Ellipsis aria-hidden className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem
          data-testid="document-row-view"
          className={ITEM}
          onSelect={() => handlers.onOpen(doc)}
        >
          <Eye aria-hidden />
          <Trans>Переглянути</Trans>
        </DropdownMenuItem>
        {actions.download ? (
          <DropdownMenuItem
            data-testid="document-row-download"
            data-track="document-download"
            className={ITEM}
            disabled={isDownloading}
            onSelect={() => void download()}
          >
            <Download aria-hidden />
            <Trans>Завантажити</Trans>
          </DropdownMenuItem>
        ) : null}
        {actions.remove ? (
          <DropdownMenuItem
            data-testid="document-row-delete"
            className={DANGER_ITEM}
            disabled={busy}
            onSelect={() => handlers.onDelete(doc)}
          >
            <Trash2 aria-hidden />
            <Trans>Видалити</Trans>
          </DropdownMenuItem>
        ) : null}
        {actions.restore ? (
          <DropdownMenuItem
            data-testid="document-row-restore"
            className={ITEM}
            disabled={busy}
            onSelect={() => handlers.onRestore(doc)}
          >
            <RotateCcw aria-hidden />
            <Trans>Відновити</Trans>
          </DropdownMenuItem>
        ) : null}
        {actions.hardDelete ? (
          <DropdownMenuItem
            data-testid="document-row-hard-delete"
            className={DANGER_ITEM}
            disabled={busy}
            onSelect={() => handlers.onHardDelete(doc)}
          >
            <Trash2 aria-hidden />
            <Trans>Видалити назавжди</Trans>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
