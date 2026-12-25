/**
 * <ImageUploadField> — replacement for the legacy <ReceiptField> in the
 * project edit flow and (downstream) any LOGO / AVATAR upload UI that needs
 * the simple "file or URL" toggle.
 *
 * Unlike ReceiptField, the file mode goes through the Documents module:
 *   - file → `useUploadDocument({ category })` → server side stores the file
 *     in S3 and returns a `documents` row; the field surfaces only
 *     the `documentId` upwards via `onChange`.
 *   - url  → keeps the value in the `externalUrl` slot (no upload).
 *
 * The XOR contract mirrors the DB CHECK constraint added in migration 0014:
 * only one of `documentId` / `externalUrl` may be set at a time. The toggle
 * also clears the *other* slot when switching modes so a stale value from
 * the previous tab can never leak into the persisted form.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ImagePlus, Link2, Paperclip, X } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { DOCUMENT_MAX_BYTES, DOCUMENT_MIME_WHITELIST, type DocumentCategory } from '@crm/shared'
import { Button } from './button'
import { Input } from './input'
import { UploadProgress } from './upload-progress'
import { cn } from '@/lib/utils'
import { useUploadDocument } from '@/hooks/use-documents'
import { useUploadProgressState } from '@/hooks/use-upload-progress-state'
import { DocumentImage } from '@/components/documents/document-image'

export interface ImageUploadFieldValue {
  documentId: string | null
  externalUrl: string | null
}

export interface ImageUploadFieldProps {
  /** Current XOR value. Both `null` ⇒ no image selected (placeholder shown). */
  value: ImageUploadFieldValue
  onChange: (value: ImageUploadFieldValue) => void
  /** AVATAR or LOGO — drives the upload category metadata. */
  category: Extract<DocumentCategory, 'AVATAR' | 'LOGO'>
  /** Optional document owner override (ADMIN editing someone else, etc.). */
  ownerId?: string | undefined
  /** Project context — required when category=LOGO and you want server-side scoping. */
  projectId?: string | undefined
  /** Visible only when accept differs from defaults. */
  accept?: string | undefined
  error?: string | undefined
  urlPlaceholder?: string | undefined
  /** Test id propagated to the root for E2E selectors. */
  testId?: string | undefined
  /** `id` of the caller's label: it names the whole group of controls. */
  labelledBy?: string | undefined
  disabled?: boolean | undefined
}

const DEFAULT_ACCEPT = 'image/png,image/jpeg,image/webp'
// COPY-M-core-11: the limit text is derived from the constant, not a
// hand-typed "10 МБ" literal that could drift if `DOCUMENT_MAX_BYTES` ever
// changes.
const MAX_MB = Math.round(DOCUMENT_MAX_BYTES / 1024 / 1024)

