import { useEffect, useEffectEvent, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Archive,
  Download,
  ExternalLink,
  FileText,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type Document, type ProjectDetailDto, type SessionUser } from '@crm/shared'
import { useContractBlob } from '@/components/documents/document-detail-dialog'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'
import {
  ARCHIVED_FILE_MESSAGE,
  CATEGORY_LABEL_MESSAGES,
  DELETE_UNAVAILABLE_MESSAGES,
} from '@/components/documents/document-labels'
import { PdfPreview } from '@/components/documents/pdf-preview'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ProfileNameLink } from '@/components/users/ProfileNameLink'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useDocumentBlob } from '@/hooks/use-document-blob'
import { saveBlobUrl, useDocumentDownload } from '@/hooks/use-document-download'
import {
  documentPreviewUrlOptions,
  documentPreviewUrlQueryKey,
  documentUrlQueryKey,
  isPresignFresh,
  useDocumentPreviewUrl,
} from '@/hooks/use-documents'
import { api } from '@/lib/axios'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { getDocumentRowActions } from '../row-actions'
import { DocumentPill } from './DocumentPill'
import type { DocumentHandlers } from './DocumentRowMenu'
import { DocumentsPanel } from './DocumentsPanel'
import { Fact, Facts } from './Facts'

interface PreviewFile {
  id: string
  /** What the preview draws and «Відкрити» opens. */
  url: string | null
  /** When a signed link stops working; absent for bytes that are already here. */
  expiresAt: string | undefined
  /** The bytes are already here, so «Завантажити» saves them without another request. */
  local: boolean
  /** Those bytes are on their way right now. Offline they are not: a press then says so at once. */
  fetching: boolean
  loading: boolean
  failed: boolean
}

// Stryker disable next-line ObjectLiteral: lives for one commit, until the loader's first effect reports
const LOADING = {
  url: null,
  expiresAt: undefined,
  // Stryker disable next-line BooleanLiteral: lives for one commit, until the loader's first effect reports
  local: false,
  // Stryker disable next-line BooleanLiteral: lives for one commit, until the loader's first effect reports
  fetching: true,
  // Stryker disable next-line BooleanLiteral: lives for one commit, until the loader's first effect reports
  loading: true,
  // Stryker disable next-line BooleanLiteral: lives for one commit, until the loader's first effect reports
  failed: false,
}

const isPdfLike = (doc: Document) =>
  doc.mimeType === 'application/pdf' || doc.source === 'employee_contract'

/**
 * Reads the file of one document and reports it. Its key is the document's id and the number of the
 * try: a new row gets a new loader, so the file of the previous row can never stand under the new
 * name, and another try starts from nothing.
 */
function FileLoader({ doc, onFile }: { doc: Document; onFile: (file: PreviewFile) => void }) {
  const virtual = doc.source === 'employee_contract'
  const pdf = isPdfLike(doc)
  const stored = useDocumentBlob(doc.id, pdf && !virtual, doc.name)
  const contract = useContractBlob(doc.ownerId, virtual)
  const view = useDocumentPreviewUrl(doc.id, { enabled: !pdf })
  const blob = virtual ? contract : stored
  const url = pdf ? blob.blobUrl : (view.data?.url ?? null)
  const failed = pdf ? blob.hasError : view.isError && !view.data
  const expiresAt = view.data?.expiresAt
  const fetching = pdf && blob.isLoading && url === null
  const loading = url === null && !failed
  useEffect(() => {
    onFile({ id: doc.id, url, expiresAt, local: pdf, fetching, loading, failed })
  }, [onFile, doc.id, url, expiresAt, pdf, fetching, loading, failed])
  return null
}

/** Runs when the panel's content has left the page, after its closing animation. */
function OnGone({ run }: { run: () => void }) {
  const latest = useEffectEvent(run)
  // Stryker disable next-line ArrayDeclaration: any constant list runs once
  useEffect(() => () => latest(), [])
  return null
}

/** 44 px tall under a finger. */
const PLACE_LINK =
  'text-primary hover:underline focus-visible:underline focus-visible:outline-none pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center'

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
      className={PLACE_LINK}
    >
      {project.data?.name ?? <Trans>Відкрити проєкт</Trans>}
    </Link>
  )
}

const ACTION = 'h-11 min-w-0 flex-1 px-3 lg:pointer-fine:h-9'

