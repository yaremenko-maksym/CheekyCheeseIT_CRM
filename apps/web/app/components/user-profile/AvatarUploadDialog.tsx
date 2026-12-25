/**
 * AvatarUploadDialog — picks a source image (file / URL), crops to a circle,
 * uploads the result as an AVATAR-category document, and patches the user
 * profile to point at that document. Reverting (clearing back to the Google
 * fallback) sends a null update — old document rows are NOT auto-deleted;
 * ADMIN cleanup of orphans is handled out-of-band through /documents.
 *
 * Compared to the pre-PHASE 6 flow this dialog no longer stores the avatar
 * as a base64 blob on users.avatar_override. Instead the cropped JPEG is
 * POSTed through useUploadDocument({ category: 'AVATAR' }) which streams
 * the bytes into S3, and the returned document id is persisted on
 * users.avatar_document_id.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import Cropper, { type Area } from 'react-easy-crop'
import { ArrowLeft, ImagePlus, Link2, Trash2, Upload, ZoomIn, ZoomOut } from 'lucide-react'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SegmentedToggle, type SegmentedToggleOption } from '@/components/ui/segmented-toggle'
import { UploadProgress } from '@/components/ui/upload-progress'
import { useUpdateMe } from '@/hooks/use-user-profile'
import { useUploadDocument } from '@/hooks/use-documents'
import { useUploadProgressState } from '@/hooks/use-upload-progress-state'
import { getApiErrorMessage, isUserSavedViewUnavailable } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { createImagePreviewUrl, revokeBlobUrl } from '@/lib/image-preview'
import { getCroppedDataUrl } from './cropImage'

// task-i18n-stage3b (Task 1), Step 9 — the size the file-size check compares
// against, so the error message formats the SAME number it validated on
// instead of a second hardcoded "5 MB" that could drift from it.
const AVATAR_MAX_BYTES = 5 * 1024 * 1024 // 5 MB raw input — the cropper re-encodes
/** Cropper source bound: 4× the 512 px output still leaves room to zoom in. */
const CROP_SOURCE_MAX_EDGE = 2048
const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
])
/**
 * Types the decoder gets a chance at even though they are not on the list:
 * iOS Files / iCloud picks often carry no type, and an iPhone photo may arrive
 * as HEIC/HEIF. The worker either decodes it or replies `'error'`, which shows
 * «Не вдалося прочитати файл».
 */
const DECODE_CANDIDATE_TYPES = new Set(['', 'image/heic', 'image/heif'])

const OUTPUT_SIZE = 512
const MIN_ZOOM = 1
const MAX_ZOOM = 5

export interface AvatarUploadDialogProps {
  open: boolean
  onClose: () => void
  userId: string
  avatarDocumentId: string | null
  avatarUrl?: string | null | undefined
}

type Step = 'source' | 'crop'

function dataUrlToFile(dataUrl: string, filename: string): File {
  const match = /^data:([^;]+);base64,(.*)$/.exec(dataUrl)
  if (!match) throw new Error('Invalid data URL')
  const mime = match[1] ?? 'application/octet-stream'
  const b64 = match[2] ?? ''
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new File([bytes], filename, { type: mime })
}

