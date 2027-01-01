/**
 * DocumentDetailDialog — modal viewer for a single document.
 *
 * Shows a larger preview (image or PDF inline), full metadata
 * (original filename, size, MIME, uploaded by, date, project link when
 * applicable), and a row of actions (download, delete, restore /
 * delete permanently for ADMIN, close). Triggered by clicking the
 * preview area or filename on a DocumentCard. All copy is uk/en via Lingui;
 * categories, the archived badge and the delete confirmations come from the
 * `document-labels.ts` hub.
 *
 * PDF rendering (Task: documents-pdf-preview):
 *   - Загружает presigned URL один раз через useDocumentBlob.
 *   - Превью = <iframe src={blobUrl}> через PdfPreview.
 *   - «Скачать» = <a href={blobUrl} download> — 0 повторных запросов к S3.
 *   - Для виртуальных контрактов (source='employee_contract'):
 *     использует fetchContractPdfBlob (same-origin /api/users/:id/contract/pdf).
 *
 * Variant 3 hybrid filenames: shows `doc.originalName` (cyrillic /
 * unicode preserved) prominently, with the sanitized `doc.name`
 * displayed in a smaller secondary line so power users can see what
 * actually lives in S3 / on disk after download.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import {
  Calendar,
  Download,
  FileText,
  PenLine,
  RotateCcw,
  Trash,
  Trash2,
  UserCircle2,
  FolderOpen,
  HardDrive,
  FileType,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { DOCUMENT_MIME_WHITELIST, formatDate, formatRelativeTime } from '@crm/shared'
import type { Document, ProjectDetailDto, SessionUser } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogTitle,
} from '@/components/ui/crm-dialog'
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
import { OUTLINE_DESTRUCTIVE } from '@/components/ui/outline-destructive'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { formatBytes } from '@/lib/format-bytes'
import { ProfileNameLink } from '@/components/users/ProfileNameLink'
import { useDeleteDocument, useHardDeleteDocument, useRestoreDocument } from '@/hooks/use-documents'
import { saveBlobUrl, useDocumentDownload } from '@/hooks/use-document-download'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useDocumentBlob } from '@/hooks/use-document-blob'
import { useRetryWhenOnline } from '@/hooks/use-retry-when-online'
import { fetchContractPdfBlob } from '@/components/user-profile/contract/useEmployeeContract'
import { DocumentImage } from './document-image'
import { getDocumentDisplayName } from './document-display-name'
import { PdfPreview } from './pdf-preview'
import {
  ARCHIVED_FILE_MESSAGE,
  CATEGORY_LABEL_MESSAGES,
  DELETE_CONFIRM_MESSAGES,
  DOCUMENT_STATUS_MESSAGES,
} from './document-labels'

interface DocumentDetailDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  doc: Document | null
  viewer: SessionUser
}

/**
 * Human-readable «Format» row (COPY-M-docs-10): the raw MIME
 * (`application/vnd.openxml…`) was printed as the value. The raw string now
 * lives only in the row's `title`, for whoever needs it.
 */
const FORMAT_MESSAGES = {
  'application/pdf': msg`PDF`,
  'image/jpeg': msg`Зображення JPEG`,
  'image/png': msg`Зображення PNG`,
  'image/webp': msg`Зображення WebP`,
  'image/heic': msg`Зображення HEIC`,
} satisfies Record<(typeof DOCUMENT_MIME_WHITELIST)[number], MessageDescriptor>

/** Anything outside the upload whitelist (legacy rows) — still not a raw MIME. */
const FORMAT_OTHER = msg`Інший формат`

function formatMessageFor(mimeType: string): MessageDescriptor {
  return (
    (FORMAT_MESSAGES as Record<string, MessageDescriptor | undefined>)[mimeType] ?? FORMAT_OTHER
  )
}

// ---------------------------------------------------------------------------
// Contract blob hook (for employee_contract virtual docs)
// ---------------------------------------------------------------------------