export function ImageUploadField({
  value,
  onChange,
  category,
  ownerId,
  projectId,
  accept = DEFAULT_ACCEPT,
  error,
  urlPlaceholder = 'https://example.com/logo.svg',
  testId,
  labelledBy,
  disabled,
}: ImageUploadFieldProps) {
  const { t } = useLingui()
  // Mode follows the populated slot — when both null we default to the file
  // tab (the typical case) but persist the user's choice in local state so
  // toggling between tabs doesn't keep snapping back.
  const initialMode: 'file' | 'url' = value.externalUrl ? 'url' : 'file'
  const [mode, setMode] = useState<'file' | 'url'>(initialMode)
  const [urlDraft, setUrlDraft] = useState<string>(value.externalUrl ?? '')
  const fileRef = useRef<HTMLInputElement>(null)
  const urlModeLabelId = useId()

  const upload = useUploadDocument()
  const progress = useUploadProgressState()

  // Keep urlDraft synced with parent when value.externalUrl changes externally
  // (e.g. form reset, async data load).
  useEffect(() => {
    setUrlDraft(value.externalUrl ?? '')
    if (value.externalUrl) setMode('url')
  }, [value.externalUrl])

  // An upload can end after a switch to the URL tab: show the file that will be saved.
  useEffect(() => {
    if (value.documentId) setMode('file')
  }, [value.documentId])

  const handleFile = async (file: File) => {
    if (disabled) return
    // Mirror upload-document-dialog: validate size + MIME client-side BEFORE
    // wasting bandwidth on a doomed POST.
    if (!DOCUMENT_MIME_WHITELIST.includes(file.type as (typeof DOCUMENT_MIME_WHITELIST)[number])) {
      const mimeType = file.type || 'unknown'
      toast.error(t`Тип ${mimeType} не підтримується. Можна завантажити PNG, JPEG або WebP`)
      return
    }
    if (file.size > DOCUMENT_MAX_BYTES) {
      toast.error(t`Файл більший за ${MAX_MB} МБ — виберіть інший`)
      return
    }
    progress.prepare()
    try {
      const doc = await upload.mutateAsync({
        file,
        category,
        ...(projectId !== undefined ? { projectId } : {}),
        ...(ownerId !== undefined ? { ownerId } : {}),
        onProgress: progress.onProgress,
      })
      // Switching to documentId clears externalUrl per XOR contract.
      onChange({ documentId: doc.id, externalUrl: null })
      progress.success()
    } catch (err) {
      // The mutation hook already toasts the error message — this just
      // drives the inline state so the picker button shows something
      // besides a silent revert to its idle label.
      progress.error(err instanceof Error ? err.message : t`Не вдалося завантажити файл`)
    }
  }

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) void handleFile(file)
    e.target.value = ''
  }

  const handleUrlBlur = () => {
    const trimmed = urlDraft.trim()
    if (trimmed === (value.externalUrl ?? '')) return
    if (trimmed === '') {
      onChange({ documentId: null, externalUrl: null })
      return
    }
    // Setting externalUrl clears documentId per XOR contract.
    onChange({ documentId: null, externalUrl: trimmed })
  }

  const handleClearAll = () => {
    onChange({ documentId: null, externalUrl: null })
    setUrlDraft('')
    if (fileRef.current) fileRef.current.value = ''
  }

  // Tab-switch handler — keep the *other* slot clear so the XOR invariant
  // can never be violated mid-edit (parent form state stays sane even if
  // the user toggles back-and-forth).
  const handleSwitchMode = (next: 'file' | 'url') => {
    if (next === mode) return
    setMode(next)
    if (next === 'file' && value.externalUrl !== null) {
      onChange({ documentId: value.documentId, externalUrl: null })
      setUrlDraft('')
    } else if (next === 'url' && value.documentId !== null) {
      onChange({ documentId: null, externalUrl: value.externalUrl })
    }
  }

  const hasValue = Boolean(value.documentId || value.externalUrl)
  const showPreview = mode === 'file' && value.documentId

  return (
    <div className="space-y-1.5" role="group" aria-labelledby={labelledBy} data-testid={testId}>
      <div className="flex rounded-lg border overflow-hidden text-xs">
        <button
          type="button"
          onClick={() => handleSwitchMode('file')}
          className={cn(
            'flex-1 px-3 py-1.5 font-medium transition-colors flex items-center justify-center gap-1',
            mode === 'file' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
          )}
          aria-pressed={mode === 'file'}
          data-testid="image-upload-field-mode-file"
          disabled={disabled}
        >
          <Paperclip className="h-3 w-3" /> <Trans>Файл</Trans>
        </button>
        <button
          type="button"
          onClick={() => handleSwitchMode('url')}
          className={cn(
            'flex-1 px-3 py-1.5 font-medium transition-colors flex items-center justify-center gap-1',
            mode === 'url' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
          )}
          aria-pressed={mode === 'url'}
          data-testid="image-upload-field-mode-url"
          disabled={disabled}
        >
          <Link2 className="h-3 w-3" />
          <span id={urlModeLabelId}>
            <Trans>Посилання</Trans>
          </span>
        </button>
      </div>

      {mode === 'url' ? (
        <div className="space-y-1">
          <Input
            type="url"
            aria-labelledby={labelledBy ? `${labelledBy} ${urlModeLabelId}` : urlModeLabelId}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={urlPlaceholder}
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            onBlur={handleUrlBlur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                handleUrlBlur()
              }
            }}
            disabled={disabled}
            data-testid="image-upload-field-url-input"
          />
          <p className="text-[11px] text-muted-foreground">
            <Trans>Зовнішнє посилання на зображення (https://…)</Trans>
          </p>
        </div>
      ) : (
        <div className="space-y-1">
          <input
            ref={fileRef}
            type="file"
            accept={accept}
            className="hidden"
            onChange={handleFileInputChange}
            disabled={disabled || upload.isPending}
            data-testid="image-upload-field-file-input"
          />
          {showPreview && value.documentId ? (
            <div className="relative w-full rounded-md border overflow-hidden bg-muted/30">
              <DocumentImage
                docId={value.documentId}
                alt={t`Завантажений файл`}
                variant="thumbnail"
                className="max-h-32 w-full"
              />
              <button
                type="button"
                onClick={handleClearAll}
                className="absolute top-1 right-1 grid place-items-center rounded-full bg-background/80 p-0.5 hover:bg-background border border-border"
                aria-label={t`Очистити зображення`}
                data-testid="image-upload-field-clear"
                disabled={disabled}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="w-full text-sm"
              onClick={() => fileRef.current?.click()}
              disabled={disabled || upload.isPending}
              data-testid="image-upload-field-pick"
            >
              {progress.state.phase === 'idle' ? (
                <>
                  <ImagePlus className="h-3.5 w-3.5 mr-1" />
                  <Trans>Вибрати файл</Trans>
                </>
              ) : (
                <UploadProgress
                  state={progress.state}
                  size="sm"
                  testId="image-upload-field-progress"
                />
              )}
            </Button>
          )}
          {!showPreview && progress.state.phase !== 'error' && (
            <p className="text-[11px] text-muted-foreground text-center">
              <Trans>
                PNG, JPEG, WebP — до {MAX_MB} МБ. Файл завантажується в захищене сховище.
              </Trans>
            </p>
          )}
          {!showPreview && progress.state.phase === 'error' && (
            <p className="text-[11px] text-muted-foreground text-center">
              <Trans>Натисніть ще раз, щоб повторити завантаження.</Trans>
            </p>
          )}
        </div>
      )}

      {hasValue && (
        <button
          type="button"
          onClick={handleClearAll}
          className="text-[11px] text-muted-foreground hover:text-destructive"
          data-testid="image-upload-field-reset"
          disabled={disabled}
        >
          <Trans>Очистити</Trans>
        </button>
      )}

      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
