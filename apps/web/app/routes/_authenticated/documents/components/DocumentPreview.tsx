import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Download, ExternalLink, FileText, RotateCcw, Trash2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type Document, type ProjectDetailDto, type SessionUser } from '@crm/shared'
import { useContractBlob } from '@/components/documents/document-detail-dialog'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'
import { CATEGORY_LABEL_MESSAGES } from '@/components/documents/document-labels'
import { PdfPreview } from '@/components/documents/pdf-preview'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ProfileNameLink } from '@/components/users/ProfileNameLink'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useDocumentBlob } from '@/hooks/use-document-blob'
import { useDocumentPreviewUrl } from '@/hooks/use-documents'
import { api } from '@/lib/axios'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { saveFile } from '../hooks/useDocumentDownload'
import { getDocumentRowActions } from '../row-actions'
import { DocumentPill } from './DocumentPill'
import type { DocumentHandlers } from './DocumentRowMenu'
import { DocumentsPanel } from './DocumentsPanel'
import { Fact, Facts } from './Facts'

interface PreviewFile {
  id: string
  /** What the preview draws and «Відкрити» opens. */
  url: string | null
  /** The bytes are already here, so «Скачати» saves them without another request. */
  local: boolean
  loading: boolean
  failed: boolean
}

// Stryker disable next-line ObjectLiteral,BooleanLiteral: lives for one commit, until the loader's first effect reports
const LOADING = { url: null, local: false, loading: true, failed: false }

const isPdfLike = (doc: Document) =>
  doc.mimeType === 'application/pdf' || doc.source === 'employee_contract'

/**
 * Reads the file of one document and reports it. Mounted with the document's id as its key: a new
 * row gets a new loader, so the file of the previous row can never stand under the new name.
 */
function FileLoader({ doc, onFile }: { doc: Document; onFile: (file: PreviewFile) => void }) {
  const virtual = doc.source === 'employee_contract'
  const pdf = isPdfLike(doc)
  const stored = useDocumentBlob(doc.id, pdf && !virtual, doc.name)
  const contract = useContractBlob(doc.ownerId, virtual)
  const view = useDocumentPreviewUrl(doc.id, { enabled: !pdf })
  const blob = virtual ? contract : stored
  const url = pdf ? blob.blobUrl : (view.data?.url ?? null)
  const failed = pdf ? blob.hasError : view.isError
  useEffect(() => {
    onFile({ id: doc.id, url, local: pdf, loading: url === null && !failed, failed })
  }, [onFile, doc.id, url, pdf, failed])
  return null
}

function ProjectLink({ projectId }: { projectId: string }) {
  const project = useQuery({
    queryKey: ['projects', projectId],
    queryFn: () => api.get<ProjectDetailDto>(`/projects/${projectId}`).then((r) => r.data),
    retry: false,
  })
  return (
    <Link
      to="/projects/$projectId"
      params={{ projectId }}
      data-testid="document-detail-project-link"
      className="text-primary hover:underline focus-visible:underline focus-visible:outline-none"
    >
      {project.data?.name ?? <Trans>Відкрити проєкт</Trans>}
    </Link>
  )
}

// Stryker disable next-line StringLiteral: size only; happy-dom computes no layout
const ACTION = 'h-11 min-w-0 flex-1 px-3 lg:pointer-fine:h-9'