export function AvatarUploadDialog({
  open,
  onClose,
  userId,
  avatarDocumentId,
  avatarUrl,
}: AvatarUploadDialogProps) {
  const { t } = useLingui()
  const locale = useLocale()
  const [step, setStep] = useState<Step>('source')
  const [tab, setTab] = useState<'file' | 'url'>('file')
  const [sourceImage, setSourceImage] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)

  const [crop, setCrop] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null)
  const [saving, setSaving] = useState(false)

  const fileRef = useRef<HTMLInputElement>(null)
  // Per-pick token: a preview that resolves after the dialog was closed / reset
  // (or after a newer pick) is stale — it revokes its URL and goes nowhere.
  const pickRef = useRef(0)
  // Latest crop source, so the unmount cleanup revokes the blob URL in use.
  const sourceImageRef = useRef<string | null>(null)
  useEffect(() => {
    sourceImageRef.current = sourceImage
  }, [sourceImage])
  useEffect(
    () => () => {
      pickRef.current += 1
      revokeBlobUrl(sourceImageRef.current)
    },
    // Stryker disable next-line ArrayDeclaration: any constant deps list still runs the cleanup only on unmount
    [],
  )
  const updateMe = useUpdateMe()
  const uploadDoc = useUploadDocument()
  const progress = useUploadProgressState()

  function clearSourceImage() {
    revokeBlobUrl(sourceImage)
    setSourceImage(null)
  }

  function reset() {
    pickRef.current += 1
    setStep('source')
    setTab('file')
    clearSourceImage()
    setUrl('')
    setError(null)
    setDragOver(false)
    setCrop({ x: 0, y: 0 })
    setZoom(1)
    setCroppedAreaPixels(null)
    setSaving(false)
    progress.reset()
  }

  function handleClose() {
    reset()
    onClose()
  }

  function startCrop(imageSrc: string) {
    setSourceImage(imageSrc)
    setCrop({ x: 0, y: 0 })
    setZoom(1)
    setCroppedAreaPixels(null)
    setStep('crop')
    setError(null)
  }

  function handleFile(file: File) {
    if (!ALLOWED_MIME_TYPES.has(file.type) && !DECODE_CANDIDATE_TYPES.has(file.type)) {
      setError(t`Дозволено лише PNG, JPEG, GIF, WebP`)
      return
    }
    if (file.size > AVATAR_MAX_BYTES) {
      const size = formatBytes(file.size, locale)
      const limit = formatBytes(AVATAR_MAX_BYTES, locale)
      setError(t`Файл ${size} — максимум ${limit}, виберіть менший`)
      return
    }
    progress.prepare()
    const pick = ++pickRef.current
    // A bounded-size copy, not the whole file as a data: URL: a full-resolution
    // phone photo in the cropper froze iPhone Safari (task-ios-file-input-freeze).
    createImagePreviewUrl(file, CROP_SOURCE_MAX_EDGE, { fallback: 'original' }).then(
      (previewUrl) => {
        if (pick !== pickRef.current) {
          revokeBlobUrl(previewUrl)
          return
        }
        if (!previewUrl) {
          // Decode failed or timed out: no preview rather than the full-size file.
          progress.reset()
          setError(t`Не вдалося прочитати файл`)
          return
        }
        // The read is done — hand off to the crop step. Its own progress
        // starts fresh at 'idle' (that step tracks the upload, not the read).
        progress.reset()
        startCrop(previewUrl)
      },
    )
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
    if (step !== 'source') return
    const file = e.dataTransfer.files[0]
    if (file) handleFile(file)
  }

  function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    if (step !== 'source') return
    if (!dragOver) setDragOver(true)
  }

  function handleDragLeave(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
  }

  function handleUrlContinue() {
    const trimmed = url.trim()
    if (!trimmed) {
      setError(t`Введіть посилання на зображення`)
      return
    }
    try {
      const u = new URL(trimmed)
      if (u.protocol !== 'https:') {
        setError(t`Посилання має починатися з https://`)
        return
      }
    } catch {
      setError(t`Некоректний URL`)
      return
    }
    startCrop(trimmed)
  }

  const onCropComplete = useCallback((_: Area, areaPixels: Area) => {
    setCroppedAreaPixels(areaPixels)
  }, [])

  async function handleSaveCrop() {
    if (!sourceImage || !croppedAreaPixels) {
      setError(t`Спочатку виберіть область`)
      return
    }
    // Session token: close (reset) or a retry makes this save stale. Its upload
    // runs on (close is not blocked), but it no longer drives this dialog.
    const session = ++pickRef.current
    const current = () => session === pickRef.current
    setSaving(true)
    setError(null)
    // 'preparing' covers the synchronous canvas crop/re-encode below — a
    // real, measured main-thread cost on a large source photo (see PR body)
    // — before a single upload byte goes out.
    progress.prepare()
    try {
      const dataUrl = await getCroppedDataUrl(sourceImage, croppedAreaPixels, OUTPUT_SIZE, 0.9)
      const file = dataUrlToFile(dataUrl, `avatar-${Date.now()}.jpg`)
      const doc = await uploadDoc.mutateAsync({
        file,
        category: 'AVATAR',
        ownerId: userId,
        onProgress: (percent) => {
          if (current()) progress.onProgress(percent)
        },
      })
      // Still 'processing' here (100% sent, waiting on the server) through
      // this second PATCH request too — it's the same "server hasn't
      // confirmed yet" wait from the user's point of view.
      updateMe.mutate(
        { avatarDocumentId: doc.id },
        {
          onSuccess: () => {
            toast.success(t`Аватар оновлено`) // the avatar did change, even if stale
            if (!current()) return
            progress.success()
            handleClose()
          },
          onError: (err) => {
            if (!current()) return
            setSaving(false)
            progress.error(
              isUserSavedViewUnavailable(err)
                ? getApiErrorMessage(err)
                : t`Не вдалося зберегти аватар`,
            )
          },
        },
      )
    } catch {
      // cropImage.ts throws its own English, dev-facing Error messages
      // (canvas/image-load failures) — never shown to the user; this is the
      // single client-facing text for any crop/encode failure.
      if (!current()) return
      setSaving(false)
      progress.error(t`Не вдалося обрізати зображення`)
    }
  }

  function handleClear() {
    // Same session token as a save: closing mid-clear makes this clear stale.
    // It also supersedes a read in flight, so that read's status goes too.
    progress.reset()
    const session = ++pickRef.current
    const current = () => session === pickRef.current
    updateMe.mutate(
      { avatarDocumentId: null },
      {
        onSuccess: () => {
          toast.success(t`Повернуто стандартний аватар`) // the avatar did change, even if stale
          if (current()) handleClose()
        },
        onError: (err) => {
          if (!current()) return
          setError(
            isUserSavedViewUnavailable(err)
              ? getApiErrorMessage(err)
              : t`Не вдалося очистити аватар`,
          )
        },
      },
    )
  }

  const isCropStep = step === 'crop'
  const isPending = updateMe.isPending || uploadDoc.isPending || saving
  const hasOverride = avatarDocumentId !== null

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) handleClose()
      }}
    >
      <DialogContent
        className="max-w-md"
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
      >
        {dragOver && !isCropStep && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10 text-sm font-medium text-primary">
            <Trans>Відпустіть зображення</Trans>
          </div>
        )}
        <DialogHeader>
          <DialogTitle>
            {isCropStep ? <Trans>Кадрування</Trans> : <Trans>Аватар профілю</Trans>}
          </DialogTitle>
          <DialogDescription>
            {isCropStep ? (
              <Trans>
                Перетягніть зображення і скористайтеся повзунком для масштабування — кадр
                зберігається колом 512×512
              </Trans>
            ) : (
              <Trans>
                Завантажте файл (PNG, JPEG, GIF, WebP, до 5 МБ) або вкажіть пряме https-посилання
              </Trans>
            )}
          </DialogDescription>
        </DialogHeader>

        {!isCropStep &&
          (() => {
            type SourceTab = 'file' | 'url'
            const sourceTabs: ReadonlyArray<SegmentedToggleOption<SourceTab>> = [
              { value: 'file', label: t`Файл`, icon: Upload },
              { value: 'url', label: t`Посилання`, icon: Link2 },
            ]
            return (
              <>
                <SegmentedToggle<SourceTab>
                  value={tab}
                  onChange={(v) => {
                    setTab(v)
                    setError(null)
                  }}
                  options={sourceTabs}
                  ariaLabel={t`Джерело зображення`}
                  variant="tabs"
                  size="sm"
                  layoutId="avatar-source-tabs"
                  testId="avatar-source-tabs"
                />

                {tab === 'file' && (
                  <div className="space-y-3 pt-3">
                    <input
                      ref={fileRef}
                      type="file"
                      data-testid="avatar-file-input"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) handleFile(file)
                        e.target.value = ''
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full gap-2"
                      onClick={() => fileRef.current?.click()}
                      disabled={progress.state.phase === 'preparing'}
                    >
                      <ImagePlus className="h-4 w-4" />
                      <Trans>Вибрати зображення</Trans>
                    </Button>
                    {progress.state.phase === 'preparing' ? (
                      <UploadProgress
                        state={progress.state}
                        size="sm"
                        label={t`Читання файлу…`}
                        testId="avatar-upload-read-progress"
                      />
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        <Trans>Перетягніть файл у вікно або натисніть кнопку вище</Trans>
                      </p>
                    )}
                  </div>
                )}

                {tab === 'url' && (
                  <div className="space-y-3 pt-3">
                    <Input
                      type="url"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="https://example.com/avatar.png"
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value)
                        setError(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleUrlContinue()
                        }
                      }}
                    />
                    <Button
                      type="button"
                      className="w-full"
                      onClick={handleUrlContinue}
                      disabled={!url.trim()}
                    >
                      <Trans>Продовжити</Trans>
                    </Button>
                  </div>
                )}

                {avatarUrl && !hasOverride && (
                  <div className="flex justify-center rounded-md border bg-muted/20 p-3">
                    <img
                      src={avatarUrl}
                      alt={t`Поточний аватар`}
                      className="max-h-32 w-auto rounded-full object-cover opacity-70"
                    />
                  </div>
                )}
              </>
            )
          })()}

        {isCropStep && sourceImage && (
          <div className="space-y-3">
            <div className="relative h-72 w-full overflow-hidden rounded-md border bg-muted/30">
              <Cropper
                image={sourceImage}
                crop={crop}
                zoom={zoom}
                aspect={1}
                cropShape="round"
                showGrid={false}
                minZoom={MIN_ZOOM}
                maxZoom={MAX_ZOOM}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={onCropComplete}
                onMediaLoaded={() => {
                  setError(null)
                }}
                restrictPosition
              />
            </div>
            <div className="flex items-center gap-2">
              <ZoomOut className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <input
                type="range"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.01}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                aria-label={t`Масштаб`}
                className="h-2 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
              />
              <ZoomIn className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </div>
            <UploadProgress
              state={progress.state}
              onRetry={handleSaveCrop}
              testId="avatar-upload-progress"
            />
          </div>
        )}

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <DialogFooter
          className={cn('gap-2 sm:gap-2', hasOverride && !isCropStep && 'sm:justify-between')}
        >
          {!isCropStep && hasOverride && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={handleClear}
              disabled={isPending}
            >
              <Trash2 className="h-4 w-4" />
              <Trans>Повернути стандартний</Trans>
            </Button>
          )}
          <div className="flex gap-2 sm:ml-auto">
            {isCropStep ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setStep('source')
                    clearSourceImage()
                  }}
                  disabled={isPending}
                  className="gap-1.5"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <Trans>Назад</Trans>
                </Button>
                <Button
                  type="button"
                  onClick={handleSaveCrop}
                  disabled={isPending || !croppedAreaPixels}
                >
                  {isPending ? <Trans>Збереження…</Trans> : <Trans>Зберегти</Trans>}
                </Button>
              </>
            ) : (
              <Button type="button" variant="outline" onClick={handleClose} disabled={isPending}>
                <Trans>Скасувати</Trans>
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
