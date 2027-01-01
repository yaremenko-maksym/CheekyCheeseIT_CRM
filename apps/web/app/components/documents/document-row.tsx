/**
 * DocumentRow — compact list-view row for /documents?view=list.
 *
 * Renders a single document as a horizontal row with:
 *   - category icon + filename (truncated)
 *   - size · relative date · uploader name
 *   - badge slot (pending-signature amber badge when applicable)
 *   - action buttons: download, soft-delete (owner/ADMIN), restore / hard-delete (ADMIN)
 *
 * Intentionally mirrors the layout conventions of DocumentCard but in a
 * compact horizontal form, so switching between views doesn't disorient the
 * user. RECEIPT/INVOICE deletion rules are identical to DocumentCard.
 */
import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  Download,
  FileSignature,
  FileText,
  Receipt as ReceiptIcon,
  RotateCcw,
  Trash,
  Trash2,
  UserCircle2,
} from 'lucide-react'
import { formatDate, formatRelativeTime } from '@crm/shared'
import type { Document, SessionUser } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ProfileNameLink } from '@/components/users/ProfileNameLink'
import { DocumentStatusBadge } from './document-status-badge'
import {
  DELETE_CONFIRM_MESSAGES,
  DELETE_UNAVAILABLE_MESSAGES,
  DOCUMENT_STATUS_MESSAGES,
} from './document-labels'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { useLocale } from '@/lib/i18n'
import { formatBytes } from '@/lib/format-bytes'
import { useDeleteDocument, useHardDeleteDocument, useRestoreDocument } from '@/hooks/use-documents'
import { useDocumentDownload } from '@/hooks/use-document-download'
import { getDocumentDisplayName } from './document-display-name'

interface DocumentRowProps {
  doc: Document
  viewer: SessionUser
  onOpen?: ((doc: Document) => void) | undefined
}

const CATEGORY_ICON_MAP: Partial<Record<string, typeof FileText>> = {
  RECEIPT: ReceiptIcon,
  INVOICE: FileSignature,
}