/** The preview of one document (spec §6) in the screen's panel. */
export function DocumentPreview({
  doc,
  open,
  onClose,
  viewer,
  owner,
  handlers,
}: {
  /** Stays set while the panel closes, so its content does not vanish first. */
  doc: Document | null
  open: boolean
  onClose: () => void
  viewer: SessionUser
  owner: string | undefined
  handlers: DocumentHandlers
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const mobile = useDeviceClass() === 'mobile'
  const [loaded, setLoaded] = useState<PreviewFile | null>(null)
  if (!doc) return null

  const name = getDocumentDisplayName(i18n, doc)
  const category = i18n._(CATEGORY_LABEL_MESSAGES[doc.category])
  const actions = getDocumentRowActions(doc, viewer)
  const file = loaded?.id === doc.id ? loaded : LOADING

  const footer = (
    <div className="flex w-full flex-col gap-2">
      <div className="flex gap-2">
        {actions.download ? (
          <Button
            type="button"
            data-testid="document-detail-download"
            className={ACTION}
            disabled={file.loading}
            onClick={() =>
              file.local && file.url ? saveFile(file.url, name) : handlers.onDownload(doc)
            }
          >
            <Download aria-hidden className="mr-2 h-4 w-4" />
            <Trans>Скачати</Trans>
          </Button>
        ) : (
          <Button
            type="button"
            data-testid="document-detail-restore"
            className={ACTION}
            onClick={() => handlers.onRestore(doc)}
          >
            <RotateCcw aria-hidden className="mr-2 h-4 w-4" />
            <Trans>Відновити</Trans>
          </Button>
        )}
        {file.url ? (
          <Button asChild variant="secondary" className={ACTION}>
            <a href={file.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden className="mr-2 h-4 w-4" />
              <Trans>Відкрити</Trans>
            </a>
          </Button>
        ) : (
          <Button type="button" variant="secondary" className={ACTION} disabled>
            <ExternalLink aria-hidden className="mr-2 h-4 w-4" />
            <Trans>Відкрити</Trans>
          </Button>
        )}
      </div>
      {actions.remove || actions.hardDelete ? (
        <Button
          type="button"
          variant="ghost"
          data-testid={actions.remove ? 'document-detail-delete' : 'document-detail-hard-delete'}
          // Stryker disable next-line StringLiteral: colour and size only
          className={cn(ACTION, 'flex-none text-destructive hover:text-destructive')}
          onClick={() => (actions.remove ? handlers.onDelete(doc) : handlers.onHardDelete(doc))}
        >
          <Trash2 aria-hidden className="mr-2 h-4 w-4" />
          {actions.remove ? <Trans>Видалити</Trans> : <Trans>Видалити назавжди</Trans>}
        </Button>
      ) : null}
    </div>
  )

  return (
    <DocumentsPanel open={open} onClose={onClose} title={mobile ? category : name} footer={footer}>
      {open ? <FileLoader key={doc.id} doc={doc} onFile={setLoaded} /> : null}
      <div data-testid="document-detail" className="flex flex-col gap-3">
        {mobile ? (
          <h3 className="text-[17px] font-semibold leading-6 [overflow-wrap:anywhere]">{name}</h3>
        ) : null}
        <div
          data-testid="document-detail-preview"
          className="h-[200px] w-full shrink-0 overflow-hidden rounded-xl border border-border bg-muted min-[360px]:h-[260px] sm:h-[300px]"
        >
          {isPdfLike(doc) ? (
            <PdfPreview
              blobUrl={file.url}
              isLoading={file.loading}
              hasError={file.failed}
              filename={name}
            />
          ) : file.url && doc.mimeType.startsWith('image/') ? (
            <img
              src={file.url}
              alt={t`Попередній перегляд: ${name}`}
              // A readable response, so the service worker sees `no-store` and keeps no copy of it.
              crossOrigin="anonymous"
              className="h-full w-full object-contain"
            />
          ) : file.loading ? (
            <Skeleton className="h-full w-full rounded-none" />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-muted-foreground">
              <FileText aria-hidden className="h-10 w-10" />
              <Trans>Попередній перегляд недоступний</Trans>
            </div>
          )}
        </div>
        <Facts>
          <Fact label={t`Категорія`}>{category}</Fact>
          <Fact label={t`Власник`}>{owner}</Fact>
          <Fact label={t`Додав`}>
            <ProfileNameLink
              userId={doc.uploadedBy}
              viewerRole={viewer.role}
              className="text-primary hover:underline focus-visible:underline focus-visible:outline-none"
              testId="document-detail-uploader-link"
            >
              {doc.uploadedByDisplayName ?? t`Видалений користувач`}
            </ProfileNameLink>
          </Fact>
          <Fact label={t`Дата`}>
            {
              // Stryker disable next-line StringLiteral: without a known style the same full date is printed, and the types refuse it
              formatDate(doc.createdAt, locale, 'shortYYYY')
            }
          </Fact>
          <Fact label={t`Розмір`}>
            {doc.sizeBytes > 0 ? formatBytes(doc.sizeBytes, locale) : null}
          </Fact>
          <Fact label={t`Статус`}>
            {(doc.deletedAt ?? doc.statusBadge ?? doc.invoicePendingSignature) ? (
              <span className="flex h-5 items-center">
                <DocumentPill doc={doc} />
              </span>
            ) : null}
          </Fact>
          <Fact label={t`Проєкт`}>
            {doc.projectId ? <ProjectLink projectId={doc.projectId} /> : null}
          </Fact>
          <Fact label={t`Підписант`}>{doc.signedByName}</Fact>
          <Fact label={t`Дата підписання`}>
            {
              // Stryker disable next-line StringLiteral: without a known style the same full date is printed, and the types refuse it
              doc.signedAt ? formatDate(doc.signedAt, locale, 'shortYYYY') : null
            }
          </Fact>
        </Facts>
      </div>
    </DocumentsPanel>
  )
}
