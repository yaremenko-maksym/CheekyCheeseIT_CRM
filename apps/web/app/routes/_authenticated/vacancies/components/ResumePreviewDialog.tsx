/**
 * ResumePreviewDialog — task-candidate-card-resume (AC2). Modal PDF preview
 * for a vacancy application's resume, opened from ApplicationPanel's «View»
 * button.
 *
 * Reuses the SAME generic preview surface DocumentDetailDialog uses for
 * RESUME-category documents (`components/documents/pdf-preview.tsx`'s
 * `PdfPreview` — iframe + <object> progressive fallback, timeout-based
 * "browser blocked the embed" card) — no third preview implementation, per
 * the task's explicit instruction. Blob-fetch plumbing (presigned inline
 * URL -> fetch -> Blob) lives in `useApplicationResumeBlob`.
 *
 * Access: the presigned URL comes from `GET .../resume-preview-url`, which
 * walks the EXACT same ADMIN|HR guard as the download endpoint
 * (`ApplicationsService.getResumePreviewUrl` — see that method's doc
 * comment) — this dialog never fetches the resume through any other path.
 */
import { Trans } from '@lingui/react/macro'
import { Download, FileWarning } from 'lucide-react'
import { sanitizeDownloadFilename, type VacancyApplication } from '@crm/shared'
import { PendingButton } from '@/components/recruiting/PendingButton'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import { PdfPreview } from '@/components/documents/pdf-preview'
import { useApplicationResumeBlob } from '@/hooks/use-resume-blob'
import { useOnline } from '@/hooks/use-online'
import { useResumeDownload } from '../use-resume-download'

export interface ResumePreviewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  vacancyId: string
  application: VacancyApplication
}

export function ResumePreviewDialog({
  open,
  onOpenChange,
  vacancyId,
  application,
}: ResumePreviewDialogProps) {
  const online = useOnline()
  // code-review round 3: `application.fullName` is candidate-controlled,
  // submitted through the anonymous public apply form — sanitize before it
  // becomes a filename (both the `a.download` attribute below AND the
  // `filename` prop PdfPreview forwards into its own `<object>` fallback
  // link derive from this ONE value, so fixing it here covers both).
  // Same shared sanitizer the backend already used for the Content-
  // Disposition header (`ApplicationsService.presignResume`) — moved to
  // `@crm/shared` so both sides use the identical rule instead of two
  // independently-drifting copies.
  const filename = `${sanitizeDownloadFilename(application.fullName)}.pdf`

  const { blobUrl, isLoading, hasError, isUnsupportedFormat } = useApplicationResumeBlob(
    vacancyId,
    application.id,
    open,
  )
  const { busy, download } = useResumeDownload(vacancyId, application.id)

  /**
   * code-review round 2: the dialog already has the resume as a Blob (for
   * the inline preview) — download straight from it instead of minting a
   * fresh presigned URL. Two reasons this is strictly better here, not just
   * "also works": (1) zero extra network round-trip, and (2) it never puts
   * the bearer-style presigned URL (600s of unauthenticated access to a
   * candidate's PII, per the task's own §2 note) into `window.location` or
   * the browser's persistent downloads history, where it would keep
   * "working" long past its own signature TTL on a shared machine. Same
   * blob->`<a download>` pattern already used by `pdf-preview.tsx`'s own
   * fallback links and `ContractPdfPreview.downloadPdf`.
   *
   * Without a blob (still loading, another format, a failed load) it goes through the presigned
   * address, see `useResumeDownload`.
   */
  function handleDownload() {
    if (!blobUrl) {
      download()
      return
    }
    const a = document.createElement('a')
    a.href = blobUrl
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <CrmDialogContent maxWidth="sm:max-w-3xl" data-testid="resume-preview-dialog">
        <CrmDialogHeader>
          <DialogTitle data-testid="resume-preview-title" className="pr-8 wrap-anywhere">
            <Trans>Резюме: {application.fullName}</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Попередній перегляд резюме кандидата {application.fullName}</Trans>
          </DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody className="pb-4">
          <div
            className="relative h-[60vh] max-h-[560px] min-h-[320px] w-full overflow-hidden rounded-xl border border-border bg-muted"
            data-testid="resume-preview-body"
          >
            {isUnsupportedFormat ? (
              // task §2 (AC2): honest — never blames "the browser doesn't
              // support this" (see #470, where that exact wording turned out
              // to be a site-policy block, not a browser limitation). This
              // branch means the file itself isn't inline-viewable here.
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
                <FileWarning className="h-16 w-16 text-muted-foreground/50" />
                <p className="text-sm">
                  <Trans>
                    Попередній перегляд недоступний для цього формату файлу. Завантажте його, щоб
                    відкрити.
                  </Trans>
                </p>
              </div>
            ) : (
              <PdfPreview
                blobUrl={blobUrl}
                isLoading={isLoading}
                // Offline the address is not asked for at all: that is a failure, not an endless load.
                hasError={hasError || (!online && !blobUrl)}
                filename={filename}
                testId="candidate-resume-preview"
                className="h-full w-full"
              />
            )}
          </div>
        </CrmDialogBody>

        <CrmDialogFooter>
          <PendingButton
            variant="outline"
            onClick={() => onOpenChange(false)}
            data-testid="resume-preview-close"
          >
            <Trans>Закрити</Trans>
          </PendingButton>
          <PendingButton
            pending={busy}
            onClick={handleDownload}
            data-testid="resume-preview-download"
          >
            <Download aria-hidden className="mr-1.5 h-4 w-4" />
            <Trans>Завантажити</Trans>
          </PendingButton>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