export function DocumentRow({ doc, viewer, onOpen }: DocumentRowProps) {
  const locale = useLocale()
  const { t, i18n } = useLingui()
  const [confirmSoftDelete, setConfirmSoftDelete] = useState(false)
  const [confirmHardDelete, setConfirmHardDelete] = useState(false)

  const softDelete = useDeleteDocument()
  const restore = useRestoreDocument()
  const hardDelete = useHardDeleteDocument()

  const isDeleted = doc.deletedAt !== null
  const isReceipt = doc.category === 'RECEIPT'
  const isInvoice = doc.category === 'INVOICE'
  // An employee contract is listed under the contract's own id, which /documents/:id does not
  // know: archive, restore and permanent delete would always answer 404.
  const isContractVirtual = doc.source === 'employee_contract'
  const isOwner = viewer.id === doc.ownerId
  const isAdmin = viewer.role === 'ADMIN'

  const canSoftDelete =
    !isDeleted && !isReceipt && !isInvoice && !isContractVirtual && (isOwner || isAdmin)
  const canRestore = isDeleted && isAdmin && !isContractVirtual
  const canHardDelete = canRestore && !doc.heldByTransaction

  const uploaderLabel = doc.uploadedByDisplayName ?? t`Видалений користувач`
  const displayName = getDocumentDisplayName(i18n, doc)
  const { download, isDownloading } = useDocumentDownload(doc, displayName)

  const Icon = CATEGORY_ICON_MAP[doc.category] ?? FileText

  const relativeDate = formatRelativeTime(doc.createdAt, locale)

  return (
    <div
      data-testid="document-row"
      data-doc-id={doc.id}
      className={cn(
        'flex items-center gap-3 max-sm:flex-wrap rounded-lg border border-border bg-card px-4 py-3 transition hover:bg-muted/40',
        isDeleted && 'opacity-50',
      )}
    >
      {/* Category icon */}
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Icon className="h-4 w-4" />
      </div>

      {/* Filename + meta. On a phone it takes the rest of the first line (the icon and its gap are
          3rem), so the badges and the actions wrap to a second line instead of covering it. */}
      <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-3rem)]">
        <button
          type="button"
          onClick={() => onOpen?.(doc)}
          className="line-clamp-1 max-w-full text-left text-sm font-medium hover:underline focus:outline-none focus-visible:underline"
          title={displayName}
          data-testid="document-row-title"
        >
          {displayName}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{doc.sizeBytes > 0 ? formatBytes(doc.sizeBytes, locale) : '—'}</span>
          <span aria-hidden="true">·</span>
          <span title={formatDate(doc.createdAt, locale, 'dateTimeWithYear')}>{relativeDate}</span>
          <span aria-hidden="true">·</span>
          <span className="flex items-center gap-1">
            <UserCircle2 className="h-3 w-3" />
            <ProfileNameLink
              userId={doc.uploadedBy}
              viewerRole={viewer.role}
              className="hover:text-foreground hover:underline focus:outline-none"
              testId="document-row-uploader-link"
            >
              {uploaderLabel}
            </ProfileNameLink>
          </span>
        </div>
      </div>

      {/* Badges */}
      <div className="flex shrink-0 items-center gap-2">
        {isDeleted ? (
          <Badge variant="secondary" className="bg-muted-foreground/15 text-foreground">
            {i18n._(DOCUMENT_STATUS_MESSAGES.ARCHIVED)}
          </Badge>
        ) : null}
        {/* PR-2: unified status badge (supersedes invoicePendingSignature). */}
        {doc.statusBadge ? (
          <DocumentStatusBadge badge={doc.statusBadge} data-testid="document-row-status-badge" />
        ) : null}
        {/* Back-compat: render amber badge for pre-PR-2 rows that still carry
            invoicePendingSignature but no statusBadge. */}
        {!doc.statusBadge && doc.invoicePendingSignature ? (
          <Badge
            className="border-amber-500/30 bg-amber-500/20 text-amber-300"
            data-testid="document-row-pending-signature"
          >
            {i18n._(DOCUMENT_STATUS_MESSAGES.AWAITING_SIGNATURE)}
          </Badge>
        ) : null}
      </div>

      {/* Actions */}
      <div className="flex shrink-0 items-center gap-1 max-sm:ml-auto">
        {!isDeleted ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void download()}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            aria-disabled={isDownloading || undefined}
            data-testid="document-row-download"
            data-track="document-download"
            aria-label={t`Завантажити`}
          >
            <Download className="h-4 w-4" />
          </Button>
        ) : null}

        {canSoftDelete ? (
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-destructive"
            onClick={() => setConfirmSoftDelete(true)}
            data-testid="document-row-delete"
            aria-label={t`Видалити`}
          >
            <Trash className="h-4 w-4" />
          </Button>
        ) : null}

        {(isReceipt || isInvoice) && !isDeleted ? (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled
                    className="text-muted-foreground"
                    aria-label={i18n._(
                      isReceipt
                        ? DELETE_UNAVAILABLE_MESSAGES.RECEIPT
                        : DELETE_UNAVAILABLE_MESSAGES.INVOICE,
                    )}
                  >
                    <Trash className="h-4 w-4" />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {i18n._(
                  isReceipt
                    ? DELETE_UNAVAILABLE_MESSAGES.RECEIPT
                    : DELETE_UNAVAILABLE_MESSAGES.INVOICE,
                )}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : null}

        {canRestore ? (
          <Button
            size="sm"
            variant="outline"
            className="max-lg:min-h-11 max-lg:min-w-11"
            onClick={() => restore.mutate(doc.id)}
            disabled={restore.isPending}
            data-testid="document-row-restore"
            aria-label={t`Відновити`}
          >
            <RotateCcw className="h-4 w-4" />
          </Button>
        ) : null}

        {canHardDelete ? (
          <Button
            size="sm"
            variant="destructive"
            className="max-lg:min-h-11 max-lg:min-w-11"
            onClick={() => setConfirmHardDelete(true)}
            disabled={hardDelete.isPending}
            data-testid="document-row-hard-delete"
            aria-label={t`Видалити назавжди`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        ) : null}
      </div>

      {/* Soft delete confirm */}
      <AlertDialog open={confirmSoftDelete} onOpenChange={setConfirmSoftDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Перенести в архів?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {i18n._(DELETE_CONFIRM_MESSAGES.ARCHIVE_BODY)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Trans>Скасувати</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                softDelete.mutate(doc.id)
                setConfirmSoftDelete(false)
              }}
            >
              <Trans>Перенести в архів</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Hard delete confirm — ADMIN only */}
      <AlertDialog open={confirmHardDelete} onOpenChange={setConfirmHardDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Видалити назавжди?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {i18n._(DELETE_CONFIRM_MESSAGES.PERMANENT_BODY)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Trans>Скасувати</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                hardDelete.mutate(doc.id)
                setConfirmHardDelete(false)
              }}
            >
              <Trans>Видалити назавжди</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