/** The preview of one document (spec §6) in the screen's panel. */
export function DocumentPreview({
  doc,
  open,
  onClose,
  onGone,
  viewer,
  owner,
  handlers,
}: {
  /** Stays set while the panel closes, so its content does not vanish first. */
  doc: Document | null
  open: boolean
  onClose: () => void
  onGone: () => void
  viewer: SessionUser
  owner: string | undefined
  handlers: DocumentHandlers
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const mobile = useDeviceClass() === 'mobile'
  const client = useQueryClient()
  const [loaded, setLoaded] = useState<PreviewFile | null>(null)
  /** The last retry: whose file, and a new number for each. */
  // Stryker disable next-line StringLiteral: no document has either id
  const [retry, setRetry] = useState({ id: '', attempt: 0 })
  // It belongs to one opening of one document: the next one has not failed.
  // Stryker disable next-line OptionalChaining: the panel is open only with a document
  if (retry.id && !(open && doc?.id === retry.id)) setRetry({ ...retry, id: '' })
  // Stryker disable next-line StringLiteral: without a document nothing is drawn, so nothing reads this name
  const name = doc ? getDocumentDisplayName(i18n, doc) : ''
  const { download, isDownloading } = useDocumentDownload(doc, name)
  if (!doc) return null

  const category = i18n._(CATEGORY_LABEL_MESSAGES[doc.category])
  const actions = getDocumentRowActions(doc, viewer)
  const file = loaded?.id === doc.id ? loaded : LOADING
  const busy = handlers.isBusy(doc)
  // The API holds the file of an archived document back.
  const archived = doc.deletedAt !== null
  // The failure stays on the screen while another try runs, so nothing jumps under the finger.
  const retrying = retry.id === doc.id && file.loading
  const readAgain = () => {
    if (retrying) return
    // The signed link itself may be what failed.
    client.removeQueries({ queryKey: documentUrlQueryKey(doc.id) })
    client.removeQueries({ queryKey: documentPreviewUrlQueryKey(doc.id) })
    setLoaded(null)
    // Stryker disable next-line ArithmeticOperator: each try needs a new number, up or down
    setRetry({ id: doc.id, attempt: retry.attempt + 1 })
  }

  const openSigned = async (url: string) => {
    if (file.expiresAt && isPresignFresh(file.expiresAt)) {
      window.open(url, '_blank', 'noopener,noreferrer')
      return
    }
    // The tab opens inside the press: after an answer a popup blocker would stop it. `noopener`
    // would hide the tab from us, so the link back is cut by hand.
    const tab = window.open('', '_blank')
    try {
      const fresh = await client.fetchQuery({
        ...documentPreviewUrlOptions(doc.id),
        // Offline it fails at once; the default waits and fills the empty tab much later.
        networkMode: 'always',
      })
      if (tab) {
        tab.opener = null
        tab.location.replace(fresh.url)
      } else toast.error(t`Браузер заблокував нову вкладку. Натисніть «Відкрити» ще раз`)
    } catch {
      tab?.close()
      toast.error(t`Не вдалося відкрити файл. Спробуйте ще раз`)
    }
  }

  const footer = (
    <div className="flex w-full flex-col gap-2">
      <div className="flex gap-2">
        {actions.download ? (
          <Button
            type="button"
            data-testid="document-detail-download"
            // Not `disabled`: a browser drops the focus of a disabled button to <body>.
            className={cn(ACTION, 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50')}
            // While the preview reads a PDF it is on its way to the same file.
            aria-disabled={file.fetching || isDownloading || undefined}
            onClick={() => {
              if (file.fetching) return
              if (file.local && file.url) saveBlobUrl(file.url, name)
              else void download()
            }}
          >
            <Download aria-hidden className="mr-2 h-4 w-4" />
            <Trans>Завантажити</Trans>
          </Button>
        ) : actions.restore ? (
          <Button
            type="button"
            data-testid="document-detail-restore"
            className={ACTION}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => handlers.onRestore(doc)}
          >
            <RotateCcw aria-hidden className="mr-2 h-4 w-4" />
            <Trans>Відновити</Trans>
          </Button>
        ) : null}
        {archived ? null : file.local && file.url ? (
          <Button asChild variant="secondary" className={ACTION}>
            <a href={file.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden className="mr-2 h-4 w-4" />
              <Trans>Відкрити</Trans>
            </a>
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            className={ACTION}
            disabled={!file.url}
            onClick={() => void openSigned(file.url!)}
          >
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
          disabled={busy}
          aria-busy={busy || undefined}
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
      {open && !archived ? (
        <FileLoader key={`${doc.id} ${retry.attempt}`} doc={doc} onFile={setLoaded} />
      ) : null}
      <OnGone run={onGone} />
      <div data-testid="document-detail" className="flex flex-col gap-3">
        {mobile ? (
          <h3 className="text-[17px] font-semibold leading-6 [overflow-wrap:anywhere]">{name}</h3>
        ) : null}
        <div
          data-testid="document-detail-preview"
          className="h-[200px] w-full shrink-0 overflow-hidden rounded-xl border border-border bg-muted min-[360px]:h-[260px] sm:h-[300px]"
        >
          {archived ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-balance text-muted-foreground">
              <Archive aria-hidden className="h-8 w-8" />
              {i18n._(ARCHIVED_FILE_MESSAGE)}
            </div>
          ) : file.failed || retrying ? (
            <div
              role="alert"
              data-testid="document-preview-failed"
              className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-muted-foreground"
            >
              <AlertTriangle aria-hidden className="h-8 w-8 text-destructive" />
              <Trans context="the file of a preview">Не вдалося завантажити файл</Trans>
              <Button
                type="button"
                variant="secondary"
                className="h-11 px-4 lg:pointer-fine:h-9"
                aria-busy={retrying || undefined}
                onClick={readAgain}
              >
                <Trans>Повторити</Trans>
              </Button>
            </div>
          ) : isPdfLike(doc) ? (
            <PdfPreview
              blobUrl={file.url}
              isLoading={file.loading}
              hasError={false}
              filename={name}
            />
          ) : file.url && doc.mimeType.startsWith('image/') ? (
            <img
              src={file.url}
              alt={t`Попередній перегляд: ${name}`}
              // A readable response, so the service worker sees `no-store` and keeps no copy of it.
              crossOrigin="anonymous"
              onError={() => setLoaded({ ...file, url: null, failed: true })}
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
              className={PLACE_LINK}
              testId="document-detail-uploader-link"
            >
              {doc.uploadedByDisplayName ?? t`Видалений користувач`}
            </ProfileNameLink>
          </Fact>
          <Fact label={t`Дата`}>{formatDate(doc.createdAt, locale, 'dateTimeWithYear')}</Fact>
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
        {!archived && (doc.category === 'RECEIPT' || doc.category === 'INVOICE') ? (
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            {i18n._(DELETE_UNAVAILABLE_MESSAGES[doc.category])}
          </p>
        ) : null}
      </div>
    </DocumentsPanel>
  )
}