/**
 * Загружает PDF контракта через same-origin API (/api/users/:id/contract/pdf).
 * Не кешируется в SW (no-store). Revoke при закрытии.
 */
export function useContractBlob(userId: string | undefined, open: boolean) {
  // `blobUrl: null`: it did not load.
  const [result, setResult] = useState<{ userId: string; blobUrl: string | null } | null>(null)
  const attempt = useRetryWhenOnline(result !== null && result.blobUrl === null)

  useEffect(() => {
    if (!open || !userId) return
    const controller = new AbortController()
    let revokeBlob: (() => void) | undefined
    fetchContractPdfBlob(userId, controller.signal).then(
      ({ blobUrl, revoke }) => {
        if (controller.signal.aborted) return revoke()
        revokeBlob = revoke
        setResult({ userId, blobUrl })
      },
      () => {
        if (!controller.signal.aborted) setResult({ userId, blobUrl: null })
      },
    )
    return () => {
      controller.abort()
      revokeBlob?.()
      setResult(null)
    }
  }, [open, userId, attempt])

  // The render that brings another person still holds the result of the one before.
  const own = result?.userId === userId ? result : null
  return {
    blobUrl: own?.blobUrl ?? null,
    isLoading: own === null,
    hasError: own !== null && own.blobUrl === null,
  }
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function DocumentDetailDialog({
  open,
  onOpenChange,
  doc,
  viewer,
}: DocumentDetailDialogProps) {
  const locale = useLocale()
  const { t, i18n } = useLingui()
  const [confirmSoftDelete, setConfirmSoftDelete] = useState(false)
  const [confirmHardDelete, setConfirmHardDelete] = useState(false)

  // The opener keeps the row it was clicked with, so after a restore `doc` still says "archived".
  const [restoredDoc, setRestoredDoc] = useState<Document | null>(null)
  const isDeleted = doc?.deletedAt != null && doc !== restoredDoc
  const isReceipt = doc?.category === 'RECEIPT'
  const isInvoice = doc?.category === 'INVOICE'
  const isImage = doc?.mimeType.startsWith('image/') ?? false
  const isPdf = doc?.mimeType === 'application/pdf'
  const isContractVirtual = doc?.source === 'employee_contract'
  const isFileArchived = isDeleted && !isContractVirtual

  const isOwner = doc != null && viewer.id === doc.ownerId
  const isAdmin = viewer.role === 'ADMIN'

  // /documents/:id does not know the id of a virtual contract: these three would answer 404.
  const canSoftDelete =
    !isDeleted && !isReceipt && !isInvoice && !isContractVirtual && (isOwner || isAdmin)
  const canRestore = isDeleted && isAdmin && !isContractVirtual
  const canHardDelete = canRestore && !doc.heldByTransaction

  // Uploader display name is part of the document DTO (LEFT JOIN
  // performed server-side). Fall back to a neutral «deleted user» label when the field is
  // null (hard-deleted user / legacy row).
  const uploaderLabel = doc?.uploadedByDisplayName ?? t`Видалений користувач`

  // Project NAME for the «Project» row (COPY-M-docs-11: it used to print
  // `#<last 8 chars of the id>`). Same key + endpoint as the project page, so
  // the cache is shared; RBAC stays on the API. When the viewer can't read the
  // project (403/404) the row falls back to a generic link label (the visible text is never an id; the raw id lives only in the row's `title`, plan M-11).
  const projectId = doc?.projectId ?? null
  const projectQuery = useQuery({
    queryKey: ['projects', projectId],
    queryFn: () => api.get<ProjectDetailDto>(`/projects/${projectId}`).then((r) => r.data),
    enabled: open && projectId !== null,
    retry: false,
  })

  // Display name: original (cyrillic preserved) when available, else sanitized.
  // A virtual employee contract carries `nameKind` instead of prose and is
  // rendered in the viewer's locale (i18n server-text PR2).
  // Stryker disable next-line StringLiteral: the `''` arm is unreachable — hooks must
  // run before the `if (!doc) return null` guard below, so `doc` can be null here, but
  // the title is never rendered in that case; no test can observe the fallback value.
  const displayName = doc ? getDocumentDisplayName(i18n, doc) : ''

  // -------------------------------------------------------------------------
  // Blob loading — единый fetch для превью + скачивание
  // -------------------------------------------------------------------------

  // Для загруженных PDF/файлов — presigned S3 URL → blob (кешируется SW)
  const docBlob = useDocumentBlob(
    isContractVirtual ? null : doc?.id,
    open && !isContractVirtual && !isFileArchived && Boolean(doc),
    displayName,
  )

  // Для виртуальных контрактов — same-origin contract PDF (no-store, не кешируется)
  const contractBlob = useContractBlob(
    isContractVirtual ? doc?.ownerId : undefined,
    open && isContractVirtual && Boolean(doc),
  )

  // Активный blob (в зависимости от типа документа)
  const activeBlobUrl = isContractVirtual ? contractBlob.blobUrl : docBlob.blobUrl
  const activeBlobLoading = isContractVirtual ? contractBlob.isLoading : docBlob.isLoading
  const activeBlobError = isContractVirtual ? contractBlob.hasError : docBlob.hasError

  const { download, isDownloading } = useDocumentDownload(doc, displayName)

  const softDelete = useOneAtATime(useDeleteDocument())
  const restore = useOneAtATime(useRestoreDocument())
  const hardDelete = useOneAtATime(useHardDeleteDocument())

  // -------------------------------------------------------------------------
  // Download handler
  // -------------------------------------------------------------------------

  // The PDF that the preview already holds is saved without a request. Without one (the preview
  // failed) and for every other format the file is asked for again.
  function handleDownload() {
    if (isPreviewLoading) return
    if ((isPdf || isContractVirtual) && activeBlobUrl) saveBlobUrl(activeBlobUrl, displayName)
    else void download()
  }

  // The preview is still loading the same file.
  const isPreviewLoading = (isPdf || isContractVirtual) && activeBlobLoading && !activeBlobUrl

  if (!doc) return null

  // Plain derivation (not a hook), so it lives below the null guard.
  const relativeDate = formatRelativeTime(doc.createdAt, locale)

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        {/* PR #56 final UT (AC5): widened from sm:max-w-2xl to sm:max-w-4xl
            so the new 2-column layout (metadata left, large preview right)
            has room to breathe. On narrow viewports the grid collapses to
            a single column — metadata first, preview below. */}
        <CrmDialogContent quietStart maxWidth="sm:max-w-4xl">
          <CrmDialogHeader>
            <DialogTitle
              data-testid="document-detail-title"
              // On a phone this is the only place the whole file name can be read, so it wraps.
              className="max-sm:leading-snug max-sm:break-words sm:line-clamp-1"
              title={displayName}
            >
              {displayName}
            </DialogTitle>
            {/* Use div instead of DialogDescription to avoid <div>-in-<p> nesting warning (Badge renders <div>). */}
            <div
              id="document-detail-description"
              className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"
            >
              {isDeleted ? (
                <Badge variant="secondary" className="bg-muted-foreground/15">
                  {i18n._(DOCUMENT_STATUS_MESSAGES.ARCHIVED)}
                </Badge>
              ) : null}
              {isPdf ? (
                <Badge variant="secondary" className="bg-red-500/15 text-red-600">
                  PDF
                </Badge>
              ) : null}
              {isContractVirtual ? (
                <Badge variant="secondary" className="bg-blue-500/15 text-blue-600">
                  {i18n._(CATEGORY_LABEL_MESSAGES.CONTRACT)}
                </Badge>
              ) : null}
              {!isContractVirtual ? (
                <span>{i18n._(CATEGORY_LABEL_MESSAGES[doc.category])}</span>
              ) : null}
            </div>
          </CrmDialogHeader>

          <CrmDialogBody className="pb-4" data-testid="document-detail-body">
            {/* PR #56 final UT (AC5): 2-column split — metadata on the left
                (~40%), large preview on the right (~60%). Mirrors the layout
                used in TransactionDetailDialog for receipt previews so the
                two surfaces feel like the same component family. Collapses
                to a single column on mobile. */}
            <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
              {/* Metadata column */}
              <div className="flex flex-col gap-3 overflow-y-auto text-sm">
                <DetailRow
                  icon={UserCircle2}
                  label={t`Хто завантажив`}
                  value={
                    <ProfileNameLink
                      userId={doc.uploadedBy}
                      viewerRole={viewer.role}
                      className="text-primary hover:underline focus:outline-none focus-visible:underline"
                      testId="document-detail-uploader-link"
                    >
                      {uploaderLabel}
                    </ProfileNameLink>
                  }
                />
                <DetailRow
                  icon={Calendar}
                  label={t`Дата`}
                  value={relativeDate}
                  title={formatDate(doc.createdAt, locale, 'dateTimeWithYear')}
                />
                {doc.sizeBytes > 0 ? (
                  <DetailRow
                    icon={HardDrive}
                    label={t`Розмір`}
                    value={formatBytes(doc.sizeBytes, locale)}
                  />
                ) : null}
                <DetailRow
                  icon={FileType}
                  label={t`Формат`}
                  value={i18n._(formatMessageFor(doc.mimeType))}
                  title={doc.mimeType}
                />
                {/* AC5: «Имя файла» row deliberately removed — the title
                    already shows displayName (original cyrillic-preserved
                    name) and the S3 key is implementation detail. */}
                {doc.projectId ? (
                  <DetailRow
                    icon={FolderOpen}
                    label={t`Проєкт`}
                    value={
                      <Link
                        to="/projects/$projectId"
                        params={{ projectId: doc.projectId }}
                        className="text-primary hover:underline focus:outline-none focus-visible:underline"
                        title={doc.projectId}
                        data-testid="document-detail-project-link"
                      >
                        {projectQuery.data?.name ?? <Trans>Відкрити проєкт</Trans>}
                      </Link>
                    }
                  />
                ) : null}
                {isContractVirtual && doc.signedByName ? (
                  <DetailRow
                    icon={PenLine}
                    label={t`Підписант`}
                    value={
                      <span className="flex flex-col gap-0.5">
                        <span>{doc.signedByName}</span>
                        <span className="text-muted-foreground">CheekyCheeseIT</span>
                      </span>
                    }
                  />
                ) : null}
                {isContractVirtual && doc.signedAt ? (
                  <DetailRow
                    icon={Calendar}
                    label={t`Дата підписання`}
                    value={formatDate(doc.signedAt, locale, 'long')}
                    title={formatDate(doc.signedAt, locale, 'dateTimeWithYear')}
                  />
                ) : null}
              </div>

              {/* Preview column */}
              <div
                data-testid="document-detail-preview"
                className="relative h-[60vh] max-h-[560px] min-h-[360px] w-full overflow-y-auto rounded-xl border border-border bg-muted"
              >
                {isFileArchived ? (
                  <div
                    data-testid="document-archived-file"
                    className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground"
                  >
                    <FileText className="h-20 w-20" aria-hidden />
                    <p className="text-sm">{i18n._(ARCHIVED_FILE_MESSAGE)}</p>
                  </div>
                ) : isImage ? (
                  <DocumentImage
                    docId={doc.id}
                    alt={displayName}
                    variant="full"
                    className="h-full w-full"
                  />
                ) : isPdf || isContractVirtual ? (
                  /* PDF inline preview через blob */
                  <PdfPreview
                    blobUrl={activeBlobUrl}
                    isLoading={activeBlobLoading}
                    hasError={activeBlobError}
                    filename={displayName}
                    testId="document-pdf-preview"
                    className="h-full w-full"
                  />
                ) : (
                  /* Не-PDF, не-image */
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 text-muted-foreground">
                    <FileText className="h-20 w-20" />
                    <p className="text-xs text-muted-foreground">
                      <Trans>
                        Попередній перегляд недоступний — натисніть «Завантажити», щоб відкрити файл
                      </Trans>
                    </p>
                  </div>
                )}
              </div>
            </div>
          </CrmDialogBody>

          <CrmDialogFooter
            className="max-lg:[&>button]:min-h-11"
            data-testid="document-detail-footer"
          >
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              data-testid="document-detail-close"
            >
              <Trans>Закрити</Trans>
            </Button>

            {/* The API does not hand out the file of an archived document. */}
            {!isDeleted ? (
              <Button
                onClick={handleDownload}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                aria-disabled={isDownloading || isPreviewLoading || undefined}
                data-testid="document-detail-download"
              >
                <Download className="mr-1.5 h-4 w-4" />
                <Trans>Завантажити</Trans>
              </Button>
            ) : null}

            {canSoftDelete ? (
              <Button
                variant="outline"
                onClick={() => {
                  if (!softDelete.isPending) setConfirmSoftDelete(true)
                }}
                className="border-destructive/40 text-destructive hover:bg-destructive/5 aria-disabled:opacity-50"
                // Not `disabled`: the closing question gives the focus back to this button.
                aria-disabled={softDelete.isPending || undefined}
                data-testid="document-detail-delete"
              >
                <Trash className="mr-1.5 h-4 w-4" />
                <Trans>Видалити</Trans>
              </Button>
            ) : null}

            {canRestore ? (
              <Button
                variant="outline"
                onClick={() => restore.mutate(doc.id, { onSuccess: () => setRestoredDoc(doc) })}
                disabled={restore.isPending}
                data-testid="document-detail-restore"
              >
                <RotateCcw className="mr-1.5 h-4 w-4" />
                <Trans>Відновити</Trans>
              </Button>
            ) : null}

            {canHardDelete ? (
              <Button
                variant="outline"
                className={OUTLINE_DESTRUCTIVE}
                onClick={() => setConfirmHardDelete(true)}
                disabled={hardDelete.isPending}
                data-testid="document-detail-hard-delete"
              >
                <Trash2 className="mr-1.5 h-4 w-4" />
                <Trans>Видалити назавжди</Trans>
              </Button>
            ) : null}
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>

      {/* Soft delete confirm */}
      <AlertDialog open={confirmSoftDelete} onOpenChange={setConfirmSoftDelete}>
        <AlertDialogContent quietStart>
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
              // The question fades out after the press and can be pressed meanwhile.
              disabled={softDelete.isPending}
              onClick={() => {
                softDelete.mutate(doc.id)
                setConfirmSoftDelete(false)
                onOpenChange(false)
              }}
            >
              <Trans>Перенести в архів</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Hard delete confirm — ADMIN only */}
      <AlertDialog open={confirmHardDelete} onOpenChange={setConfirmHardDelete}>
        <AlertDialogContent quietStart>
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
              className={OUTLINE_DESTRUCTIVE}
              disabled={hardDelete.isPending}
              onClick={() => {
                hardDelete.mutate(doc.id)
                setConfirmHardDelete(false)
                onOpenChange(false)
              }}
            >
              <Trans>Видалити назавжди</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// ---------------------------------------------------------------------------
// Internal — metadata row
// ---------------------------------------------------------------------------

interface DetailRowProps {
  icon: LucideIcon
  label: string
  /**
   * Value can be a plain string (rendered in a `<p>`) or any ReactNode
   * (rendered as-is, useful for links like the uploader profile link).
   */
  value: string | ReactNode
  title?: string
  className?: string
}

function DetailRow({ icon: Icon, label, value, title, className }: DetailRowProps) {
  const isString = typeof value === 'string'
  return (
    <div className={`flex items-start gap-2 text-xs ${className ?? ''}`} title={title}>
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground">{label}</p>
        {isString ? (
          <p className="line-clamp-2 break-all text-sm text-foreground">{value}</p>
        ) : (
          <div className="line-clamp-2 break-all text-sm text-foreground">{value}</div>
        )}
      </div>
    </div>
  )
}
